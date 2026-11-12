/**
 * Claude Code's PreToolUse hook for a crew step (#172, ADR 0021): the hook's JSON on stdin, crew's decision on stdout. Claude Code runs
 * the copy crew made in the step's folder (exec form, `onFailure: "block"`), with the gate rules copied next to it (`gate-rules.ts`), so
 * it runs only from that copy: here in src/ it finds no rules and denies. One line per call goes to CREW_CLAUDE_GATE_LOG, which
 * ClaudeEngine checks against the stream after the step (every tool call must have one), with Jev's rating for each command it was asked
 * about (CREW_JEV_CHANNEL and CREW_JEV_TOKEN: the step's broker, #205). An allow prints the allow and exits 0; every
 * deny and every error prints the deny with its reason (also on stderr) and exits 2.
 */

import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { claudeVerdict, contextFromEnv, gateLogLine, gateMark, jevChannelFromEnv, withJev } from "./claude-gate.ts";
import { loadGateRules, loggedDecision } from "./durable-gate.ts";

/** The answer, with the call's id marked at the end, so the engine sees this hook answered it before the tool ran. */
const answer = (decision: "allow" | "deny", reason: string): void => {
	process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: `${reason}${id ? gateMark(id) : ""}` } })}\n`);
	if (decision === "deny") {
		process.stderr.write(`${reason}\n`);
		process.exitCode = 2;
	}
};

let id = "";
let tool = "";
let input: unknown;
const log = process.env.CREW_CLAUDE_GATE_LOG;
try {
	if (!log) throw new Error("CREW_CLAUDE_GATE_LOG is not set");
	const call = JSON.parse(readFileSync(0, "utf8")) as { tool_name?: unknown; tool_input?: unknown; tool_use_id?: unknown; cwd?: unknown };
	if (typeof call.tool_name !== "string" || typeof call.tool_use_id !== "string" || !call.tool_use_id) throw new Error("the hook input has no tool_name or tool_use_id");
	tool = call.tool_name;
	id = call.tool_use_id;
	input = call.tool_input;
	const rules = await loadGateRules(join(import.meta.dirname, "gate-rules.ts"));
	// A command the rules leave unchecked goes to Jev through crew's broker, when the step has one (#205); every other refusal stands.
	const ctx = contextFromEnv(process.env, rules);
	const verdict = claudeVerdict({ tool, input, cwd: call.cwd }, ctx, rules);
	const { reason, jev } = await withJev(tool, input, verdict.reason, jevChannelFromEnv(process.env), rules, ctx.root);
	// Logged before the answer: an allow that cannot be logged is a deny. The rule is the one of this decision (#311); a `jev` value means Jev was asked.
	appendFileSync(log, `${JSON.stringify(gateLogLine(id, tool, reason, input, jev, loggedDecision(verdict, jev !== undefined, reason).rule))}\n`);
	answer(reason === undefined ? "allow" : "deny", reason ?? "crew's permission gate allows it");
} catch (e) {
	const reason = `crew's permission gate could not check this tool call, so it is refused: ${e instanceof Error ? e.message : String(e)}`;
	try {
		if (log && id) appendFileSync(log, `${JSON.stringify(gateLogLine(id, tool, reason, input, undefined, "unchecked"))}\n`);
	} catch {
		// The deny below stands; the step fails its coverage check for the missing line.
	}
	answer("deny", reason);
}
