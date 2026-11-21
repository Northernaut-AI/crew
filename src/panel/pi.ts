import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { engineKind } from "../engines/select.ts";
import { configModels, jobGateProven } from "../gate-proof.ts";
import { safeGitArgs } from "../improve/env.ts";
import { resolveRunOptions } from "../run-options.ts";
import { readSettings, settingsConfigFor } from "../settings.ts";
import { outcomeMetrics } from "../metrics.ts";
import type { EngineKind, Job, PickMode } from "../types.ts";
import type { Check, Exec } from "./health.ts";

/** Read-only view of Pi and northernaut-pi. Nothing here changes a file or a branch. */

export interface PiSession {
	name: string;
	modifiedAt: string;
	bytes: number;
}

/** Pi sessions (`<piDir>/sessions/<project>/<id>.jsonl`), newest first. Names only, no content. */
export function listPiSessions(piDir: string, limit = 50): PiSession[] {
	const root = join(piDir, "sessions");
	if (!existsSync(root)) return [];
	const out: (PiSession & { t: number })[] = [];
	for (const d of readdirSync(root, { withFileTypes: true })) {
		if (!d.isDirectory()) continue;
		for (const f of readdirSync(join(root, d.name))) {
			if (!f.endsWith(".jsonl")) continue;
			const st = statSync(join(root, d.name, f));
			out.push({ name: `${d.name}/${f}`, modifiedAt: st.mtime.toISOString(), bytes: st.size, t: st.mtimeMs });
		}
	}
	return out.sort((a, b) => b.t - a.t).slice(0, limit).map(({ t: _t, ...s }) => s);
}

/** `pi --list-models` as `provider/model` names. A row has a provider, a model and at least one more column; the header and any notice are left out. */
export function parseModelList(out: string): string[] {
	return out.split(/\r?\n/).map((l) => l.trim().split(/\s+/)).filter((c) => c.length >= 3 && c[0] !== "provider").map((c) => `${c[0]}/${c[1]}`);
}

export function listSkills(piRepo: string): { name: string; description: string }[] {
	const root = join(piRepo, "skills");
	if (!existsSync(root)) return [];
	const out: { name: string; description: string }[] = [];
	for (const d of readdirSync(root, { withFileTypes: true })) {
		const file = join(root, d.name, "SKILL.md");
		if (!d.isDirectory() || !existsSync(file)) continue;
		const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(file, "utf8"))?.[1] ?? "";
		out.push({ name: d.name, description: /^description:\s*(.+)$/m.exec(front)?.[1].trim() ?? "" });
	}
	return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Current branch and `improve/*` branches of the northernaut-pi checkout (the ones waiting for a human review). */
export async function piBranches(piRepo: string, exec: Exec): Promise<{ current?: string; improve: string[] }> {
	const git = (args: string[]) => exec("git", ["-C", piRepo, ...safeGitArgs(args)]);
	const cur = await git(["branch", "--show-current"]);
	const imp = await git(["branch", "--list", "improve/*"]);
	return {
		current: cur.code === 0 ? cur.out.trim() || undefined : undefined,
		improve: imp.code === 0 ? imp.out.split(/\r?\n/).map((l) => l.replace(/^[*+\s]+/, "").trim()).filter(Boolean) : [],
	};
}

/** `/api/system`: the connections, northernaut-pi's branches, skills and Pi sessions, and the outcome metrics of the last 30 days (#177). */
export async function systemData(o: { checks: Promise<Check[]>; piDir: string; piRepo: string; exec: Exec; home: string; jobs: Job[] }) {
	return { checks: await o.checks, sessions: listPiSessions(o.piDir), skills: listSkills(o.piRepo), branches: await piBranches(o.piRepo, o.exec), metrics: outcomeMetrics(o.jobs, o.home) };
}

/**
 * The skips' default as `crew run` decides it (#188, ADR 0024): the proof of the gate on the engine a new job starts on (CREW_ENGINE, else
 * `settings.engine` in `home`), with the models it runs on there. Settings no job could start with prove nothing.
 */
export function defaultGateProven(home: string, repo?: string): boolean {
	try {
		return engineGateProven(home, defaultEngine(home), repo);
	} catch {
		return false;
	}
}

/** `/api/config`: what a job sheet shows as the Settings value. `skips` and `phase` are what a new local job skips now (the approvals, and the planner and reviewer steps, ADR 0045); the Start job sheet starts its switches from them for an issue you wrote (ADR 0042). */
export function panelDefaults(home: string): { pickMode: PickMode; pickSkips: boolean; skips: { plan: boolean; push: boolean }; phase: { plan: boolean; review: boolean } } {
	const settings = readSettings(home);
	const run = resolveRunOptions(settings, {}, false, defaultGateProven(home));
	return { pickMode: settings.pickMode ?? "best", pickSkips: !!settings.pickSkips, skips: { plan: !!run.skipPlanApproval, push: !!run.skipPushApproval }, phase: { plan: !!run.skipPlan, review: !!run.skipReview } };
}

/** The same proof for a new job on `engine`, whatever the default is: what New job and Settings show when you pick that engine (fix round 1). */
export function engineGateProven(home: string, engine: EngineKind, repo?: string): boolean {
	try {
		return jobGateProven({ engine }, configModels(settingsConfigFor(home)(repo ?? home)), process.env, repo);
	} catch {
		return false;
	}
}

/** `/api/settings` `gateProofs`: the proof on each engine, so the panel shows the skips for the engine selected, not only the default. */
export const gateProofs = (home: string, repo?: string): Record<EngineKind, boolean> => ({ pi: engineGateProven(home, "pi", repo), durable: engineGateProven(home, "durable", repo), claude: engineGateProven(home, "claude", repo) });

/** The engine new jobs start on, as `crew run` picks it with no `--engine` (CREW_ENGINE, else `settings.engine`); an unknown CREW_ENGINE throws. */
export const defaultEngine = (home: string): EngineKind => engineKind(process.env, readSettings(home).engine);

/** `/api/settings` `proofEngine`: which proof the panel names; with an engine no job could start on, Pi's. */
export function proofEngine(home: string): EngineKind {
	try {
		return defaultEngine(home);
	} catch {
		return "pi";
	}
}
