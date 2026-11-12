/**
 * The Settings "Rules" rows (#278, ADR 0029): the rules crew and the permission gate already use, each with its source, the pattern as
 * written, a reason and what happens (`ask`, `refuse`, `allow`). Nothing here decides anything: the lists it reads decide, and the owner's
 * own rows come from `settings.json`. In phase A every gate row is locked; crew cannot change what the gate enforces.
 */
import { ALWAYS_TIER2, CREW_ALWAYS_TIER2, DEFAULT_TIER2 } from "./tier2-lists.ts";
import { GATE_DANGEROUS, GATE_OTHER, GATE_OUTBOUND } from "./gate-rows.ts";
import { localStops } from "./list-stops.ts";
import { ASK_ONLY_NAMES, isAskName, ownerRulesFor } from "./owner-rules.ts";
import type { CommandRow, OutsideRow } from "./owner-row-keys.ts";
import { type CrewSettings, repoEntry } from "./settings.ts";
import { type GateView, readsRows } from "./gate-view.ts";
import { DELETER_LOCK, deleterProblem } from "./owner-row-keys.ts";

export interface RuleRow {
	id: string;
	source: "built-in" | "gate" | "yours";
	action: "ask" | "refuse" | "allow";
	pattern: string;
	reason: string;
	/** Why the row cannot be changed here, or absent when the owner may. */
	locked?: string;
	/** For your rows: the scope that holds it. */
	scope?: "all folders" | "this folder";
	/** The kind of row: a gate row's `kind`, or `block`, `ask`, `outside` for yours. */
	kind?: string;
	/** Your row is saved but not in force, and why: the installed gate does not read command rows (schema below 3, or its rules did not load), or it ignores this outside row (`DEAD_ROW`). */
	inactive?: string;
	/** An ask row whose command is plainly read-only: the gate never reaches the ask. */
	neverFires?: true;
	/** A built-in gate row you may turn off (the installed gate marks it `locked: false`, and it deletes no folder). */
	canTurnOff?: true;
	/** You turned this gate row off. */
	off?: true;
	/** Folder view only: the row is turned off for all folders, so it is off here and only the All folders view can turn it back on. */
	inherited?: true;
	/** Folder view only: a row of this folder has the same id, so this row for all folders is not in force here. */
	replaced?: string;
	/** What a block row does and does not stop. */
	note?: string;
}

/** Said next to every block row (ADR 0008 decision 4). */
export const BLOCK_NOTE = "stops the command when it is typed; it does not stop code the worker writes and then runs";
const NO_ROWS = (gate: GateView | undefined) => (gate?.problem ? `the installed gate's rules could not be read (${gate.problem})` : `the installed gate (schema ${gate?.schema ?? "unknown"}) does not read command rows: update northernaut-pi`);

const REPLACED = "a row of this folder has the same id and replaces it here";
/** The gate's marker names such a row in `rowsIgnored` (northernaut-pi 8db78da). */
export const DEAD_ROW = "the gate ignores this row: its path leads into your home folder, crew's home or Pi's agent folder, so it allows nothing";
const GATE_LOCK = "the permission gate enforces this whatever crew sends (northernaut-pi): crew cannot lift it. Changing it is phase B of ADR 0029";
const CREW_LOCK = "crew keeps this for every job and engine, whatever the settings say";
const APPROVAL_NAMES: Record<string, string> = { plan: "the plan, before any work", push: "the review, before the push", merge: "the PR, before crew merges it" };

