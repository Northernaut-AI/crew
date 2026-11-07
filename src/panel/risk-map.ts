import { resolve } from "node:path";
import { mergeTier2, riskMapGlobs, tier2Builtins } from "../ci-checks.ts";
import { type CrewSettings, repoEntry, settingsTier2 } from "../settings.ts";

/**
 * What the Risk map section shows for a scope: the built-in lists, the globs that apply with their sources, the built-in entries
 * the settings leave out (#143): `excluded.global` for all folders, `excluded.folder` this folder's own, and `own`, the folder's entry
 * as the server matches it (`repoEntry`, #82): the page never looks a folder up in `repos` itself, where a key in another letter case
 * on Windows would show no paths, and a save would then replace them.
 */
export function riskMap(settings: CrewSettings, repo: string | undefined, platform: NodeJS.Platform = process.platform) {
	const global = settings.tier2Paths ?? [];
	const globalExclude = settings.tier2Exclude ?? [];
	if (!repo) return { ...tier2Builtins(), sources: mergeTier2(undefined, [], global, globalExclude), excluded: { global: globalExclude, folder: [] }, own: {} };
	const { folder, exclude } = settingsTier2(settings, repo, platform);
	const own = repoEntry(settings, repo, platform) ?? {};
	return { ...tier2Builtins(), sources: mergeTier2(riskMapGlobs(repo), folder, global, exclude), excluded: { global: globalExclude, folder: own.tier2Exclude ?? [] }, own };
}

/**
 * What POST /api/settings answers besides the settings: `excluded`, the scope's built-in entries left out now, so the next Remove or
 * Put back starts from them (#143), and `dropped`, the orphan halves a put back for all folders took out of folder lists (#167).
 * Built from the settings alone, never from risk-map.yml: a map that cannot be read must not turn a saved change into an error (#167).
 */
export function saveAnswer(before: CrewSettings, after: CrewSettings, repo: unknown, platform: NodeJS.Platform = process.platform): { excluded: { global: string[]; folder: string[] }; dropped: { folder: string; entries: string[] }[] } {
	const folder = typeof repo === "string" ? (repoEntry(after, resolve(repo), platform)?.tier2Exclude ?? []) : [];
	// Only a save for all folders drops a folder's entries; a folder's own save changes its own list as asked.
	const dropped = typeof repo === "string" ? [] : Object.entries(before.repos ?? {}).flatMap(([path, e]) => {
		const entries = (e.tier2Exclude ?? []).filter((g) => !(repoEntry(after, path, platform)?.tier2Exclude ?? []).includes(g));
		return entries.length ? [{ folder: path, entries }] : [];
	});
	return { excluded: { global: after.tier2Exclude ?? [], folder }, dropped };
}
