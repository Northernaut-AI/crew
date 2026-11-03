#!/usr/bin/env node
import { resolve } from "node:path";
import { GitActions } from "./actions.ts";
import { GhBoard, runBoard } from "./board.ts";
import { CI_DROP_ENV, CiGitActions, ciMain, publishMain } from "./ci.ts";
import { loadConfig, operatorModels } from "./config.ts";
import { createEngine } from "./engines/select.ts";
import { Crew } from "./flow.ts";
import { GitTrialEnv } from "./improve/env.ts";
import { IMPROVE_CAP_USD, Improver, SAMPLES } from "./improve/index.ts";
import { formatStats, jobStats } from "./stats.ts";
import { Store } from "./store.ts";
import type { Job } from "./types.ts";

const HELP = `crew: planner -> worker -> reviewer, with human approvals

  crew run "<task>" [--repo <path>]   start a job (plans, then waits for your approval)
  crew run --ci (--issue <owner/repo#N> | --task-file <file> | "<task>") [--handoff <dir>] [--cost-cap <usd>] [--repo <path>] [--result <file>]
                                      headless: reproduce, fix, review, draft PR (--handoff: bundle + handoff.json instead, no token);
                                      exit 0 PR or ready, 2 human/proposal, 3 over budget, 1 failed
  crew publish --handoff <dir> --repo <path> [--result <file>]
                                      push a verified hand-off and open its draft PR; exit 0 PR, 1 failed
  crew status [<job>]                 list jobs, or show one
  crew stats [--json]                 step time (p50, p95) and cost per role, from all jobs
  crew approve <job>                  approve the plan, or the reviewed branch (push + PR)
  crew reject <job> ["reason"]        cancel a job
  crew resume [<job>]                 continue a job after a crash or restart (default: all unfinished)
  crew log <job> [planner|worker|reviewer]   show step outputs
  crew improve <job> [--pi <path>] [--base <commit>]   learn from a finished job: test skill edits, propose winners on a local branch
  crew board [--repo <path>] [--max <n>] [--dry-run]   start jobs for ready GitHub issues (blockers closed), each in its own worktree`;

const NEXT: Partial<Record<Job["status"], string>> = {
	awaiting_plan_approval: "read the plan (crew log <job> planner), then: crew approve <job>",
	awaiting_push_approval: "check the review (crew log <job> reviewer), then: crew approve <job>  (Sphinx will ask you a question)",
	needs_human: "read crew log <job>; fix it by hand on the job branch, then crew approve <job> (reviews again), or crew reject <job>",
	failed: "see the note; fix the cause, then crew resume <job>",
	over_budget: "raise costCapUsd in .crew.json or reject the job",
	proposal: "Tier 2: read the proposal in the job file (ci.proposal); a human makes the change",
	ready: "hand-off written: crew publish --handoff <dir> --repo <path> pushes it and opens the draft PR",
};

function summary(job: Job): string {
	const lines = [
		`${job.id}  ${job.status}  round ${job.round}  $${job.costTotal.toFixed(2)}/${job.costCap}  ${job.repo}`,
		`  task: ${job.task}`,
		...(job.note ? [`  note: ${job.note}`] : []),
		...(job.prUrl ? [`  PR: ${job.prUrl}`] : []),
		...(NEXT[job.status] ? [`  next: ${NEXT[job.status]!.replaceAll("<job>", job.id)}`] : []),
	];
	return lines.join("\n");
}

const UNFINISHED: Job["status"][] = ["planning", "working", "reviewing", "pushing", "failed"];

