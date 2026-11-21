/** `crew board`: an Auto-pick pass, one issue (`--issue`), or a list run (`--issues`, `--list`, #96). Moved out of cli.ts for its file limit. */
import { resolve } from "node:path";
import { GitActions } from "./actions.ts";
import { driveAutoMerge, type MergeDeps } from "./auto-merge.ts";
import { type BoardJobOptions, GhBoard, runBoard, type Seen, startIssue } from "./board.ts";
import type { Crew } from "./flow.ts";
import { cancelList, createList, driveList, type ListDeps } from "./list-run.ts";
import { dismissList, LIST_ID, type ListRun } from "./list-state.ts";
import { type CrewSettings, readSettings, resolveRunOptions } from "./settings.ts";
import type { Store } from "./store.ts";
import type { Job } from "./types.ts";
import { pickModeArg } from "./pick-mode.ts";
import { pickSkipsArg } from "./pick-phases.ts";
import { phaseSkipNotes } from "./phase-skips.ts";

/** `crew board --issue <n>`: the issue to start, if any. */
export function boardIssueArg(args: string[]): number | undefined {
	const at = args.indexOf("--issue");
	if (at < 0) return undefined;
	if (args.includes("--dry-run")) throw new Error("--issue starts one job, so --dry-run does not apply");
	const n = Number(args[at + 1]);
	if (!(Number.isInteger(n) && n > 0)) throw new Error("--issue must be an issue number");
	return n;
}

/**
 * What a board job follows. Filing and the Tier 2 mode come from the settings; the global skips never do (ADR 0008). Only
 * `--issue <n>` takes `--skip-plan-approval` and `--skip-push-approval`, for that one job a person started (#123), and only
 * with the permission gate: `resolveRunOptions` refuses a skip on a plain run, as for `crew run`. It gets no settings, so they cannot add a skip.
 * With a skip, `--seen <n>=<time>` says when the person read the issue: crew refuses it if GitHub changed it since.
 */
export function boardJobOptions(settings: CrewSettings, args: string[], plain: boolean): BoardJobOptions {
	const flags = { skipPlanApproval: args.includes("--skip-plan-approval") || undefined, skipPushApproval: args.includes("--skip-push-approval") || undefined, skipPlan: args.includes("--skip-plan") || undefined, skipReview: args.includes("--skip-review") || undefined };
	const issue = boardIssueArg(args);
	if ((flags.skipPlanApproval || flags.skipPushApproval || flags.skipPlan || flags.skipReview) && issue === undefined) throw new Error("--skip-plan-approval, --skip-push-approval, --skip-plan and --skip-review go with --issue <n> only: Auto-pick and list runs set their own approvals");
	const skips = resolveRunOptions({ autoApprove: false }, flags, plain); // only its own flags: a board job never takes the default skips (#188)
	const seen = issue === undefined ? undefined : issueSeen(args, issue);
	if (seen !== undefined && !skips.skipPlanApproval && !skips.skipPushApproval && !skips.skipPlan && !skips.skipReview) throw new Error("--seen with --issue goes with a skip: without one, a person reads the plan anyway");
	const pickMode = pickModeArg(args); // #381: beats settings.json for each job
	const pickSkips = !plain && (pickSkipsArg(args) ?? settings.pickSkips); // ADR 0046: the picker decides the phase skips; flag over setting, never with no gate
	return { ...(pickMode ? { pickMode } : {}), ...(pickSkips ? { pickSkips: true } : {}), ...(resolveRunOptions(settings, {}).noIssues ? { noIssues: true } : {}), ...(settings.tier2 && settings.tier2 !== "ask" ? { tier2: settings.tier2 } : {}), ...(skips.skipPlanApproval ? { skipPlanApproval: true } : {}), ...(skips.skipPushApproval ? { skipPushApproval: true } : {}), ...(skips.skipPlan ? { skipPlan: true } : {}), ...(skips.skipReview ? { skipReview: true } : {}), ...(seen !== undefined ? { seen } : {}) };
}

/** `--issue <n> --seen <n>=<time>`: when the person read that one issue, or undefined with no `--seen`. */
function issueSeen(args: string[], n: number): string | undefined {
	const at = args.indexOf("--seen");
	if (at < 0) return undefined;
	const seen = seenArg(args[at + 1]);
	if (Object.keys(seen).length !== 1 || seen[n] === undefined) throw new Error(`--seen with --issue ${n} names that issue only: --seen ${n}=<time>`);
	return seen[n];
}

/** `crew board --issues 12,15,18` (a new list run) or `--list <run> [--skip | --cancel | --dismiss]` (an existing one); undefined for neither. */
export function listArgs(args: string[]): ({ issues: number[] } | { id: string; action: "resume" | "skip" | "cancel" | "dismiss" }) & { seen: Seen } | undefined {
	const at = (name: string) => {
		const i = args.indexOf(name);
		if (i >= 0 && (args[i + 1] === undefined || args[i + 1].startsWith("-"))) throw new Error(`${name} needs a value`);
		return i >= 0 ? args[i + 1] : undefined;
	};
	const [issues, id] = [at("--issues"), at("--list")];
	const seen = seenArg(at("--seen"));
	if (Object.keys(seen).length && !issues && !id && !args.includes("--issue")) throw new Error("--seen goes with --issue, --issues or --list");
	const other = ["--issue", "--max", "--dry-run", ...(id ? ["--repo", "--pick-mode", "--pick-skips", "--no-pick-skips"] : [])].find((f) => args.includes(f)); // a run keeps its pick mode (#381)
	if ((issues || id) && other) throw new Error(`${issues ? "--issues" : "--list"} does not go with ${other}`);
	if (issues && id) throw new Error("choose one of --issues and --list");
	const actions = (["--skip", "--cancel", "--dismiss"] as const).filter((f) => args.includes(f));
	if (actions.length > 1) throw new Error("choose one of --skip, --cancel and --dismiss");
	if (!id && actions.length) throw new Error("--skip, --cancel and --dismiss need --list <run>");
	if (id) {
		if (!LIST_ID.test(id)) throw new Error("--list needs a list run id (see the panel's Board)");
		return { id, action: actions.length ? (actions[0].slice(2) as "skip" | "cancel" | "dismiss") : "resume", seen };
	}
	if (issues === undefined) return undefined;
	const numbers = issues.split(",").map((t) => Number(t.trim()));
	if (!numbers.length || numbers.some((n) => !(Number.isInteger(n) && n > 0))) throw new Error("--issues must be issue numbers, comma separated: --issues 12,15,18");
	return { issues: numbers, seen };
}

