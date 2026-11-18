import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, statSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Job } from "./types.ts";

/**
 * The gate's rule ids and log (northernaut-pi c189c06, ADR 0008 phase 2a, decision 7). Every refusal note of the gate ends with ` [rule <id>]`;
 * with CREW_GATE_LOG set the gate appends one JSON line per bash or powershell call to that file. Crew sets the path for every Pi step, keeps the
 * rule id of each refusal as data, and counts the job's log for `crew stats` and the panel. The durable and Claude Code engines run crew's own copy of the rules,
 * so crew writes their lines itself (`appendGateLine`, #311). Imports nothing of crew's own but types.
 */

/** The gate writes no line that would pass this size (extensions/lib/gate-log.ts GATE_LOG_MAX_BYTES). */
export const GATE_LOG_CAP = 1024 * 1024;
/** A log this close to the cap may have lost lines (a line is at most about 1 KiB): its counts are unknown. */
const NEAR_CAP = GATE_LOG_CAP - 4096;
const RULE_ID = /^[A-Za-z0-9._:-]{1,64}$/;
/** `<crew home>/jobs/<job id>/gate.log`: crew state, which the gate refuses to every step. Crew has no other per-job folder for Pi steps. */
export const gateLogPath = (home: string, jobId: string): string => join(home, "jobs", jobId, "gate.log");

/**
 * Creates the folder and an empty log before a step, so a log that is missing afterwards was removed, not never written (its counts are unknown),
 * and an empty one is a step with no shell command. False when it cannot: the step then runs without CREW_GATE_LOG.
 */
export function prepareGateLog(file: string): boolean {
	try {
		mkdirSync(dirname(file), { recursive: true });
		if (lstatSync(dirname(file)).isSymbolicLink()) return false; // a linked job folder (a junction on Windows) is not written through
		const noFollow = constants.O_NOFOLLOW ?? 0;
		if (!noFollow && lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) return false; // Windows has no O_NOFOLLOW: a file link is not written through
		closeSync(openSync(file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | noFollow, 0o600));
		return true;
	} catch {
		return false;
	}
}

/**
 * One line of crew's own gate (the durable and Claude Code engines, #311), in the Pi gate's shape: the decision, the rule of crew's own decision and the command
 * cut to 120 characters. True when it is in the file `prepareGateLog` made: not through a link, and never past the cap. A false makes the step's counts unknown.
 */
export function appendGateLine(file: string, line: { tool: string; decision: "allow" | "refuse" | "judge-allow" | "judge-ask"; rule: string; command: string }): boolean {
	const text = `${JSON.stringify({ tool: line.tool, decision: line.decision, rule: line.rule, parts: null, command: line.command.trim().slice(0, 120) })}\n`;
	let fd: number | undefined;
	try {
		if (!RULE_ID.test(line.rule) || lstatSync(dirname(file)).isSymbolicLink() || lstatSync(file).isSymbolicLink()) return false;
		fd = openSync(file, constants.O_WRONLY | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0));
		if (!fstatSync(fd).isFile() || fstatSync(fd).size + Buffer.byteLength(text) > GATE_LOG_CAP) return false;
		writeSync(fd, text);
		return true;
	} catch {
		return false;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

/** What the gate did with the commands of one rule: `allow` (the rule allowed it), `judge-allow` and `judge-ask` (Jev rated it), `refuse`. */
export interface RuleCounts {
	allow: number;
	judgeAllow: number;
	judgeAsk: number;
	refuse: number;
}
export interface GateCounts {
	commands: number;
	byRule: Record<string, RuleCounts>;
}

const FIELD = { allow: "allow", "judge-allow": "judgeAllow", "judge-ask": "judgeAsk", refuse: "refuse" } as const;

/** The commands a rule decided, and the share of them that ended refused or asked: a park or a stop. */
export const ruleCommands = (c: RuleCounts): number => c.allow + c.judgeAllow + c.judgeAsk + c.refuse;
export const ruleParkRate = (c: RuleCounts): number => (ruleCommands(c) ? Math.round(((c.judgeAsk + c.refuse) / ruleCommands(c)) * 100) / 100 : 0);

export function addCounts(into: GateCounts, more: GateCounts): void {
	into.commands += more.commands;
	const map = new Map(Object.entries(into.byRule));
	for (const [rule, c] of Object.entries(more.byRule)) {
		const have = map.get(rule) ?? { allow: 0, judgeAllow: 0, judgeAsk: 0, refuse: 0 };
		map.set(rule, { allow: have.allow + c.allow, judgeAllow: have.judgeAllow + c.judgeAllow, judgeAsk: have.judgeAsk + c.judgeAsk, refuse: have.refuse + c.refuse });
	}
	into.byRule = Object.fromEntries(map);
}

/**
 * The counts of a gate log, or undefined: unknown, never zero. A missing file, one near the cap, a line that is no whole JSON line of the
 * gate (a cut-off last line too), or an id or decision the gate does not write.
 */
export function readGateLog(file: string): GateCounts | undefined {
	let text: string;
	try {
		if (statSync(file).size > NEAR_CAP) return undefined;
		text = readFileSync(file, "utf8");
	} catch {
		return undefined;
	}
	if (text && !text.endsWith("\n")) return undefined;
	const rules = new Map<string, RuleCounts>();
	let commands = 0;
	for (const line of text.split("\n")) {
		if (!line) continue;
		let v: { decision?: unknown; rule?: unknown } | null;
		try {
			v = JSON.parse(line) as typeof v;
		} catch {
			return undefined;
		}
		if (v === null || typeof v !== "object" || Array.isArray(v)) return undefined; // null, a list, a number or a string: no line of the gate's
		const field = typeof v.decision === "string" && Object.hasOwn(FIELD, v.decision) ? FIELD[v.decision as keyof typeof FIELD] : undefined;
		if (!field || typeof v.rule !== "string" || !RULE_ID.test(v.rule)) return undefined;
		const c = rules.get(v.rule) ?? { allow: 0, judgeAllow: 0, judgeAsk: 0, refuse: 0 };
		c[field]++;
		rules.set(v.rule, c);
		commands++;
	}
	return { commands, byRule: Object.fromEntries(rules) };
}

/**
 * A job's gate counts: its log, when every step that ran (done, failed or still running) ran under a gate that writes one: its gate marker said schema
 * 3 or later (`step.gateLog`, kept for a failed step too, from the error). A step of an older gate or another engine wrote no line, and a running step
 * has not finished its lines, so counts of the rest would undercount: unknown. A durable or Claude Code step has the evidence when crew wrote a line for each of its shell commands. Crew creates the empty file before every step, so an empty file alone proves nothing.
 */
export function jobGateCounts(job: Pick<Job, "id" | "steps">, home: string): GateCounts | undefined {
	if (!/^j\d{12}[a-z0-9]{4}$/.test(job.id) || job.steps.some((s) => !s.gateLog)) return undefined;
	return readGateLog(gateLogPath(home, job.id));
}
