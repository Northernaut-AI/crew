import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig, type CrewConfig } from "./config.ts";
import { parseVerdict, workerPrompt } from "./prompts.ts";
import { newJobId, type Store } from "./store.ts";
import type { Engine, Job } from "./types.ts";

/**
 * crew improve: learn from a finished job (the HarnessÂ² idea).
 *
 *  1. coach (read-only) reads the job's logbook and proposes up to 3 small edits to shared skills.
 *  2. each edit is tried on the SAME task, in a throwaway worktree at the job's starting commit,
 *     next to an unchanged baseline run (worker + reviewer, one round each).
 *  3. an edit wins only if it beats the baseline (approved where the baseline was not, or fewer
 *     must-fix items) without costing more than 1.5x.
 *  4. winners are committed to a LOCAL branch in northernaut-pi. Nothing is pushed or merged:
 *     a human reads the evidence and pushes it as a PR (Sphinx check, review, approval).
 */

export interface Edit {
	file: string;
	find: string;
	replace: string;
	reason: string;
}

export interface TrialResult {
	label: string;
	edit?: number;
	verdict?: string;
	musts: number;
	cost: number;
	error?: string;
}

export interface ImproveRun {
	id: string;
	jobId: string;
	repo: string;
	piRepo: string;
	baseSha: string;
	status: "running" | "proposed" | "no_winner" | "no_candidates" | "over_budget" | "failed";
	candidates: Edit[];
	rejected: { edit: unknown; why: string }[];
	trials: TrialResult[];
	winners: number[];
	branch?: string;
	costTotal: number;
	costCap: number;
	note?: string;
	createdAt: string;
}

/** Git and file work for trials. Swappable in tests. */
export interface TrialEnv {
	/** New worktree at `baseSha` on a new branch; returns its path. */
	worktree(repo: string, baseSha: string, branch: string, name: string): Promise<string>;
	/** Head commit of a worktree. */
	headOf(path: string): Promise<string>;
	/** Copy of piRepo/skills with `edit` applied (if any); returns the skills folder. */
	skillsCopy(piRepo: string, name: string, edit?: Edit): Promise<string>;
	/** Commit `edits` to a new local branch in piRepo (never pushes). */
	commitEdits(piRepo: string, branch: string, edits: Edit[], message: string): Promise<void>;
}

/** Only skill instructions may be changed by improve: never extensions, settings or rules files. */
export const EDITABLE = /^skills\/[a-z0-9-]+\/(SKILL\.md|references\/[a-z0-9-]+\.md)$/;
export const IMPROVE_CAP_USD = 3;
const MAX_EDITS = 3;

export function countMusts(review: string): number {
	return review.split(/\r?\n/).filter((l) => /\[must\]/i.test(l) || /^\s*(\d+\.|-)\s*\*{0,2}must\b/i.test(l)).length;
}

/** True when `c` clearly beats the baseline `b`. */
export function beats(c: TrialResult, b: TrialResult): boolean {
	if (c.error) return false;
	if (b.error) return c.verdict === "APPROVE";
	if (c.cost > Math.max(b.cost * 1.5, b.cost + 0.05)) return false;
	const ca = c.verdict === "APPROVE";
	const ba = b.verdict === "APPROVE";
	if (ca !== ba) return ca;
	return c.musts < b.musts;
}

