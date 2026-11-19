import { MAX_ASK_CHARS, Refusals, splitRule } from "./engines/durable-gate.ts";
import type { StepError } from "./engine.ts";
import { listLiveNote, listRunNote, Markers, type MarkerExpect, type RulesSent } from "./pi-markers.ts";
import type { StepResult } from "./types.ts";

interface PiEvent {
	type?: string;
	message?: { role?: string; customType?: unknown; details?: unknown; content?: unknown; stopReason?: string; errorMessage?: string; usage?: { cost?: { total?: number } } };
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.filter((b: { type?: string }) => b?.type === "text").map((b: { text?: string }) => b.text ?? "").join("");
}

/**
 * A tool call the northernaut-pi permission gate refused. Pi (agent-loop prepareToolCall) turns a `tool_call`
 * block into an error result before running anything, so its tool_execution_end has no durationMs, and the
 * text is the gate's reason ("... (blocked: no UI to confirm): ...", "crew <role> may not send work outside ...").
 */
const GATE_BLOCK = /blocked|may not send work outside|may not read or change crew's own state|not approved/i;

/** A refusal for the step's markers, marked so the flow can tell it from every other failure (`StepError.markerRefused`, #309). */
export const markerError = (text: string): StepError => Object.assign(new Error(text), { markerRefused: true as const });

/**
 * Reads Pi's JSON event stream incrementally. Keeps only completed assistant messages
 * (message_end), the running cost, the number of tool calls, the shell commands the permission gate
 * blocked (one line, 120 chars), the full ones a person may grant (#101), and a short tail for error reports.
 */
export class PiJsonCollector {
	private buf = "";
	private cost = 0;
	/** What Pi reported so far, for a step that does not finish. A message cut off before its end has no cost yet. */
	get spent(): number {
		return this.cost;
	}
	private last: PiEvent["message"] | undefined;
	private tooLarge = false;
	private toolCalls = 0;
	/** Shell commands started and not yet ended, by tool call id: at most one character past what a grant may hold, and whether the whole was longer. */
	private commands = new Map<string, { command: string; tooLong: boolean }>();
	private refusals = new Refusals();
	/** Every tool call started and not yet ended, so a Tier 2 refusal of a file change is seen too. */
	private open = new Set<string>();
	tail = "";
	private readonly markers = new Markers();
	private violation: string | undefined;
	/** The markers as they stood at the checkpoint (the first event where a tool could follow): what `gateAdvice` reads. */
	private atCheckpoint: Markers | undefined;
	private readonly expect: MarkerExpect | undefined;
	/** `expect`: what the step needs from northernaut-pi's markers (src/pi-markers.ts); without it none are checked. */
	constructor(expect?: MarkerExpect) {
		this.expect = expect;
	}

	/** Why this run is refused for its markers, or undefined: decided at the first tool call and kept, else read as the stream stands. Ask after the last line. */
	markerProblem(): string | undefined {
		return this.violation ?? (this.expect ? this.markers.problem(this.expect) : undefined);
	}
	/** Set once a tool call or a late marker made the run refused: the engine stops the step at once, before the stream ends. */
	get refused(): string | undefined {
		return this.violation;
	}
	/** Whether the one gate marker says schema 3 or later: that gate (northernaut-pi c189c06) writes the step's commands to CREW_GATE_LOG. */
	get gateLogs(): boolean {
		return this.markers.gateWritesLog;
	}
	/** Whether the stream carried a gate marker (an older gate sends none). */
	get gateMarked(): boolean {
		return this.markers.gate.length > 0;
	}
	/** What the gate marker says about variables that only make the gate ask more (src/pi-markers.ts `ADVISORY_VARS`): a text to warn with, never a refusal. */
	gateAdvice(sent: Readonly<Record<string, number>>): string | undefined {
		const why = Object.keys(sent).length ? (this.atCheckpoint ?? this.markers).problem({ sandbox: false, restricting: sent }) : undefined; // a gate marker that came after the checkpoint is no echo (#309)
		return why && `${why.replace(/^crew refuses this step: /, "crew: ")} The step ran: a gate that drops it only asks more.`;
	}
	/** A `list` or `run` the gate did not echo as crew sent it (src/pi-markers.ts `listRunNote`): a text to warn with, never a refusal. */
	rulesNote(sent: RulesSent | undefined): string | undefined {
		return sent && listRunNote(this.markers.gateDetails, sent);
	}

	/** `gateList` in force: what a part may be, by the gate marker's `listClasses` (src/pi-markers.ts `listLiveNote`). For the job page, no warning. */
	liveNote(sent: RulesSent | undefined, listLeft?: number): string | undefined {
		return sent && listLiveNote(this.markers.gateDetails, sent, listLeft);
	}
	private checked(): void {
		if (this.expect && this.markers.checkpoint) this.violation ??= this.markers.problem(this.expect);
	}
	/** The first event where a tool could follow: the verdict is taken now and kept. */
	private reach(): void {
		this.atCheckpoint ??= this.markers.copy();
		this.markers.checkpoint = true;
		this.checked();
	}
	/** A line over 5 MB was dropped unread: if it came before the check and the step needs markers, it may have been the first tool, so the step is refused. */
	private dropped(): void {
		const needs = this.expect && (this.expect.sandbox || Object.keys(this.expect.restricting).length > 0);
		if (needs && !this.markers.checkpoint) this.violation ??= "crew refuses this step: a line over 5 MB arrived before crew could check the markers";
	}

