import { ownerCommandProblems } from "../owner-check.ts";
import { type CrewSettings, saveSettings, updateSettings } from "../settings.ts";
export { rulesView } from "../rules-view.ts";

/**
 * POST /api/settings: the update applied and saved, after the owner's allowed commands in it passed the save-time refusals (#278,
 * ADR 0029; src/owner-check.ts), which need the permission gate's rules. A refused entry saves nothing and the error says what to change.
 * `home`: the crew home, where the environment readers look when the update names no folder.
 */
export async function saveChecked(home: string, before: CrewSettings, body: Record<string, unknown>): Promise<CrewSettings> {
	const settings = updateSettings(before, body);
	if (Array.isArray(body.allowedCommands)) {
		const problems = await ownerCommandProblems(body.allowedCommands.filter((e): e is string => typeof e === "string"), typeof body.repo === "string" ? body.repo : home);
		if (problems.length) throw new Error(`allowedCommands: ${problems.join("; ")}`);
	}
	saveSettings(home, settings);
	return settings;
}