/** Edits from the coach's reply (a ```json block), checked against the real files. */
export function parseEdits(reply: string, readFile: (path: string) => string | undefined): { edits: Edit[]; rejected: { edit: unknown; why: string }[] } {
	const block = reply.match(/```json\s*([\s\S]*?)```/)?.[1] ?? reply.match(/\[[\s\S]*\]/)?.[0];
	const rejected: { edit: unknown; why: string }[] = [];
	if (!block) return { edits: [], rejected: [{ edit: reply.slice(0, 200), why: "no JSON list found" }] };
	let list: unknown;
	try {
		list = JSON.parse(block);
	} catch {
		return { edits: [], rejected: [{ edit: block.slice(0, 200), why: "invalid JSON" }] };
	}
	if (!Array.isArray(list)) return { edits: [], rejected: [{ edit: list, why: "not a list" }] };
	const edits: Edit[] = [];
	for (const raw of list.slice(0, MAX_EDITS)) {
		const e = raw as Partial<Edit>;
		if (typeof e?.file !== "string" || typeof e.find !== "string" || typeof e.replace !== "string" || typeof e.reason !== "string") {
			rejected.push({ edit: raw, why: "missing file/find/replace/reason" });
			continue;
		}
		const file = e.file.replace(/\\/g, "/").replace(/^\.\//, "");
		if (!EDITABLE.test(file)) {
			rejected.push({ edit: raw, why: `not an editable skill file: ${file}` });
			continue;
		}
		const text = readFile(file);
		if (text === undefined) {
			rejected.push({ edit: raw, why: `file not found: ${file}` });
			continue;
		}
		const n = text.split(e.find).length - 1;
		if (!e.find || n !== 1) {
			rejected.push({ edit: raw, why: `find text must appear exactly once in ${file} (found ${n})` });
			continue;
		}
		if (e.replace.length > e.find.length + 600) {
			rejected.push({ edit: raw, why: "edit too large (keep improvements small)" });
			continue;
		}
		edits.push({ file, find: e.find, replace: e.replace, reason: e.reason });
	}
	return { edits, rejected };
}

export function coachPrompt(job: Job, skillFiles: string[]): string {
	const cut = (s = "") => (s.length > 4000 ? `${s.slice(0, 4000)}\n[...cut]` : s);
	const steps = job.steps
		.filter((s) => s.status === "done")
		.map((s) => `--- ${s.role} round ${s.round} ---\n${cut(s.output)}`)
		.join("\n\n");
	return [
		"You are the COACH. You are read-only. Study a finished crew job and propose up to 3 small, general improvements to the shared skills, so future jobs need fewer review rounds and fewer must-fix items.",
		"Read the skill files you want to change (paths below are relative to this folder). Each edit must:",
		"- change one skill file, with `find` copied EXACTLY from the file (it must appear once) and `replace` as the new text;",
		"- be small (a sentence or a bullet) and general: it should help any future task, not just this one;",
		"- fix a pattern visible in the reviewer feedback below. If there is none, return [].",
		"Reply with ONLY a ```json block: [{\"file\": \"skills/<name>/SKILL.md\", \"find\": \"...\", \"replace\": \"...\", \"reason\": \"...\"}]",
		"",
		`Editable skill files: ${skillFiles.join(", ")}`,
		"",
		`Job ${job.id}: ${job.task}`,
		`Review rounds: ${job.round}. Final verdict: ${job.verdict ?? "n/a"}. Cost: $${job.costTotal.toFixed(2)}.`,
		"",
		steps,
	].join("\n");
}

function trialReviewerPrompt(job: Job, baseSha: string): string {
	return [
		"You are the REVIEWER in an improve trial. You did not write this change.",
		`Use the reviewer skill. Review git diff ${baseSha}..HEAD in this folder.`,
		"Do not edit files. You may rerun tests.",
		`Task it should satisfy: ${job.task}`,
		"Your report MUST contain exactly one line starting with 'Verdict:' followed by APPROVE, REQUEST CHANGES or NEEDS HUMAN.",
	].join("\n");
}

export class Improver {
	private readonly store: Store;
	private readonly engine: Engine;
	private readonly env: TrialEnv;
	private readonly configFor: (repo: string) => CrewConfig;
	private readonly dir: string;

	constructor(store: Store, engine: Engine, env: TrialEnv, configFor: (repo: string) => CrewConfig = loadConfig) {
		this.store = store;
		this.engine = engine;
		this.env = env;
		this.configFor = configFor;
		this.dir = join(store.dir, "..", "improve");
		mkdirSync(this.dir, { recursive: true });
	}

	private save(run: ImproveRun): ImproveRun {
		writeFileSync(join(this.dir, `${run.id}.json`), JSON.stringify(run, null, 2));
		return run;
	}

	/** `baseOverride`: starting commit for jobs recorded before crew saved one (older jobs). */
	async run(jobId: string, piRepo: string, baseOverride?: string): Promise<ImproveRun> {
		const job = this.store.load(jobId);
		const cfg = this.configFor(job.repo);
		const plan = job.steps.find((s) => s.role === "planner" && s.status === "done")?.output;
		const baseSha = baseOverride ?? job.steps.find((s) => s.role === "worker" && s.headBefore)?.headBefore;
		if (baseOverride !== undefined && !/^[0-9a-f]{7,40}$/.test(baseOverride)) throw new Error(`invalid --base commit: ${baseOverride}`);
		if (!plan || !baseSha) throw new Error(`job ${jobId} has no completed plan or worker step to learn from (older job? pass --base <commit>)`);
		const run: ImproveRun = {
			id: `i${newJobId().slice(1)}`, jobId, repo: job.repo, piRepo, baseSha, status: "running",
			candidates: [], rejected: [], trials: [], winners: [], costTotal: 0, costCap: IMPROVE_CAP_USD, createdAt: new Date().toISOString(),
		};
		this.save(run);
		try {
			// 1. coach
			const skillFiles = listSkillFiles(piRepo);
			const coach = await this.engine.runStep({
				role: "coach", sessionId: `${run.id}-coach`, model: cfg.models.coach, tools: cfg.tools.coach,
				prompt: coachPrompt(job, skillFiles), cwd: piRepo, resume: false,
			});
			run.costTotal += coach.cost;
			const { edits, rejected } = parseEdits(coach.text, (f) => (existsSync(join(piRepo, f)) ? readFileSync(join(piRepo, f), "utf8") : undefined));
			run.candidates = edits;
			run.rejected = rejected;
			this.save(run);
			if (!edits.length) return this.finish(run, "no_candidates", "the coach proposed no usable edit");

			// 2. trials: baseline first, then each candidate
			// Every trial (baseline too) is told to read the same skill files, so the edit is the only difference.
			const mustRead = [...new Set(edits.map((e) => e.file))];
			const labels: { label: string; edit?: number }[] = [{ label: "baseline" }, ...edits.map((_, i) => ({ label: `edit ${i + 1}`, edit: i }))];
			for (const [i, t] of labels.entries()) {
				if (run.costTotal > run.costCap) return this.finish(run, "over_budget", `cost $${run.costTotal.toFixed(2)} > cap $${run.costCap}`);
				run.trials.push(await this.trial(run, job, cfg, plan, i, t.label, t.edit === undefined ? undefined : edits[t.edit], t.edit, mustRead));
				run.costTotal = run.trials.reduce((s, x) => s + x.cost, coach.cost);
				this.save(run);
			}

			// 3. score
			const base = run.trials[0];
			run.winners = run.trials.filter((t) => t.edit !== undefined && beats(t, base)).map((t) => t.edit!);
			if (!run.winners.length) return this.finish(run, "no_winner", "no edit beat the baseline");

			// 4. propose (local branch only)
			run.branch = `improve/${run.id}`;
			const winners = run.winners.map((i) => edits[i]);
			await this.env.commitEdits(piRepo, run.branch, winners, this.commitMessage(run, job, winners));
			return this.finish(run, "proposed");
		} catch (err) {
			return this.finish(run, "failed", err instanceof Error ? err.message : String(err));
		}
	}

	private async trial(run: ImproveRun, job: Job, cfg: CrewConfig, plan: string, i: number, label: string, edit?: Edit, editIndex?: number, mustRead: string[] = []): Promise<TrialResult> {
		const name = `${run.id}-t${i}`;
		const result: TrialResult = { label, edit: editIndex, musts: 0, cost: 0 };
		try {
			const branch = `improve-trial/${name}`;
			const cwd = await this.env.worktree(job.repo, run.baseSha, branch, name);
			const skillsDir = await this.env.skillsCopy(run.piRepo, name, edit);
			// The trial works in its own worktree: never in the job's real repo.
			const trialJob: Job = { ...job, repo: cwd, branch, round: 1 };
			const before = await this.env.headOf(cwd);
			const worker = await this.engine.runStep({
				role: "worker", sessionId: `${name}-worker`, model: cfg.models.worker, tools: cfg.tools.worker,
				prompt: `${mustRead.length ? `Before you start, read these skill files and follow them: ${mustRead.map((f) => join(dirname(skillsDir), f)).join(", ")}\n\n` : ""}${workerPrompt(trialJob, plan)}`,
				cwd, resume: false, skillsDir,
			});
			result.cost += worker.cost;
			if ((await this.env.headOf(cwd)) === before) throw new Error("trial worker made no commits (not scored)");
			const reviewer = await this.engine.runStep({
				role: "reviewer", sessionId: `${name}-reviewer`, model: cfg.models.reviewer, tools: cfg.tools.reviewer,
				prompt: trialReviewerPrompt(job, run.baseSha), cwd, resume: false, skillsDir,
			});
			result.cost += reviewer.cost;
			result.verdict = parseVerdict(reviewer.text);
			result.musts = countMusts(reviewer.text);
		} catch (err) {
			result.error = err instanceof Error ? err.message : String(err);
		}
		return result;
	}

	private finish(run: ImproveRun, status: ImproveRun["status"], note?: string): ImproveRun {
		run.status = status;
		run.note = note;
		return this.save(run);
	}

	private commitMessage(run: ImproveRun, job: Job, winners: Edit[]): string {
		const rows = run.trials.map((t) => `${t.label}: verdict ${t.verdict ?? "-"}, must ${t.musts}, $${t.cost.toFixed(2)}${t.error ? `, error ${t.error}` : ""}`);
		return [
			`improve: ${winners.length} skill edit(s) learned from crew job ${job.id}`,
			"",
			...winners.map((w) => `- ${w.file}: ${w.reason}`),
			"",
			`Trials on the same task (${job.task.slice(0, 80)}), one round each:`,
			...rows,
			"",
			`crew improve run ${run.id}, total $${run.costTotal.toFixed(2)}`,
		].join("\n");
	}
}

function listSkillFiles(piRepo: string): string[] {
	const root = join(piRepo, "skills");
	if (!existsSync(root)) return [];
	const out: string[] = [];
	for (const d of readdirSync(root, { withFileTypes: true })) {
		if (d.isDirectory() && existsSync(join(root, d.name, "SKILL.md"))) out.push(`skills/${d.name}/SKILL.md`);
	}
	return out;
}
