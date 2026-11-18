import { ownerCommandProblems } from "../owner-check.ts";
import { rowsProblem } from "../owner-rows.ts";
import { ownerRulesFor } from "../owner-rules.ts";
import { type CrewSettings, repoEntry, saveSettings, updateSettings } from "../settings.ts";
export { gateView } from "../gate-view.ts";
export { rulesView } from "../rules-view.ts";

/**
 * POST /api/settings: the update applied and saved, after the owner's allowed commands in it passed the save-time refusals (#278,
 * ADR 0029; src/owner-check.ts), which need the permission gate's rules. A refused entry saves nothing and the error says what to change.
 * Block, ask and outside rows and the turned-off ids are read by the installed gate's own parser first (ADR 0008 phase 2b, `rowsProblem`).
 * `home`: the crew home, where the environment readers look when the update names no folder.
 */
export async function saveChecked(home: string, before: CrewSettings, body: Record<string, unknown>): Promise<CrewSettings> {
	const settings = updateSettings(before, body);
	if (Array.isArray(body.allowedCommands)) {
		const problems = await ownerCommandProblems(body.allowedCommands.filter((e): e is string => typeof e === "string"), typeof body.repo === "string" ? body.repo : home);
		if (problems.length) throw new Error(`allowedCommands: ${problems.join("; ")}`);
	}
	if (["commandRows", "outsideRows", "turnedOff"].some((k) => body[k] !== undefined)) {
		const why = await scopesProblem(settings, typeof body.repo === "string" ? body.repo : undefined);
		if (why) throw new Error(`command rows: ${why}`);
	}
	saveSettings(home, settings);
	return settings;
}

/**
 * The rows of every scope a save changes, as a step gets them (#313): a folder's save its merged set (All folders and the folder, so the gate's limits count both);
 * an All folders save the global set and then every folder's merged set, since each of them changed. The gate's own parser reads each, so crew and the gate never disagree.
 */
async function scopesProblem(settings: CrewSettings, repo: string | undefined): Promise<string | undefined> {
	for (const folder of repo === undefined ? [undefined, ...Object.keys(settings.repos ?? {})] : [repo]) {
		const why = await rowsProblem(ownerRulesFor(settings, folder === undefined ? undefined : repoEntry(settings, folder)));
		if (why) return folder === undefined ? why : `${why} (the rows of all folders and of ${folder} count together)`;
	}
	return undefined;
}

/**
 * What a save's rows replace, in words, for the answer of POST /api/settings (#313): a folder's row with the id of an All folders row takes its place in that folder.
 * Nothing when the save sent no rows.
 */
export function replacedNotes(settings: CrewSettings, body: Record<string, unknown>): string[] {
	if (body.commandRows === undefined && body.outsideRows === undefined) return [];
	const own = typeof body.repo === "string" ? [[body.repo, repoEntry(settings, body.repo)] as const] : Object.entries(settings.repos ?? {});
	return own.flatMap(([folder, entry]) => (["commandRows", "outsideRows"] as const).flatMap((key) => {
		const ids = (entry?.[key] ?? []).map((r) => r.id).filter((id) => (settings[key] ?? []).some((g) => g.id === id));
		return ids.length ? [`In ${folder}, the folder's own ${ids.map((id) => JSON.stringify(id)).join(", ")} of ${key} ${ids.length === 1 ? "replaces the All folders row" : "replace the All folders rows"} with the same id.`] : [];
	}));
}
