/**
 * The Settings "Rules" rows (#278, ADR 0029): the rules crew and the permission gate already use, each with its source, the pattern as
 * written, a reason and what happens (`ask`, `refuse`, `allow`). Nothing here decides anything: the lists it reads decide, and the owner's
 * own rows come from `settings.json`. In phase A every gate row is locked; crew cannot change what the gate enforces.
 */
import { ALWAYS_TIER2, CREW_ALWAYS_TIER2, DEFAULT_TIER2 } from "./tier2-lists.ts";
import { GATE_DANGEROUS, GATE_OTHER, GATE_OUTBOUND } from "./gate-rows.ts";
import { localStops } from "./list-stops.ts";
import { ASK_ONLY_NAMES, isAskName, ownerRulesFor } from "./owner-rules.ts";
import { type CrewSettings, repoEntry } from "./settings.ts";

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
}

const GATE_LOCK = "the permission gate enforces this whatever crew sends (northernaut-pi): crew cannot lift it. Changing it is phase B of ADR 0029";
const CREW_LOCK = "crew keeps this for every job and engine, whatever the settings say";
const APPROVAL_NAMES: Record<string, string> = { plan: "the plan, before any work", push: "the review, before the push", merge: "the PR, before crew merges it" };

/** The rows for one scope: `folder` undefined is All folders. `allowedCommands` is the scope's own list (the form edits it); `approvals` and `askOnly` are what applies there. */
export function rulesView(settings: CrewSettings, folder?: string): { rows: RuleRow[]; approvals: "ask" | "list"; askOnly: string[]; allowedCommands: string[]; names: readonly string[] } {
	const own = folder ? repoEntry(settings, folder) : undefined;
	const scoped = ownerRulesFor(settings, own);
	const stops = localStops([]).map((r): RuleRow => ({ id: r.id, source: "built-in", action: "ask", pattern: r.id, reason: r.rule }));
	const tier2 = DEFAULT_TIER2.map((g): RuleRow => (ALWAYS_TIER2.includes(g)
		? { id: `tier2:${g}`, source: "gate", action: "ask", pattern: g, reason: "", locked: GATE_LOCK }
		: { id: `tier2:${g}`, source: "built-in", action: "ask", pattern: g, reason: "" }));
	const crew = CREW_ALWAYS_TIER2.map((g): RuleRow => ({ id: `tier2:${g}`, source: "built-in", action: "ask", pattern: g, reason: "Claude Code's own config, agents, skills and memory file", locked: CREW_LOCK }));
	const gate = [
		...GATE_DANGEROUS.map((r, i): RuleRow => ({ id: `dangerous:${i}`, source: "gate", action: "refuse", pattern: r.pattern, reason: r.reason, locked: GATE_LOCK })),
		...GATE_OUTBOUND.map((r, i): RuleRow => ({ id: `outbound:${i}`, source: "gate", action: "refuse", pattern: r.pattern, reason: r.reason, locked: GATE_LOCK })),
		...GATE_OTHER.map((r): RuleRow => ({ id: r.id, source: "gate", action: "refuse", pattern: r.pattern, reason: r.reason, locked: GATE_LOCK })),
	];
	const mine = (entries: string[] | undefined, scope: RuleRow["scope"], action: "allow" | "ask"): RuleRow[] => (entries ?? []).map((e) => ({ id: `${action}:${scope}:${e}`, source: "yours", action, pattern: e, reason: action === "allow" ? "runs on this machine without asking" : isAskName(e) ? (APPROVAL_NAMES[e] ?? "a stop-list row") : "a person is asked first", scope }));
	const yours = [
		...mine(settings.allowedCommands, "all folders", "allow"), ...mine(own?.allowedCommands, "this folder", "allow"),
		...mine(settings.askOnly, "all folders", "ask"), ...mine(own?.askOnly, "this folder", "ask"),
	];
	return { rows: [...stops, ...tier2, ...crew, ...gate, ...yours], approvals: scoped.approvals, askOnly: scoped.askOnly, allowedCommands: (own ? own.allowedCommands : settings.allowedCommands) ?? [], names: ASK_ONLY_NAMES };
}
