import { resolve } from "node:path";
import { checkEngine, isLocalPath } from "./run-options.ts";
import { applyHouseRules } from "./house-rules.ts";
import { applyOwnerRules, OWNER_KEYS } from "./owner-rules.ts";
import { applyModelChoices, checkModels } from "./settings-models.ts";
import { checkJobCostCap } from "./settings-spend.ts";
import { BOOLEANS, checkSettings, checkTier2, type CrewSettings, type RepoSettings, repoKey, type SettingsUpdate } from "./settings.ts";
import { mergeAskFor } from "./stops.ts";
import { cleanExclude, cleanGlobs, dropOrphans } from "./tier2-lists.ts";

/** The settings after a save from the panel, refused if no job could run with them. */
export function updateSettings(current: CrewSettings, update: SettingsUpdate): CrewSettings {
	// runTests, headless and askFor are the owner's (ADR 0036): the gate keeps every step away from the panel token, as for the skips.
	// tier2 only makes jobs stop earlier, so the panel may set it. tier2Paths only adds to what stops them, also with no risk-map.yml (#153).
	// The spending cap is the panel's too (#112): a panel token holder can already approve and start jobs.
	// tier2Exclude lowers a guard (#143): the owners chose to let the panel set it, after a confirm sheet that says what it does.
	const unknown = Object.keys(update).filter((k) => ![...BOOLEANS, "askFor", "tier2","tier2Paths", "tier2Exclude", "skipTier2Except", "models", "modelChoices", "repo", "spendCapUsd", "spendWindow", "jobCostCapUsd", "summaryMinutes", "engine", "houseRules", "pickMode", ...OWNER_KEYS].includes(k));
	if (unknown.length) throw new Error(`unknown field: ${unknown.join(", ")}`);
	const next: CrewSettings = { ...current };
	if (update.engine !== undefined) {
		if (update.repo !== undefined) throw new Error("engine is for all folders, not one: choose All folders under Applies to to change it"); // fix-INT1
		checkEngine(update.engine);
		if (update.engine === "pi") delete next.engine;
		else next.engine = update.engine;
	}
	if (update.spendCapUsd === null) {
		delete next.spendCapUsd;
		delete next.spendWindow;
	} else if (update.spendCapUsd !== undefined) next.spendCapUsd = update.spendCapUsd;
	if (update.spendWindow !== undefined) next.spendWindow = update.spendWindow;
	if (update.jobCostCapUsd === null) delete next.jobCostCapUsd;
	else if (update.jobCostCapUsd !== undefined) next.jobCostCapUsd = checkJobCostCap(update.jobCostCapUsd);
	if (update.autoApprove !== undefined) next.autoApprove = update.autoApprove;
	for (const key of ["skipPlanApproval", "skipPushApproval"] as const) {
		if (update[key] === undefined) continue;
		next[key] = update[key];
		// The panel saves both skips, so the old shorthand has nothing left to say: dropping it ends the second source of truth.
		if (update.autoApprove === undefined) delete next.autoApprove;
	}
	if (update.fileIssues !== undefined) next.fileIssues = update.fileIssues;
	if (update.headless === true) next.headless = true;
	if (update.headless === false) delete next.headless; // off is the default: dropped
	for (const key of ["runTests", "skipPlan", "skipReview", "pickSkips"] as const) if (update[key] !== undefined) next[key] = update[key];
	const askFor = update.askFor === undefined ? next.askFor : mergeAskFor(next.askFor, update.askFor);
	if (askFor) next.askFor = askFor;
	else delete next.askFor;
	if (update.skipTier2Except !== undefined) next.skipTier2Except = cleanGlobs(update.skipTier2Except, "skipTier2Except"); // only adds asks
	if (next.skipTier2Except?.length === 0) delete next.skipTier2Except;
	if (update.skipTier2 !== undefined) next.skipTier2 = update.skipTier2; // lowers a guard (ADR 0034), as tier2Exclude: the panel asks first, and the gate keeps secrets, its Always files and risk-map.yml
	if (update.triageNewJobs !== undefined) next.triageNewJobs = update.triageNewJobs; // it only adds a stop before a job starts
	if (update.fileEnhancements !== undefined) next.fileEnhancements = update.fileEnhancements; // as fileIssues: the panel can already file
	if (update.repoScriptCommands !== undefined) next.repoScriptCommands = update.repoScriptCommands; // inside the gate, after its checks: the panel can already grant a refused command
	if (update.summaryMinutes !== undefined) next.summaryMinutes = update.summaryMinutes; // when the panel shows the calls that can wait (#182)
	applyModelChoices(next, update); // the panel is the owner's (ADR 0036); allowSameModelReview lowers a guard, and the page states its risk
	if (update.tier2 !== undefined) {
		checkTier2(update.tier2);
		if (update.tier2 === "ask") delete next.tier2;
		else next.tier2 = update.tier2;
	}
	if (update.repo !== undefined) {
		if (typeof update.repo !== "string" || !isLocalPath(update.repo)) throw new Error("repo must be an absolute local path without ..");
		if (update.models === undefined && update.tier2Paths === undefined && update.tier2Exclude === undefined && update.autoAnswer === undefined && update.autoMerge === undefined && update.houseRules === undefined && !OWNER_KEYS.some((k) => update[k] !== undefined)) throw new Error("repo needs models, tier2Paths, tier2Exclude, autoAnswer, autoMerge, houseRules, allowedCommands, approvals or askOnly");
		const repo = resolve(update.repo);
		// The folder's entry is merged, not rebuilt: a models save keeps its globs, and a globs save keeps its models. A key written another way (#82) is that entry.
		const { [repoKey(next, repo) ?? repo]: old, ...others } = next.repos ?? {};
		const entry: RepoSettings = { ...old };
		if (update.autoAnswer !== undefined) entry.autoAnswer = update.autoAnswer; // the folder's own value (#208)
		if (update.autoMerge !== undefined) entry.autoMerge = update.autoMerge; // as the push skip, which the panel sets too (#116)
		applyOwnerRules(entry, update, true); // the owner's rules (ADR 0029)
		applyHouseRules(entry, update.houseRules, true);
		const models = update.models === undefined ? undefined : checkModels(update.models, "models");
		if (models) {
			if (Object.keys(models).length) entry.models = models;
			else delete entry.models;
		}
		if (update.tier2Paths !== undefined) {
			const globs = cleanGlobs(update.tier2Paths, "tier2Paths");
			if (globs.length) entry.tier2Paths = globs;
			else delete entry.tier2Paths;
		}
		if (update.tier2Exclude !== undefined) {
			const exclude = cleanExclude(update.tier2Exclude, "tier2Exclude", false);
			if (exclude.length) entry.tier2Exclude = exclude;
			else delete entry.tier2Exclude;
		}
		const repos = Object.keys(entry).length ? { ...others, [repo]: entry } : others;
		if (Object.keys(repos).length) next.repos = repos;
		else delete next.repos;
	} else {
		if (update.autoAnswer !== undefined) next.autoAnswer = update.autoAnswer; // the layers before a person (#208): the panel can already grant
		if (update.autoMerge !== undefined) next.autoMerge = update.autoMerge; // as the push skip, which the panel sets too (#116)
		applyOwnerRules(next, update, false);
		applyHouseRules(next, update.houseRules, false);
		if (update.models !== undefined) {
			const models = checkModels(update.models, "models");
			if (Object.keys(models).length) next.models = models;
			else delete next.models;
		}
		if (update.tier2Paths !== undefined) {
			const globs = cleanGlobs(update.tier2Paths, "tier2Paths");
			if (globs.length) next.tier2Paths = globs;
			else delete next.tier2Paths;
		}
		if (update.tier2Exclude !== undefined) {
			const exclude = cleanExclude(update.tier2Exclude, "tier2Exclude", false);
			if (exclude.length) next.tier2Exclude = exclude;
			else delete next.tier2Exclude;
			// A save that only puts protection back is never refused for another folder's half pair: that folder's orphan half goes with it (#167).
			// A save that adds an entry keeps the full check.
			if (next.repos && exclude.every((g) => (current.tier2Exclude ?? []).includes(g))) {
				next.repos = dropOrphans(next.repos, exclude);
				if (!Object.keys(next.repos).length) delete next.repos;
			}
		}
	}
	return checkSettings(next);
}
