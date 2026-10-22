#!/usr/bin/env node
import { resolve } from "node:path";
import { GitActions } from "./actions.ts";
import { PiEngine } from "./engine.ts";
import { Crew } from "./flow.ts";
import { Store } from "./store.ts";
import type { Job } from "./types.ts";

const HELP = `crew: planner -> worker -> reviewer, with human approvals

  crew run "<task>" [--repo <path>]   start a job (plans, then waits for your approval)
  crew status [<job>]                 list jobs, or show one
  crew approve <job>                  approve the plan, or the reviewed branch (push + PR)
  crew reject <job> ["reason"]        cancel a job
  crew resume [<job>]                 continue a job after a crash or restart (default: all unfinished)
  crew log <job> [planner|worker|reviewer]   show step outputs`;

const NEXT: Partial<Record<Job["status"], string>> = {
	awaiting_plan_approval: "read the plan (crew log <job> planner), then: crew approve <job>",
	awaiting_push_approval: "check the review (crew log <job> reviewer), then: crew approve <job>  (Sphinx will ask you a question)",
	needs_human: "read crew log <job>; fix by hand, then crew approve <job>, or crew reject <job>",
	failed: "see the note; fix the cause, then crew resume <job>",
	over_budget: "raise costCapUsd in .crew.json or reject the job",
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
	const crew = new Crew(store, new PiEngine(), new GitActions());
	switch (cmd) {
		case "run": {
			const repoIdx = rest.indexOf("--repo");
			const repo = resolve(repoIdx >= 0 ? rest[repoIdx + 1] : process.cwd());
			const task = rest.filter((_, i) => repoIdx < 0 || (i !== repoIdx && i !== repoIdx + 1)).join(" ").trim();
			if (!task) throw new Error('usage: crew run "<task>" [--repo <path>]');
			console.log(`Planning in ${repo} ...`);
			console.log(summary(await crew.start(task, repo)));
			return;
		}
		case "status":
			console.log(rest[0] ? summary(store.load(rest[0])) : store.list().map(summary).join("\n\n") || "no jobs");
			return;
		case "approve":
			console.log(summary(await crew.approve(need(rest[0]))));
			return;
		case "reject":
			console.log(summary(await crew.reject(need(rest[0]), rest.slice(1).join(" ") || undefined)));
			return;
		case "resume": {
			const ids = rest[0] ? [rest[0]] : store.list().filter((j) => UNFINISHED.includes(j.status)).map((j) => j.id);
			if (!ids.length) console.log("nothing to resume");
			for (const id of ids) {
				const job = store.load(id);
				if (job.status === "failed") {
					job.status = job.resumeFrom ?? (job.steps.at(-1)?.role === "reviewer" ? "reviewing" : job.steps.at(-1)?.role === "worker" ? "working" : "planning");
					store.save(job);
				}
				console.log(summary(await crew.resume(id)));
			}
			return;
		}
		case "log": {
			const job = store.load(need(rest[0]));
			for (const s of job.steps.filter((s) => !rest[1] || s.role === rest[1])) {
				console.log(`\n===== ${s.role} round ${s.round} (${s.model}, ${s.status}, $${s.cost.toFixed(3)}) =====\n${s.output ?? s.error ?? ""}`);
			}
			return;
		}
		default:
			console.log(HELP);
	}
}

function need(id: string | undefined): string {
	if (!id) throw new Error("job id required (see crew status)");
	return id;
}

main(process.argv.slice(2)).catch((e) => {
	console.error(`crew: ${e instanceof Error ? e.message : e}`);
	process.exit(1);
});
