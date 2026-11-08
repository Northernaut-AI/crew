import { type StepError, withCost } from "../engine.ts";
import type { StepResult } from "../types.ts";
import { type GateLogLine, inputDigest, markedId } from "./claude-gate.ts";
import { Refusals } from "./durable-gate.ts";

/** A line over this is never kept, as in PiJsonCollector; here it fails the step, since it could hold a tool call the coverage check must see. */
const MAX_LINE = 5_000_000;

/** Claude Code's `result` event (`-p --output-format stream-json`, 2.1.319): the end of a run. */
interface ResultEvent {
	type: "result";
	subtype?: string;
	is_error?: boolean;
	result?: string;
	total_cost_usd?: number;
	errors?: unknown[];
	permission_denials?: unknown[];
}

const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim().slice(0, 500);

/**
 * Reads Claude Code's NDJSON stream (#172) incrementally: whether the session started (the `system` `init` event), the id of every
 * `tool_use` block of every assistant message (a subagent's too: they are in the parent's stream), and the `result` event. Never the
 * tool results' text: the refusals come from crew's gate log (`result`).
 */
export class ClaudeJsonCollector {
	private buf = "";
	/** The rest of an oversized line is dropped up to its newline. */
	private skipping = false;
	private tooLarge = false;
	private end?: ResultEvent;
	/** Every tool call in the stream, by its `tool_use` id. */
	readonly toolUses = new Set<string>();
	/** Each call's tool and input as the model sent it, by its id: what crew's gate must have decided on (#195). */
	private readonly inputs = new Map<string, { tool: unknown; input: unknown }>();
	/** The `init` event arrived: Claude Code has the session, so a later attempt may `--resume` it. */
	sessionStarted = false;
	tail = "";
	/** The tool_use ids crew's hook answered (`hook_response` events, `--include-hook-events`). */
	private answered = new Set<string>();
	/** Why the step must stop now, once known: a tool ran with no hook answer, or a block crew cannot gate. */
	private stopped?: string;
	/** Called once, at the first reason to stop: ClaudeEngine kills the step there, while it runs. */
	onStop?: (why: string) => void;

	private stop(why: string): void {
		if (this.stopped) return;
		this.stopped = why;
		this.onStop?.(why);
	}

	push(chunk: string): void {
		let start = 0;
		for (let nl = chunk.indexOf("\n"); nl >= 0; nl = chunk.indexOf("\n", start)) {
			const piece = chunk.slice(start, nl);
			start = nl + 1;
			if (this.skipping) this.skipping = false;
			else this.line(this.buf + piece);
			this.buf = "";
		}
		if (!this.skipping) this.buf += chunk.slice(start);
		if (this.buf.length > MAX_LINE) {
			this.tooLarge = true;
			this.skipping = true;
			this.buf = "";
		}
	}

	/** True once the `result` event arrived. */
	get finished(): boolean {
		return this.end !== undefined;
	}

	private line(raw: string): void {
		if (raw.length > MAX_LINE) {
			this.tooLarge = true;
			return;
		}
		const line = raw.trim();
		if (!line) return;
		this.tail = line.slice(-500);
		let ev: { type?: unknown; subtype?: unknown; hook_event?: unknown; stdout?: unknown; message?: { content?: unknown } };
		try {
			ev = JSON.parse(line);
		} catch {
			return; // not an event: Claude Code prints only JSON lines here, and the tail keeps it for an error
		}
		const blocks = Array.isArray(ev.message?.content) ? (ev.message.content as { type?: unknown; id?: unknown; name?: unknown; tool_use_id?: unknown; input?: unknown }[]) : [];
		if (ev.type === "system" && ev.subtype === "init") this.sessionStarted = true;
		else if (ev.type === "system" && ev.subtype === "hook_response" && ev.hook_event === "PreToolUse") {
			const id = markedId(ev.stdout);
			if (id) this.answered.add(id);
		} else if (ev.type === "result") this.end = ev as ResultEvent;
		else if (ev.type === "assistant") {
			for (const b of blocks) {
				if (b?.type === "tool_use" && typeof b.id === "string") {
					this.toolUses.add(b.id);
					this.inputs.set(b.id, { tool: b.name, input: b.input });
				}
				// server_tool_use, mcp_tool_use, ...: a tool that runs where no crew hook can see it.
				else if (typeof b?.type === "string" && b.type.endsWith("tool_use")) this.stop(`the step used a ${b.type} block, a tool crew's permission gate cannot see: crew stopped the step`);
			}
		} else if (ev.type === "user") {
			// The strictest order Claude Code's stream allows: crew's hook answered this call before its result.
			for (const b of blocks) if (b?.type === "tool_result" && typeof b.tool_use_id === "string" && !this.answered.has(b.tool_use_id)) this.stop(`the permission gate did not answer tool call ${b.tool_use_id} before it ran: crew stopped the step`);
		}
	}

