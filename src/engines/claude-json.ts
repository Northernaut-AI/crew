import { existsSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { type StepError, withCost } from "../engine.ts";
import type { StepResult } from "../types.ts";
import { type GateLogLine, inputDigest, markedId } from "./claude-gate.ts";
import { Refusals } from "./durable-gate.ts";
import { appendGateLine, prepareGateLog } from "../gate-log.ts";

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

/** Claude Code 2.1.319's built-in plugins crew leaves on (`claudeSettings` turns the others off), as its init event lists them: `path` "builtin". */
const KEPT_BUILTINS = ["cc-plugin-agents-md", "cc-plugin-privacy", "cc-plugin-sec-default"];

/** The one skill 2.1.319 lists with crew's settings that is not in crew's plugin: its built-in `doctor` (the gate's Skill rule refuses it). */
const BUILTIN_SKILLS = ["doctor"];

/** A folder as the platform compares it: real path when it exists, any letter case on Windows. */
const sameFolder = (a: string, b: string) => {
	const key = (p: string) => (existsSync(p) ? realpathSync.native(p) : resolve(p))[process.platform === "win32" ? "toLowerCase" : "toString"]();
	return key(a) === key(b);
};

/** The text of a tool_result's content when it is one string or exactly one text block, as Claude Code writes a refusal; anything else is undefined (M1 of #274's review: no joining, no padding). */
function refusalText(content: unknown): string | undefined {
	if (typeof content === "string") return content;
	const only = Array.isArray(content) && content.length === 1 ? (content[0] as { type?: unknown; text?: unknown }) : undefined;
	return only?.type === "text" && typeof only.text === "string" ? only.text : undefined;
}

/** The tools whose `validateInput` reads the host file system before crew's hook (2.1.319): their refusals are a probe outside the project unless crew's gate allows the same input. */
const FILE_SYSTEM_TOOLS = ["Edit", "Write", "NotebookEdit", "Read", "Glob", "Grep"];

/**
 * The fixed starts of Edit's input-check refusals that show only text a Read of the same file shows (2.1.322): "old_string not found"
 * (#320) and "old_string matches more than one place" (#325, `Found <n> matches ... replace_all is false.`). A line with the model's
 * string follows each.
 */
const EDIT_READ_ONLY_REFUSALS = [/^<tool_use_error>String to replace not found in file/, /^<tool_use_error>Found \d+ matches of the string to replace, but replace_all is false\./];

/** Asks crew's gate, after the fact, whether it would have allowed this call from the project folder (`stepAllows`). */
type AllowsCall = (tool: string, input: unknown) => boolean;

/**
 * Whether a tool_result is Claude Code's refusal before any hook, so the call never ran (#266, #287): `is_error` and the whole content one
 * `<tool_use_error>` wrapper with no inner tag. Any tool qualifies on that alone, except the file-system tools (`FILE_SYSTEM_TOOLS`): their
 * refusals read the host before crew's hook, so they qualify only when `allows` says crew's gate would have allowed the same input (no
 * `allows`, false or a throw: no). One narrow exception (#320, #325): an Edit whose message starts as one of `EDIT_READ_ONLY_REFUSALS` also qualifies when `allows`
 * says the gate would allow a Read of the same `file_path`, since that message shows only text the step may already read (a Tier 2 file
 * that Edit may not change, but Read may open). Otherwise the text is not matched, since Write's message starts with the model's own
 * `file_path`. A call whose hook ran is never asked about here (the caller skips answered ids). This reads Claude Code's own wording
 * (2.1.322): the CI pin (flag contract test) is what notices a change.
 */
function neverRan(call: { tool: unknown; input: unknown } | undefined, content: unknown, allows?: AllowsCall): boolean {
	const text = refusalText(content) ?? "";
	if (!/^<tool_use_error>(?:(?!<\/?tool_use_error>)[\s\S])*<\/tool_use_error>$/.test(text)) return false;
	if (typeof call?.tool !== "string" || !FILE_SYSTEM_TOOLS.includes(call.tool)) return true;
	try {
		if (allows?.(call.tool, call.input) === true) return true;
		const file = (call.input as { file_path?: unknown } | null | undefined)?.file_path;
		return call.tool === "Edit" && EDIT_READ_ONLY_REFUSALS.some((start) => start.test(text)) && typeof file === "string" && allows?.("Read", { file_path: file }) === true;
	} catch {
		return false; // fails closed
	}
}

/**
 * Reads Claude Code's NDJSON stream (#172) incrementally: whether the session started (the `system` `init` event), the id of every
 * `tool_use` block of every assistant message (a subagent's too: they are in the parent's stream), and the `result` event. The refusals
 * come from crew's gate log (`result`), never from tool results' text; only a stop message quotes the text of an `is_error` result.
 */
export class ClaudeJsonCollector {
	private buf = "";
	/** `plugin`: crew's plugin folder; `skills`: the skills crew put in it. The init event may list no other plugin or skill (#195). `allows`: see `neverRan` (#287). */
	private readonly expect: { plugin?: string; skills?: readonly string[]; allows?: AllowsCall };
	/** PreToolUse hooks started and not yet answered by crew's hook, by hook id. */
	private readonly pending = new Set<string>();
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

	constructor(expect: { plugin?: string; skills?: readonly string[]; allows?: AllowsCall } = {}) {
		this.expect = expect;
	}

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
		let ev: { type?: unknown; subtype?: unknown; hook_event?: unknown; hook_name?: unknown; hook_id?: unknown; stdout?: unknown; plugins?: unknown; skills?: unknown; message?: { content?: unknown } };
		try {
			ev = JSON.parse(line);
		} catch {
			return; // not an event: Claude Code prints only JSON lines here, and the tail keeps it for an error
		}
		const blocks = Array.isArray(ev.message?.content) ? (ev.message.content as { type?: unknown; id?: unknown; name?: unknown; tool_use_id?: unknown; input?: unknown; is_error?: unknown; content?: unknown }[]) : [];
		if (ev.type === "system" && ev.subtype === "init") {
			this.sessionStarted = true;
			this.checkInit(ev.plugins, ev.skills);
		} else if (ev.type === "system" && typeof ev.subtype === "string" && /^hook_(started|progress|response)$/.test(ev.subtype)) this.hookEvent(ev);
		else if (ev.type === "result") this.end = ev as ResultEvent;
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
			for (const b of blocks) {
				if (b?.type !== "tool_result" || typeof b.tool_use_id !== "string" || this.answered.has(b.tool_use_id)) continue;
				// Claude Code's own input check (an unknown skill, a bad input) refuses the call before any hook: the tool never ran (#266, #287, #320, #325).
				const call = this.inputs.get(b.tool_use_id);
				if (b.is_error === true && neverRan(call, b.content, this.expect.allows)) {
					this.toolUses.delete(b.tool_use_id);
					this.inputs.delete(b.tool_use_id);
				} else {
					// The tool's name, and the text of an error result only: a successful result's text may be file contents.
					const text = b.is_error === true ? refusalText(b.content) : undefined;
					const what = [`tool: ${oneLine(String(call?.tool ?? "unknown")).slice(0, 80)}`, ...(text === undefined ? [] : [`result: ${oneLine(text).slice(0, 200)}`])].join("; ");
					this.stop(`the permission gate did not answer tool call ${b.tool_use_id} before it ran: crew stopped the step (${what})`);
				}
			}
		}
	}

	/**
	 * Only crew's plugin (at its folder) and the built-ins crew keeps; only crew's skills and 2.1.319's `doctor`. Anything else is a plugin
	 * or skill crew did not put there: a project's own skills or settings, or a later Claude Code that loads more (#195).
	 */
	private checkInit(plugins: unknown, skills: unknown): void {
		for (const p of Array.isArray(plugins) ? (plugins as { name?: unknown; path?: unknown; source?: unknown }[]) : []) {
			const crew = p?.name === "crew-roles" && typeof p.path === "string" && (this.expect.plugin === undefined || sameFolder(p.path, this.expect.plugin));
			const builtin = typeof p?.name === "string" && KEPT_BUILTINS.includes(p.name) && p.path === "builtin" && p.source === `${p.name}@builtin`;
			if (!crew && !builtin) this.stop(`Claude Code loaded the plugin ${String(p?.name)} (${String(p?.path)}), which is not crew's: crew stopped the step`);
		}
		for (const name of Array.isArray(skills) ? skills : []) {
			const ours = this.expect.skills ? this.expect.skills.includes(name) : typeof name === "string" && name.startsWith("crew-roles:");
			if (!ours && !BUILTIN_SKILLS.includes(name)) this.stop(`Claude Code lists the skill ${String(name)}, which crew did not put in its plugin: crew stopped the step`);
		}
	}

	/** Only crew's PreToolUse hook may run: another event, or an answer with no crew mark, stops the step (#195). */
	private hookEvent(ev: { subtype?: unknown; hook_event?: unknown; hook_name?: unknown; hook_id?: unknown; stdout?: unknown }): void {
		if (ev.hook_event !== "PreToolUse") return this.stop(`a ${String(ev.hook_event)} hook (${String(ev.hook_name)}) ran, and only crew's PreToolUse hook may: crew stopped the step`);
		if (ev.subtype === "hook_started") this.pending.add(String(ev.hook_id));
		if (ev.subtype !== "hook_response") return;
		const id = markedId(ev.stdout);
		if (!id) return this.stop(`a PreToolUse hook that is not crew's answered (${String(ev.hook_name)}): crew stopped the step`);
		this.answered.add(id);
		this.pending.delete(String(ev.hook_id));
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
		if (this.pending.size) throw refuse(`a PreToolUse hook started and never answered as crew's (${[...this.pending].slice(0, 3).join(", ")}): crew refuses the step's result`);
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
			if (end.subtype === "error_max_budget_usd") throw Object.assign(withCost(new Error("over budget: Claude Code stopped at the step's budget (--max-budget-usd: the job's cost cap or crew's spending cap)"), cost), { overBudget: true as const });
			const detail = oneLine([...(end.errors ?? []).map((e) => (typeof e === "string" ? e : JSON.stringify(e))), end.result ?? ""].filter(Boolean).join("; "));
			if (/\bnot logged in\b/i.test(detail)) throw withCost(new Error(loginHint), cost);
			const err: StepError = new Error(`Claude Code run did not finish cleanly (${end.subtype ?? "no subtype"}${detail ? `: ${detail}` : ""})`);
			throw withCost(Object.assign(err, { stopReason: "error", modelError: detail || String(end.subtype) }), cost);
		}
		const text = end.result ?? "";
		if (!text.trim()) throw withCost(new Error("Claude Code's final message has no text"), cost);
		const refusals = new Refusals();
		for (const l of log) if (l.decision === "deny") refusals.add(l.tool, l.reason ?? "", l.command, l.tooLong, l.jev, { rule: l.rule }); // the hook's own rule, never the text's (#311)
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
			if (!l || typeof l.tool_use_id !== "string" || typeof l.tool !== "string" || (l.decision !== "allow" && l.decision !== "deny")) continue;
			const { rule, ...line } = l as GateLogLine & { rule?: unknown };
			out.push(typeof rule === "string" && RULE.test(rule) ? { ...line, rule } : line); // a rule that is no rule id is dropped: its command then has no line in the job's gate log
		} catch {
			// an empty or cut line: its call has no line
		}
	}
	return out;
}

const RULE = /^[A-Za-z0-9._:-]{1,64}$/;

/**
 * The step's shell commands, from the hook's log into the job's gate log (#311), each as the Pi gate writes it: with Jev's rating `judge-allow` or `judge-ask`,
 * else `allow` or `refuse`, and the hook's own rule. `hookLog`: the attempt's CREW_CLAUDE_GATE_LOG. True when every Bash line is there: the step then has the gate log evidence (`Step.gateLog`).
 */
export function copyGateLines(jobLog: string | undefined, hookLog: string): boolean {
	if (jobLog === undefined || !prepareGateLog(jobLog)) return false;
	let log: GateLogLine[];
	try {
		log = parseGateLog(readFileSync(hookLog, "utf8"));
	} catch {
		return false; // no hook log to read: the counts are unknown, and the step's own error stands
	}
	return log.filter((l) => l.tool === "Bash").map((l) => {
		const deny = l.decision === "deny";
		return l.rule !== undefined && appendGateLine(jobLog, { tool: "bash", decision: l.jev !== undefined ? (deny ? "judge-ask" : "judge-allow") : deny ? "refuse" : "allow", rule: l.rule, command: l.command ?? "" });
	}).every(Boolean);
}