/** `--seen 12=2026-11-06T10:00:00Z,15=...`: when the person last looked at each issue (GitHub's updatedAt the panel showed). */
function seenArg(text: string | undefined): Seen {
	const seen: Seen = {};
	for (const part of text ? text.split(",") : []) {
		const m = /^(\d+)=(\d{4}-\d\d-\d\dT[\d:.]+Z)$/.exec(part.trim());
		if (!m || Number.isNaN(Date.parse(m[2]))) throw new Error("--seen must be <issue>=<time>, comma separated: --seen 12=2026-11-06T10:00:00Z");
		seen[Number(m[1])] = m[2];
	}
	return seen;
}

/** A list run in a few lines: each issue's outcome or state, the PR, and what is left. */
export function listSummary(run: ListRun): string {
	return [
		`${run.id}  ${run.status}  ${run.repo}`,
		...run.issues.map((e, i) => `  #${e.number} ${e.outcome ?? (i === run.index ? "current" : "left")}${e.pr ? ` (PR #${e.pr})` : ""}${e.note ? `: ${e.note}` : ""}`),
		...(run.note ? [`  note: ${run.note}`] : []),
		...(run.status === "paused" ? [`  next: crew board --list ${run.id} (resume) | --skip | --cancel`] : []),
	].join("\n");
}

export async function boardMain(rest: string[], o: { store: Store; home: string; getCrew: () => Promise<Crew>; summary: (j: Job) => string; merges: () => Promise<MergeDeps> }): Promise<void> {
	// Board jobs never follow the global skips (ADR 0008); a list run sets its own (ADR 0012); one issue may have the person's (#123).
	const list = listArgs(rest); // first: it refuses --issue beside --issues or --list
	const jobOptions = boardJobOptions(readSettings(o.home), rest, process.env.CREW_PI_NO_EXTENSIONS === "1");
	const repoIdx = rest.indexOf("--repo");
	const repo = resolve(repoIdx >= 0 ? rest[repoIdx + 1] : process.cwd());
	if (list) {
		const { realExec } = await import("./panel/health.ts");
		const deps: ListDeps = { crew: await o.getCrew(), store: o.store, github: new GhBoard(), exec: realExec, cwd: o.home, home: o.home, jobOptions };
		if ("issues" in list) {
			const run = await createList(deps, repo, list.issues, list.seen);
			console.log(`List run ${run.id}: ${run.issues.map((e) => `#${e.number}`).join(", ")}. Crew approves each plan and push, and merges each PR, unless a stop applies (ADR 0012).`);
			return void console.log(listSummary(await driveList(deps, run.id)));
		}
		if (list.action === "dismiss") return void console.log(`${listSummary(await dismissList(o.home, list.id))}\n  dismissed: the Board no longer shows it`);
		return void console.log(listSummary(list.action === "cancel" ? await cancelList(deps, list.id) : await driveList(deps, list.id, list.action, list.seen)));
	}
	const maxIdx = rest.indexOf("--max");
	const max = maxIdx >= 0 ? Number(rest[maxIdx + 1]) : 2;
	if (!(Number.isInteger(max) && max >= 1 && max <= 4)) throw new Error("--max must be 1-4");
	const dryRun = rest.includes("--dry-run");
	const issueNumber = boardIssueArg(rest);
	if (issueNumber !== undefined) {
		if (jobOptions.skipPlanApproval) console.log("Plan approval is skipped for this job: no person approves the plan.");
		if (jobOptions.skipPushApproval) console.log("Push approval is skipped for this job: an approving review opens a draft PR with no person.");
		phaseSkipNotes(jobOptions).forEach((line) => console.log(line));
		const { job, warnings } = await startIssue(await o.getCrew(), o.store, new GhBoard(), repo, issueNumber, jobOptions);
		console.log(o.summary(job));
		warnings.forEach((w) => console.log(`  warning: ${w}`));
		const merged = await driveAutoMerge(await o.merges(), job.id); // as crew run: a job that ends at done goes on into auto merge (ADR 0044)
		if (merged.autoMerge?.result) console.log(`auto merge: ${merged.autoMerge.result}`);
		return;
	}
	const r = await runBoard(await o.getCrew(), o.store, new GitActions(), new GhBoard(), repo, max, dryRun, jobOptions);
	console.log(`${repo}: ${r.ready} ready, ${r.active.length} active, ${r.waiting} waiting (blocked or PR open)${r.skipped ? `, ${r.skipped} Tier 2 left to people (tier2: skip)` : ""}; max ${max} at once`);
	r.active.forEach((j) => console.log(`  active #${j.issue}: ${j.id} ${j.status}`));
	if (dryRun) r.picks.forEach((i) => console.log(`  would start #${i.number} ${i.title}`));
	if (!r.picks.length) console.log("  nothing to start now");
	r.started.forEach((j) => console.log(o.summary(j)));
	r.warnings.forEach((w) => console.log(`  warning: ${w}`));
}