	push(chunk: string): void {
		this.buf += chunk;
		let nl = this.buf.indexOf("\n");
		while (nl >= 0) {
			this.line(this.buf.slice(0, nl));
			this.buf = this.buf.slice(nl + 1);
			nl = this.buf.indexOf("\n");
		}
		// A single huge line is never kept: streaming updates are dropped, and an oversized final message fails the step.
		if (this.buf.length > 5_000_000) {
			if (this.buf.startsWith('{"type":"message_end"')) this.tooLarge = true;
			this.dropped();
			this.buf = "";
		}
	}

	private line(raw: string): void {
		if (raw.length > 5_000_000) {
			if (raw.includes('"type":"message_end"')) this.tooLarge = true;
			return this.dropped();
		}
		const line = raw.trim();
		if (line) this.tail = line.slice(-500);
		if (line.startsWith('{"type":"tool_execution_')) return this.tool(line);
		if (line.startsWith('{"type":"message_start"')) return this.messageStart(line);
		if (!line.startsWith('{"type":"message_end"') && !line.includes('"type":"message_end"')) return;
		let ev: PiEvent;
		try {
			ev = JSON.parse(line);
		} catch {
			return;
		}
		if (ev.type === "message_end" && ev.message?.role === "custom") {
			this.markers.add(ev.message.customType, ev.message.details);
			return this.checked();
		}
		if (ev.type !== "message_end" || ev.message?.role !== "assistant") return;
		this.cost += ev.message.usage?.cost?.total ?? 0;
		this.last = ev.message;
	}

	private messageStart(line: string): void {
		if (this.markers.checkpoint) return;
		try {
			if ((JSON.parse(line) as PiEvent).message?.role === "assistant") this.reach();
		} catch {
			// not a message_start we can read: the first tool call still takes the verdict
		}
	}

	private tool(line: string): void {
		const start = line.startsWith('{"type":"tool_execution_start"');
		if (start) this.reach();
		if (!start && (!line.startsWith('{"type":"tool_execution_end"') || !this.open.size)) return;
		let ev: { toolCallId?: string; toolName?: string; args?: { command?: unknown }; isError?: boolean; durationMs?: number; result?: { content?: unknown } };
		try {
			ev = JSON.parse(line);
		} catch {
			return;
		}
		const id = String(ev.toolCallId);
		if (start) {
			this.toolCalls++;
			this.open.add(id);
			const command = ev.args?.command;
			if ((ev.toolName === "bash" || ev.toolName === "powershell") && typeof command === "string") {
				const trimmed = command.trim(); // as the gate compares it; measured before the cut (#101)
				this.commands.set(id, { command: trimmed.slice(0, MAX_ASK_CHARS + 1), tooLong: trimmed.length > MAX_ASK_CHARS });
			}
			return;
		}
		if (!this.open.delete(id)) return;
		const open = this.commands.get(id);
		this.commands.delete(id);
		const reason = textOf(ev.result?.content);
		if (ev.isError && ev.durationMs === undefined && GATE_BLOCK.test(splitRule(reason).note)) this.refusals.add(String(ev.toolName), reason, open?.command, open?.tooLong);
	}

	result(): StepResult {
		if (this.buf) this.line(this.buf);
		this.buf = "";
		const unmarked = this.markerProblem();
		if (unmarked) throw markerError(unmarked);
		if (this.tooLarge) throw new Error("pi's final message was larger than 5 MB; refusing it");
		const last = this.last;
		if (!last) throw new Error("pi produced no assistant message");
		if (last.stopReason !== "stop") {
			const err: StepError = new Error(`pi run did not finish cleanly (stopReason ${last.stopReason ?? "missing"}${last.errorMessage ? `: ${last.errorMessage}` : ""})`);
			throw Object.assign(err, { stopReason: last.stopReason ?? "missing", ...(last.errorMessage ? { modelError: last.errorMessage } : {}) });
		}
		const text = textOf(last.content);
		if (!text.trim()) throw new Error("pi's final message has no text");
		return { text, cost: this.cost, toolCalls: this.toolCalls, ...(this.gateLogs ? { gateLog: true as const } : {}), ...this.refusals.result() };
	}
}

/**
 * Final assistant text and total cost from Pi's JSON event stream.
 * Throws when the run did not finish cleanly: the final assistant message must exist,
 * have text, and end with stopReason "stop" (not error, aborted or length).
 */
export function parsePiJson(stream: string): StepResult {
	const c = new PiJsonCollector();
	c.push(stream);
	return c.result();
}