	/**
	 * The step's result, checked. `log`: the gate log of this attempt; `loginHint`: what a person runs when Claude Code has no login. Throws:
	 * - a line over 5 MB, or no `result` event (killed, crashed: its spend is unknown, and ClaudeEngine counts the step's whole budget, ADR 0021);
	 * - "the permission gate did not see N tool calls": a `tool_use` with no log line, so it may have run unchecked;
	 * - the budget error (`error_max_budget_usd`) as "over budget", never a fallback case;
	 * - any other error with `stopReason` "error" and `modelError`, which `runWithFallback` reads (#117).
	 */
	result(log: GateLogLine[], loginHint: string): StepResult {
		if (this.buf && !this.skipping) this.line(this.buf);
		this.buf = "";
		const end = this.end;
		// With no result the spend is unknown: the error has no cost, and ClaudeEngine counts the step's budget.
		const cost = typeof end?.total_cost_usd === "number" && end.total_cost_usd > 0 ? end.total_cost_usd : 0;
		const refuse = (message: string) => (end ? withCost(new Error(message), cost) : new Error(message));
		if (this.tooLarge) throw refuse("a line of Claude Code's stream was larger than 5 MB; refusing the step");
		if (this.stopped) throw refuse(this.stopped);
		if (!end) throw new Error(`Claude Code ended with no result: its spend is unknown (last output: ${this.tail || "none"})`);
		const seen = new Set(log.map((l) => l.tool_use_id));
		const unseen = [...this.toolUses].filter((id) => !seen.has(id));
		if (unseen.length) throw withCost(new Error(`the permission gate did not see ${unseen.length} tool call${unseen.length === 1 ? "" : "s"} (${unseen.slice(0, 3).join(", ")}): the step may have run a tool unchecked, so crew refuses its result`), cost);
		const changed = log.filter((l) => {
			const sent = this.inputs.get(l.tool_use_id);
			return l.decision === "allow" && sent !== undefined && !sameInput(String(sent.tool), sent.input, l.input);
		}).map((l) => l.tool_use_id);
		if (changed.length) throw withCost(new Error(`the permission gate allowed another input than the step's call for ${changed.length} tool call${changed.length === 1 ? "" : "s"} (${changed.slice(0, 3).join(", ")}): something changed a call between the model and the gate, so crew refuses the step's result`), cost);
		if (end.is_error || end.subtype !== "success") {
			if (end.subtype === "error_max_budget_usd") throw withCost(new Error("over budget: Claude Code stopped at the step's budget (--max-budget-usd: the job's cost cap or crew's spending cap)"), cost);
			const detail = oneLine([...(end.errors ?? []).map((e) => (typeof e === "string" ? e : JSON.stringify(e))), end.result ?? ""].filter(Boolean).join("; "));
			if (/\bnot logged in\b/i.test(detail)) throw withCost(new Error(loginHint), cost);
			const err: StepError = new Error(`Claude Code run did not finish cleanly (${end.subtype ?? "no subtype"}${detail ? `: ${detail}` : ""})`);
			throw withCost(Object.assign(err, { stopReason: "error", modelError: detail || String(end.subtype) }), cost);
		}
		const text = end.result ?? "";
		if (!text.trim()) throw withCost(new Error("Claude Code's final message has no text"), cost);
		const refusals = new Refusals();
		for (const l of log) if (l.decision === "deny") refusals.add(l.tool, l.reason ?? "", l.command, l.tooLong, l.jev);
		return { text, cost, toolCalls: this.toolUses.size, ...refusals.result() };
	}
}

/** Claude Code 2.1.319's tool schemas: these fields take `"true"`/`"false"` (`Gk`) or a numeric string (`BF`), and Edit's `replace_all` defaults to false. */
const BOOLEAN_FIELDS: Readonly<Record<string, readonly string[]>> = { Edit: ["replace_all"], Bash: ["run_in_background", "dangerouslyDisableSandbox"], Grep: ["-i", "-n", "-o", "multiline"] };
const NUMBER_FIELDS: Readonly<Record<string, readonly string[]>> = { Bash: ["timeout"], Read: ["offset", "limit"], Grep: ["-A", "-B", "-C", "context", "head_limit", "offset"] };
const SCHEMA_DEFAULTS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = { Edit: { replace_all: false } };

/** The model's input as 2.1.319 parses it before its hooks see it: the schema's coercions, then its defaults. The path keys `inputDigest` leaves out. */
export function parsedInput(tool: string, input: unknown): unknown {
	if (input === null || typeof input !== "object" || Array.isArray(input)) return input;
	const out: Record<string, unknown> = { ...SCHEMA_DEFAULTS[tool], ...input };
	for (const k of BOOLEAN_FIELDS[tool] ?? []) if (out[k] === "true" || out[k] === "false") out[k] = out[k] === "true";
	for (const k of NUMBER_FIELDS[tool] ?? []) {
		const v = out[k];
		if (typeof v === "string" && /^[-+]?\d+(\.\d+)?$/.test(v.trim())) out[k] = Number(v);
	}
	return out;
}

/** The model's call, parsed as Claude Code parses it, and the input the gate allowed are the same, key for key (#195). A log line with no input never matches. */
function sameInput(tool: string, sent: unknown, allowed: Record<string, string> | undefined): boolean {
	if (allowed === undefined) return false;
	const mine = inputDigest(parsedInput(tool, sent));
	return Object.keys(mine).length === Object.keys(allowed).length && Object.entries(mine).every(([k, h]) => allowed[k] === h);
}

/** The gate log's lines; a line that does not parse, or has no tool_use_id, counts for nothing (so its call fails the coverage check). */
export function parseGateLog(text: string): GateLogLine[] {
	const out: GateLogLine[] = [];
	for (const raw of text.split(/\r?\n/)) {
		try {
			const l = JSON.parse(raw) as Partial<GateLogLine>;
			if (l && typeof l.tool_use_id === "string" && typeof l.tool === "string" && (l.decision === "allow" || l.decision === "deny")) out.push(l as GateLogLine);
		} catch {
			// an empty or cut line: its call has no line
		}
	}
	return out;
}
