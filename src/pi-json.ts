import { MAX_ASK_CHARS, Refusals } from "./engines/durable-gate.ts";
import type { StepError } from "./engine.ts";
import type { StepResult } from "./types.ts";

interface PiEvent {
	type?: string;
	message?: { role?: string; content?: unknown; stopReason?: string; errorMessage?: string; usage?: { cost?: { total?: number } } };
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
			this.buf = "";
		}
	}

	private line(raw: string): void {
		if (raw.length > 5_000_000) {
			if (raw.includes('"type":"message_end"')) this.tooLarge = true;
			return;
		}
		const line = raw.trim();
		if (line) this.tail = line.slice(-500);
		if (line.startsWith('{"type":"tool_execution_')) return this.tool(line);
		if (!line.startsWith('{"type":"message_end"') && !line.includes('"type":"message_end"')) return;
		let ev: PiEvent;
		try {
			ev = JSON.parse(line);
		} catch {
			return;
		}
		if (ev.type !== "message_end" || ev.message?.role !== "assistant") return;
		this.cost += ev.message.usage?.cost?.total ?? 0;
		this.last = ev.message;
	}

	private tool(line: string): void {
		const start = line.startsWith('{"type":"tool_execution_start"');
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
		if (ev.isError && ev.durationMs === undefined && GATE_BLOCK.test(reason)) this.refusals.add(String(ev.toolName), reason, open?.command, open?.tooLong);
	}

	result(): StepResult {
		if (this.buf) this.line(this.buf);
		this.buf = "";
		if (this.tooLarge) throw new Error("pi's final message was larger than 5 MB; refusing it");
		const last = this.last;
		if (!last) throw new Error("pi produced no assistant message");
		if (last.stopReason !== "stop") {
			const err: StepError = new Error(`pi run did not finish cleanly (stopReason ${last.stopReason ?? "missing"}${last.errorMessage ? `: ${last.errorMessage}` : ""})`);
			throw Object.assign(err, { stopReason: last.stopReason ?? "missing", ...(last.errorMessage ? { modelError: last.errorMessage } : {}) });
		}
		const text = textOf(last.content);
		if (!text.trim()) throw new Error("pi's final message has no text");
		return { text, cost: this.cost, toolCalls: this.toolCalls, ...this.refusals.result() };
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