async function main(argv: string[]) {
	const [cmd, ...rest] = argv;
	const store = new Store();
	// The engine is built on first use, so `crew status` and friends never need CREW_ENGINE to be valid.
	let crewOnce: Crew | undefined;
	const getCrew = async () => (crewOnce ??= new Crew(store, await createEngine({ ci: false }), new GitActions()));
	switch (cmd) {
		case "run": {
			if (rest.includes("--ci")) {
				process.exitCode = await ciMain(rest, async () => {
					// Inside ciMain's try: a bad CREW_MODELS or CREW_ENGINE becomes a failed result, not a crash without one.
					const models = operatorModels(process.env.CREW_MODELS);
					return new Crew(store, await createEngine({ ci: true, dropEnv: CI_DROP_ENV }), new CiGitActions(), (repo) => loadConfig(repo, models));
				});
				return;
			}
			const repoIdx = rest.indexOf("--repo");
			const repo = resolve(repoIdx >= 0 ? rest[repoIdx + 1] : process.cwd());
			const task = positional(rest, ["--repo"]).join(" ").trim();
			if (!task) throw new Error('usage: crew run "<task>" [--repo <path>]');
			console.log(`Planning in ${repo} ...`);
			console.log(summary(await (await getCrew()).start(task, repo)));
			return;
		}
		case "publish":
			process.exitCode = await publishMain(rest);
			return;
		case "status":
			console.log(rest[0] ? summary(store.load(rest[0])) : store.list().map(summary).join("\n\n") || "no jobs");
			return;
		case "stats": {
			const stats = jobStats(store.list());
			console.log(rest.includes("--json") ? JSON.stringify(stats, null, 2) : formatStats(stats));
			return;
		}
		case "approve":
			console.log(summary(await (await getCrew()).approve(need(rest[0]))));
			return;
		case "reject":
			console.log(summary(await (await getCrew()).reject(need(rest[0]), rest.slice(1).join(" ") || undefined)));
			return;
		case "resume": {
			const crew = await getCrew();
			const ids = rest[0] ? [rest[0]] : store.list().filter((j) => UNFINISHED.includes(j.status)).map((j) => j.id);
			if (!ids.length) console.log("nothing to resume");
			for (const id of ids) console.log(summary(await crew.resume(id)));
			return;
		}
		case "log": {
			const job = store.load(need(rest[0]));
			for (const s of job.steps.filter((s) => !rest[1] || s.role === rest[1])) {
				console.log(`\n===== ${s.role} round ${s.round} (${s.model}, ${s.status}, $${s.cost.toFixed(3)}) =====\n${s.output ?? s.error ?? ""}`);
			}
			return;
		}
		case "improve": {
			const piIdx = rest.indexOf("--pi");
			const baseIdx = rest.indexOf("--base");
			const piRepo = resolve(piIdx >= 0 ? rest[piIdx + 1] : resolve(process.env.USERPROFILE ?? process.env.HOME ?? ".", "dev", "northernaut-pi"));
			const id = need(positional(rest, ["--pi", "--base"])[0]);
			console.log(`Improving from job ${id} (skills in ${piRepo}); ${SAMPLES} runs per arm, cost cap $${IMPROVE_CAP_USD} ...`);
			const run = await new Improver(store, await createEngine({ ci: false }), new GitTrialEnv()).run(id, piRepo, baseIdx >= 0 ? rest[baseIdx + 1] : undefined);
			console.log(`${run.id}  ${run.status}  $${run.costTotal.toFixed(2)}/$${run.costCap}${run.note ? `  (${run.note})` : ""}`);
			run.candidates.forEach((e, i) => console.log(`  edit ${i + 1}: ${e.file}: ${e.reason}`));
			run.checks.forEach((c) => console.log(`  check: ${c.name}  (${c.command})`));
			run.rejected.forEach((r) => console.log(`  rejected: ${r.why}`));
			run.arms.forEach((a) => console.log(`  ${a.label}: ${a.why}${a.edit !== undefined && run.winners.includes(a.edit) ? "  <- wins" : ""}`));
			run.replay.forEach((r) => console.log(`  replay ${r.jobId} edit ${r.edit + 1}: baseline ${r.baseline ?? "-"}, with edit ${r.withEdit ?? "-"}${r.worse ? " (worse: dropped)" : ""}`));
			if (run.branch) console.log(`  next: review the commit on ${run.branch} in ${piRepo}, then from that folder: git spush -u origin ${run.branch} && gh pr create --fill`);
			return;
		}
		case "board": {
			const repoIdx = rest.indexOf("--repo");
			const maxIdx = rest.indexOf("--max");
			const repo = resolve(repoIdx >= 0 ? rest[repoIdx + 1] : process.cwd());
			const max = maxIdx >= 0 ? Number(rest[maxIdx + 1]) : 2;
			if (!(Number.isInteger(max) && max >= 1 && max <= 4)) throw new Error("--max must be 1-4");
			const dryRun = rest.includes("--dry-run");
			const r = await runBoard(await getCrew(), store, new GitActions(), new GhBoard(), repo, max, dryRun);
			console.log(`${repo}: ${r.ready} ready, ${r.active.length} active, ${r.waiting} waiting (blocked or PR open); max ${max} at once`);
			r.active.forEach((j) => console.log(`  active #${j.issue}: ${j.id} ${j.status}`));
			if (dryRun) r.picks.forEach((i) => console.log(`  would start #${i.number} ${i.title}`));
			if (!r.picks.length) console.log("  nothing to start now");
			r.started.forEach((j) => console.log(summary(j)));
			r.warnings.forEach((w) => console.log(`  warning: ${w}`));
			return;
		}
		default:
			console.log(HELP);
	}
}

/** Arguments that are not options or option values (options listed take one value). */
export function positional(args: string[], valueOptions: string[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < args.length; i++) {
		if (valueOptions.includes(args[i])) i++;
		else if (!args[i].startsWith("--")) out.push(args[i]);
	}
	return out;
}

function need(id: string | undefined): string {
	if (!id) throw new Error("job id required (see crew status)");
	return id;
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, "/").replace(/^\//, "")}` || process.argv[1]?.endsWith("cli.ts")) main(process.argv.slice(2)).catch((e) => {
	console.error(`crew: ${e instanceof Error ? e.message : e}`);
	process.exit(1);
});
