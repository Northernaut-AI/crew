import { COMMAND_RULES_SCHEMA } from "./pi-markers.ts";
import { type GateRowInfo, loadRowsApi } from "./gate-rows-api.ts";

/** What the Rules view reads from the installed gate (`GATE_ROWS`, `GATE_RULES_SCHEMA`, `isReadOnly`): its built-in rows, and whether it reads the owner's rows at all. */
export interface GateView {
	/** Why the installed gate's rules could not be read: every owner row is then shown inactive. */
	problem?: string;
	schema: number;
	rows: readonly GateRowInfo[];
	/** Whether the gate treats the command as plainly read-only (`isReadOnly`): an ask row for it never fires (ADR 0008 decision 4.2). */
	readOnly(command: string, cwd: string): boolean;
	/** The ids of the outside rows the gate ignores (its marker's `rowsIgnored`: an allow row that leads into a protected folder). Absent with a gate that has no such check. */
	dead?(rows: { id: string; path: string; do: string }[]): string[];
}

/** The installed gate's rows, or a view with the `problem` (it never throws: the Rules page must still open). */
export async function gateView(piRepo?: string, env: NodeJS.ProcessEnv = process.env): Promise<GateView> {
	try {
		const api = await loadRowsApi(piRepo);
		const dead = api.deadOutsideRows?.bind(api);
		return { schema: api.GATE_RULES_SCHEMA, rows: api.GATE_ROWS, readOnly: (c, cwd) => api.isReadOnly(c, cwd, true), ...(dead ? { dead: (rows) => dead(rows, env) } : {}) };
	} catch (e) {
		return { problem: e instanceof Error ? e.message : String(e), schema: 0, rows: [], readOnly: () => false };
	}
}

/** Whether the installed gate reads CREW_COMMAND_RULES: only then are the owner's rows in force. */
export const readsRows = (gate: GateView | undefined): boolean => !!gate && !gate.problem && gate.schema >= COMMAND_RULES_SCHEMA;