/** The rows for one scope: `folder` undefined is All folders. `allowedCommands` is the scope's own list (the form edits it); `approvals`, `askOnly` and `gateList` are what applies there. */
export function rulesView(settings: CrewSettings, folder?: string, gate?: GateView, cwd = process.cwd()): { rows: RuleRow[]; approvals: "ask" | "list"; askOnly: string[]; allowedCommands: string[]; commandRows: unknown[]; outsideRows: unknown[]; turnedOff: string[]; gateList: boolean; gate: { schema: number; problem?: string; reads: boolean }; names: readonly string[] } {
	const own = folder ? repoEntry(settings, folder) : undefined;
	const scoped = ownerRulesFor(settings, own);
	const stops = localStops([]).map((r): RuleRow => ({ id: r.id, source: "built-in", action: "ask", pattern: r.id, reason: r.rule }));
	const tier2 = DEFAULT_TIER2.map((g): RuleRow => (ALWAYS_TIER2.includes(g)
		? { id: `tier2:${g}`, source: "gate", action: "ask", pattern: g, reason: "", locked: GATE_LOCK }
		: { id: `tier2:${g}`, source: "built-in", action: "ask", pattern: g, reason: "" }));
	const crew = CREW_ALWAYS_TIER2.map((g): RuleRow => ({ id: `tier2:${g}`, source: "built-in", action: "ask", pattern: g, reason: "Claude Code's own config, agents, skills and memory file", locked: CREW_LOCK }));
	const live = gate && !gate.problem && gate.rows.length > 0;
	const reads = readsRows(gate);
	const off = (own ? own.turnedOff : settings.turnedOff) ?? []; // the scope the form edits
	const inheritedOff = own ? (settings.turnedOff ?? []).filter((id) => !off.includes(id)) : [];
	const fromGate = (gate?.rows ?? []).map((r): RuleRow => {
		const keep = r.locked ? GATE_LOCK : deleterProblem(r.id) ? DELETER_LOCK : undefined;
		return { id: r.id, source: "gate", action: "refuse", kind: r.kind, pattern: r.id, reason: r.reason, ...(keep ? { locked: keep } : inheritedOff.includes(r.id) ? { off: true as const, inherited: true as const } : { canTurnOff: true as const, ...(off.includes(r.id) ? { off: true as const } : {}) }) };
	});
	const gateRows = live ? fromGate : [
		...GATE_DANGEROUS.map((r, i): RuleRow => ({ id: `dangerous:${i}`, source: "gate", action: "refuse", pattern: r.pattern, reason: r.reason, locked: GATE_LOCK })),
		...GATE_OUTBOUND.map((r, i): RuleRow => ({ id: `outbound:${i}`, source: "gate", action: "refuse", pattern: r.pattern, reason: r.reason, locked: GATE_LOCK })),
		...GATE_OTHER.map((r): RuleRow => ({ id: r.id, source: "gate", action: "refuse", pattern: r.pattern, reason: r.reason, locked: GATE_LOCK })),
	];
	const inactive = reads ? undefined : NO_ROWS(gate);
	const owner = (rows: { id: string; note?: string }[] | undefined, scope: RuleRow["scope"], make: (r: never) => Partial<RuleRow>, taken: { id: string }[] = []): RuleRow[] => (rows ?? []).map((r) => ({ id: `row:${scope}:${r.id}`, source: "yours", scope, reason: r.note ?? "", ...(inactive ? { inactive } : {}), ...(taken.some((t) => t.id === r.id) ? { replaced: REPLACED } : {}), ...make(r as never) } as RuleRow));
	const commandRows = (rows: CommandRow[] | undefined, scope: RuleRow["scope"], taken?: CommandRow[]) => owner(rows, scope, (r: CommandRow) => (r.do === "block"
		? { kind: "block", action: "refuse", pattern: r.cmd, note: BLOCK_NOTE }
		: { kind: "ask", action: "ask", pattern: r.cmd, ...(gate && !gate.problem && gate.readOnly(r.cmd.replace(/\*$/, "").trim(), cwd) ? { neverFires: true as const } : {}) }), taken);
	const outsideRows = (rows: OutsideRow[] | undefined, scope: RuleRow["scope"], taken?: OutsideRow[]) => {
		const dead = new Set(rows?.length && reads ? gate?.dead?.(rows) : []);
		return owner(rows, scope, (r: OutsideRow) => ({ kind: "outside", action: r.do === "block" ? "refuse" : r.do, pattern: r.path, ...(dead.has(r.id) ? { inactive: DEAD_ROW } : {}) }), taken);
	};
	const mine = (entries: string[] | undefined, scope: RuleRow["scope"], action: "allow" | "ask"): RuleRow[] => (entries ?? []).map((e) => ({ id: `${action}:${scope}:${e}`, source: "yours", action, pattern: e, reason: action === "allow" ? "runs on this machine without asking" : isAskName(e) ? (APPROVAL_NAMES[e] ?? "a stop-list row") : "a person is asked first", scope }));
	const yours = [
		...mine(settings.allowedCommands, "all folders", "allow"), ...mine(own?.allowedCommands, "this folder", "allow"),
		...mine(settings.askOnly, "all folders", "ask"), ...mine(own?.askOnly, "this folder", "ask"),
		...commandRows(settings.commandRows, "all folders", own?.commandRows), ...commandRows(own?.commandRows, "this folder"),
		...outsideRows(settings.outsideRows, "all folders", own?.outsideRows), ...outsideRows(own?.outsideRows, "this folder"),
	];
	const scope = own ?? settings;
	return { rows: [...stops, ...tier2, ...crew, ...gateRows, ...yours], approvals: scoped.approvals, askOnly: scoped.askOnly, allowedCommands: (own ? own.allowedCommands : settings.allowedCommands) ?? [], commandRows: scope.commandRows ?? [], outsideRows: scope.outsideRows ?? [], turnedOff: scope.turnedOff ?? [], gateList: scoped.gateList, gate: { schema: gate?.schema ?? 0, ...(gate?.problem ? { problem: gate.problem } : {}), reads }, names: ASK_ONLY_NAMES };
}
