import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gateRulesRepo } from "./gate-proof.ts";

/** A built-in row of the installed gate (`GATE_ROWS`, northernaut-pi c189c06 and later): an owner may turn off only a row with `locked: false`. */
export interface GateRowInfo {
	id: string;
	kind: string;
	reason: string;
	locked: boolean;
}

/** `parseCommandRules`' answer (ADR 0008 decision 4): the one parser the gate and crew share. */
export type CommandRulesParse = { status: "absent" } | { status: "ok"; rules: { rows: { id: string; do: string }[]; outside: unknown[]; off: string[] }; offIgnored: string[] } | { status: "unreadable"; why: string };

/** The parts of the installed gate's `gate-rules.ts` that CREW_COMMAND_RULES needs (c189c06 and later). */
export interface RowsApi {
	parseCommandRules(text: string | undefined, env?: Readonly<Record<string, string | undefined>>): CommandRulesParse;
	GATE_ROWS: readonly GateRowInfo[];
	GATE_RULES_SCHEMA: number;
	isReadOnly(command: string, cwd?: string, bash?: boolean): boolean;
	/** northernaut-pi 8db78da: the ids of the outside rows that are dead at the gate (the marker's `rowsIgnored`). An older gate has none. */
	deadOutsideRows?(rows: { id: string; path: string; do: string }[], env: Readonly<Record<string, string | undefined>>): string[];
}

/** Loads them the way DurableEngine loads the gate's rules (`loadGateRules`): from `<piRepo>/extensions/lib/gate-rules.ts`. A gate without them is too old: the error says so. */
export async function loadRowsApi(piRepo = gateRulesRepo()): Promise<RowsApi> {
	const file = join(piRepo, "extensions", "lib", "gate-rules.ts");
	if (!existsSync(file)) throw new Error(`gate rules ${file} not found (set CREW_PI_REPO to your northernaut-pi checkout)`);
	const mod = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
	const missing = ["parseCommandRules", "isReadOnly"].filter((n) => typeof mod[n] !== "function").concat(Array.isArray(mod.GATE_ROWS) ? [] : ["GATE_ROWS"], typeof mod.GATE_RULES_SCHEMA === "number" ? [] : ["GATE_RULES_SCHEMA"]);
	if (missing.length) throw new Error(`gate rules ${file} have no ${missing.join(", ")}: update northernaut-pi (c189c06 or later)`);
	return mod as unknown as RowsApi;
}
