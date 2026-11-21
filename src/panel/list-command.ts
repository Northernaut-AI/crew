/** The panel's `list` action (#96): the argv for `crew board --issues` or `crew board --list`, and what must not run twice. Also Start job's `crew board --issue` (#123), which shares `seen`. */
import { resolve } from "node:path";
import { LIST_ID, listRuns } from "../list-state.ts";
import type { RunRecord } from "./data.ts";
import type { ActionRequest, PanelRunner } from "./runner.ts";
import { pickModeArgs, pickSkipsArgs } from "./run-args.ts";

const DO = ["resume", "skip", "cancel", "dismiss"];

/** A new run (`repo`, `issues`) or an existing one (`listRun`, `listDo`), never both. */
export function listCommand(r: ActionRequest, repoPath: (v: unknown) => string): string[] {
	if (r.listRun !== undefined) {
		if (r.issues !== undefined || r.repo !== undefined || r.pickMode !== undefined || r.pickSkips !== undefined) throw new Error("listRun goes alone: the run knows its folder, issues and pick mode");
		if (typeof r.listRun !== "string" || !LIST_ID.test(r.listRun)) throw new Error("invalid list run id");
		if (r.listDo !== undefined && !DO.includes(r.listDo)) throw new Error("listDo must be resume, skip, cancel or dismiss");
		return ["board", "--list", r.listRun, ...(r.listDo && r.listDo !== "resume" ? [`--${r.listDo}`] : []), ...seenArgs(r.seen)];
	}
	if (r.listDo !== undefined) throw new Error("listDo needs listRun");
	const issues = r.issues;
	if (!Array.isArray(issues) || !issues.length || issues.length > 20 || !issues.every((n) => typeof n === "number" && Number.isInteger(n) && n > 0)) throw new Error("issues must be 1 to 20 issue numbers");
	if (new Set(issues).size !== issues.length) throw new Error("an issue is in the list twice");
	return ["board", "--repo", repoPath(r.repo), "--issues", issues.join(","), ...seenArgs(r.seen), ...pickModeArgs(r.pickMode), ...pickSkipsArgs(r.pickSkips)];
}

/**
 * Start job (`board` with `issueNumber`): the skips the person turned on for this one job, and with them `seen`, when they read
 * the issue (#123). The CLI refuses a skip with no gate, `seen` with no skip, and an issue GitHub changed after `seen`.
 */
export function boardIssueCommand(r: ActionRequest, repo: string): string[] {
	const on = (k: "skipPlanApproval" | "skipPushApproval" | "skipPlan" | "skipReview") => {
		if (r[k] !== undefined && typeof r[k] !== "boolean") throw new Error(`${k} must be true or false`);
		return r[k] === true;
	};
	const [plan, push, noPlanner, noReviewer] = [on("skipPlanApproval"), on("skipPushApproval"), on("skipPlan"), on("skipReview")];
	// The panel always shows the text it sends the time of: a skip without it would start from text nobody saw (the CLI keeps its own rule).
	const seen = r.seen && typeof r.seen === "object" ? (r.seen as Record<string, unknown>)[String(r.issueNumber)] : undefined;
	if ((plan || push || noPlanner || noReviewer) && seen === undefined) throw new Error(`a skip needs seen for issue ${r.issueNumber}: when you read its text`);
	return ["board", "--repo", repo, "--issue", String(r.issueNumber), ...(plan ? ["--skip-plan-approval"] : []), ...(push ? ["--skip-push-approval"] : []), ...(noPlanner ? ["--skip-plan"] : []), ...(noReviewer ? ["--skip-review"] : []), ...seenArgs(r.seen), ...pickModeArgs(r.pickMode), ...pickSkipsArgs(r.pickSkips)];
}

/** `seen` (#96): issue number to GitHub's updatedAt as the page showed it; the CLI refuses an issue changed since. */
function seenArgs(seen: unknown): string[] {
	if (seen === undefined) return [];
	if (!seen || typeof seen !== "object" || Array.isArray(seen)) throw new Error("seen must be an object of issue number: time");
	const parts = Object.entries(seen).map(([n, t]) => {
		if (!/^[1-9]\d{0,9}$/.test(n) || typeof t !== "string" || !/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(t) || Number.isNaN(Date.parse(t))) throw new Error("seen must map issue numbers to UTC times");
		return `${n}=${t}`;
	});
	if (parts.length > 20) throw new Error("seen has too many issues");
	return parts.length ? ["--seen", parts.join(",")] : [];
}

/** What the run record keeps: the folder of a new run, or the run it acts on. */
export const listRecord = (r: ActionRequest): Partial<RunRecord> => (r.listRun !== undefined ? { listRun: r.listRun, ...(r.listDo ? { listDo: r.listDo } : {}) } : { repo: resolve(r.repo as string) });

/** One new run per folder, one action per run at a time. A cancel is never busy: it must reach a run that is being driven. */
export const listBusyKey = (r: Pick<RunRecord, "repo" | "listRun" | "listDo">): string | undefined => (r.listDo === "cancel" ? undefined : r.listRun ? `list:${r.listRun}` : `list:${r.repo}`);

/**
 * A `list` record whose run file says done or cancelled (#138): its process may still be closing, but it drives nothing, so it is
 * not busy. A new run's record names no run: its run is the first one of its folder created after the record started.
 */
export function listRunEnded(home: string, rec: Pick<RunRecord, "action" | "repo" | "listRun" | "startedAt">): boolean {
	if (rec.action !== "list") return false;
	const run = rec.listRun ? listRuns(home).find((r) => r.id === rec.listRun) : listRuns(home, rec.repo).filter((r) => r.createdAt >= rec.startedAt).at(-1);
	return run?.status === "done" || run?.status === "cancelled";
}

/**
 * When the panel starts: each list run still `running` whose driving process is gone (a reboot, a crash) goes on in a new
 * `list` run. A run that cannot start is said on the console, and the Board shows it with Resume.
 */
export function resumeLists(home: string, runner: Pick<PanelRunner, "start">): void {
	for (const run of listRuns(home).filter((r) => r.status === "running" && !r.driver)) {
		try {
			runner.start({ action: "list", profile: "crew", listRun: run.id });
		} catch (e) {
			console.error(`crew panel: list run ${run.id} did not resume: ${e instanceof Error ? e.message : e}`);
		}
	}
}
