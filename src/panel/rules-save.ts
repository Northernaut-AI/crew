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
		const scoped = ownerRulesFor(settings, typeof body.repo === "string" ? repoEntry(settings, body.repo) : undefined);
		const why = await rowsProblem(scoped); // the gate's own parser, so crew and the gate never disagree
		if (why) throw new Error(`command rows: ${why}`);
	}
	saveSettings(home, settings);
	return settings;
}
