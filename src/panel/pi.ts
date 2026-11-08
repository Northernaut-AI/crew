import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { engineKind } from "../engines/select.ts";
import { configModels, jobGateProven } from "../gate-proof.ts";
import { safeGitArgs } from "../improve/env.ts";
import { readSettings, settingsConfigFor } from "../settings.ts";
import { outcomeMetrics } from "../metrics.ts";
import type { Job } from "../types.ts";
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
		const kind = engineKind(process.env, readSettings(home).engine);
		return jobGateProven({ engine: kind }, configModels(settingsConfigFor(home)(repo ?? home)), process.env, repo);
	} catch {
		return false;
	}
}
