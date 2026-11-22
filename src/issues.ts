import { notOnGitHub } from "./gh-hosts.ts";
import { redact, safeMarkdown } from "./ci-pr-body.ts";
import { holdMarker } from "./branch-hold.ts";
import { issueUrlParts } from "./issue-block.ts";
import type { Actions, Finding, Job } from "./types.ts";
import { workBase } from "./work-base.ts";

/** What filing needs: gh's issue calls, and whether origin is a GitHub host (#223). The diff and the dependency link (#327) are optional: without them an issue is filed with no hold. */
type FilingActions = Pick<Actions, "findIssue" | "createIssue" | "searchIssues" | "originUrls" | "githubHosts" | "sshHost"> & Partial<Pick<Actions, "changedFiles" | "blockIssue">>;

/**
 * Bugs and ideas a step found outside its task. House rule 20 says to file them, but the permission gate stops
 * a crew step from sending anything out, so a step writes a `crew-issues` block and crew files it at the first stop
 * after a worker step (`awaiting_push_approval` too), after the push for board and CI jobs, or on `crew issues <job> --file` (#331).
 * Everything here is model text: checked, then cleaned.
 */

/** An issue or PR as crew's duplicate checks read it. `body` is other people's text. */
export interface IssueRef {
	kind: "issue" | "pr";
	number: number;
	title: string;
	url: string;
	state: string;
	body: string;
}

/** To a closing fence, or to the end of the text when a cut-off step never wrote one. */
const BLOCK = /^[ \t]*```crew-issues[ \t]*\r?\n([\s\S]*?)(?:^[ \t]*```[ \t]*(?:\r?\n|$)|(?![\s\S]))/gm;
const WHERE = /^[^\s:,`]+:\d+(?:-\d+)?(?:\s*,\s*[^\s:,`]+:\d+(?:-\d+)?)*$/;
/** One pass, so text injected through a reported bug cannot flood the tracker. The rest wait for the next pass. */
const MAX_PER_PASS = 10;
/** `fileEnhancements` (#118): the most ideas crew files for one job while it runs, so a loop cannot flood the tracker. */
export const MAX_ENHANCEMENTS_PER_JOB = 20;
export const NOT_FILED = "Issues not filed:";
/** (#327) The note when a filed issue could not be marked as blocked. */
export const NOT_BLOCKED = "Issues not marked blocked:";
const FILING_NOTE = new RegExp(`${NOT_FILED}|${NOT_BLOCKED}`);

/** Model text crew posts on GitHub (filed issues, an accepted proposal): safeMarkdown, with emails and home folders hidden too. */
// ponytail: patterns only, so an unknown secret shape or a person's name gets through; a human can edit a filed issue.
export function cleanModelText(text: string, max: number): string {
	// Addresses before safeMarkdown, which breaks the @ of an address that follows `_`. Secrets before addresses: a URL's password can look like one.
	return safeMarkdown(redact(text).replace(/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, "[email]"), max)
		.replace(/(?:\/Users|\/home)\/[^/\s`]+/g, "~")
		.replace(/\b[A-Za-z]:\\Users\\[^\\\s`]+/g, "~");
}

function checkFinding(item: unknown): Finding | string {
	if (typeof item !== "object" || item === null) return "an issue must be a JSON object";
	const { kind, title, where, impact, fix } = item as Record<string, unknown>;
	const name = typeof title === "string" ? `"${cleanModelText(title.slice(0, 80), 200)}"` : "an issue";
	if (typeof title !== "string" || title.trim().length < 5 || title.length > 120 || /[\r\n]/.test(title)) return `${name}: title must be one line of 5 to 120 characters`;
	if (kind !== "bug" && kind !== "enhancement") return `${name}: kind must be bug or enhancement`;
	if (typeof where !== "string" || !WHERE.test(where.trim())) return `${name}: where must be file:line`;
	if (typeof impact !== "string" || !impact.trim()) return `${name}: impact is required`;
	if (typeof fix !== "string" || !fix.trim()) return `${name}: fix is required`;
	return { kind, title: cleanModelText(title, 200), where: cleanModelText(where.trim(), 500), impact: cleanModelText(impact, 2000), fix: cleanModelText(fix, 2000) };
}

export function parseFindings(text: string): { findings: Finding[]; problems: string[] } {
	const findings: Finding[] = [];
	const problems: string[] = [];
	for (const [, raw] of text.matchAll(BLOCK)) {
		let items: unknown;
		try {
			items = JSON.parse(raw);
		} catch {
			problems.push("an issues block is not valid JSON");
			continue;
		}
		if (!Array.isArray(items)) {
			problems.push("an issues block must be a JSON array");
			continue;
		}
		for (const item of items) {
			const checked = checkFinding(item);
			if (typeof checked === "string") problems.push(checked);
			else findings.push(checked);
		}
	}
	return { findings, problems };
}

/** The report without its blocks: what later steps, verdict parsing and PR bodies read. */
export const withoutFindings = (text: string): string => text.replace(BLOCK, "").trim();

const sameTitle = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const places = (where: string) => where.split(",").flatMap((w) => {
	const m = /^(.*):(\d+)(?:-(\d+))?$/.exec(w.trim());
	return m ? [{ file: m[1], from: Number(m[2]), to: Number(m[3] ?? m[2]) }] : [];
});

/** Longest range that still names one place: a worker could report `a.ts:1-999999` and so hide every later finding in that file (#81). */
const MAX_PLACE_LINES = 20;

// shortcut: two different bugs on one line count as one, and the first report wins. Within one job only: across jobs, findIssue compares titles.
const samePlace = (a: string, b: string) =>
	places(a).some((p) => places(b).some((q) => p.file === q.file && (p.from === q.from || (p.to - p.from <= MAX_PLACE_LINES && q.to - q.from <= MAX_PLACE_LINES && p.from <= q.to && q.from <= p.to))));

/** Saves what a step reported, one finding per title or per file and line across the job. Reviewers word one problem many ways. */
export function addFindings(job: Job, text: string): void {
	const { findings, problems } = parseFindings(text);
	if (problems.length) job.findingProblems = [...(job.findingProblems ?? []), ...problems];
	if (findings.length) job.findings = uniqueFindings([...(job.findings ?? []), ...findings]);
}

/** The first report of each problem. Also for a job saved before crew compared file and line, which may hold repeats. */
export function uniqueFindings(all: Finding[]): Finding[] {
	const kept: Finding[] = [];
	for (const f of all) if (!kept.some((o) => sameTitle(o.title, f.title) || samePlace(o.where, f.where))) kept.push(f);
	return kept;
}

export const pendingFindings = (job: Job): Finding[] => (job.findings ?? []).filter((f) => !f.issueUrl);

/**
 * A finding the job filed but GitHub does not yet hold behind the finder's issue (#327): its link is still to make. Only in the finder
 * issue's own repo: a link names an issue number of one repo, so an issue filed elsewhere (a fork's origin) keeps its text line only.
 */
export const unlinkedFindings = (job: Job): Finding[] =>
	(job.findings ?? []).filter((f) => f.issueUrl && !f.duplicate && f.dependsOn !== undefined && f.blockedBy === undefined && issueUrlParts(f.issueUrl)?.repo === job.issueRepo);

/** Filing has work: a finding to file, or a link to make (#327). */
export const needsFiling = (job: Job): boolean => pendingFindings(job).length > 0 || unlinkedFindings(job).length > 0;

/**
 * (#327) The finder job's issue number when the finding names a file the job changed: that work is not merged yet, so a job for the
 * finding would start on a base without it. Never when the job has no issue (`findingBranch` holds that one, #330) or no worker step. A diff crew
 * cannot read still holds: better held than started on the wrong base, and a person removes the link on GitHub.
 * The diff runs in the main checkout, as filing does: the worktree may be gone, the branch commits are not.
 */
export async function findingDependency(actions: Partial<Pick<Actions, "changedFiles">>, job: Job, f: Finding): Promise<number | undefined> {
	if (job.issue === undefined || !job.issueRepo) return undefined;
	return (await namesJobWork(actions, job, f)) ? job.issue : undefined;
}

/**
 * (#330) The finder job's branch when the job has no issue (a New job not triaged, a fix-PR job: `pushTo`, the PR's own branch) and the
 * finding names a file the job changed, as `findingDependency` decides it. GitHub's link needs an issue, so the board holds the finding's
 * issue by the branch instead (src/branch-hold.ts) until a PR from it is merged. A name crew would not write back is no hold.
 */
export async function findingBranch(actions: Partial<Pick<Actions, "changedFiles">>, job: Job, f: Finding): Promise<string | undefined> {
	if (job.issue !== undefined) return undefined;
	const branch = job.pushTo ?? job.branch;
	if (typeof branch !== "string" || !holdMarker(branch)) return undefined; // a job file from before the field: no hold
	return (await namesJobWork(actions, job, f)) ? branch : undefined;
}

/** Whether `f` names a file the job changed (#327); a diff crew cannot read counts as yes. No diff action or no worker step: no. */
async function namesJobWork(actions: Partial<Pick<Actions, "changedFiles">>, job: Job, f: Finding): Promise<boolean> {
	if (!actions.changedFiles || !job.steps.some((s) => s.role === "worker")) return false;
	const base = workBase(job);
	// The pushed or reviewed commit, unless a step ran after the step that made it (#333: a fix step after the push). A push-time base merge has no step.
	const sent = job.pushedSha ?? job.reviewedSha;
	const at = job.steps.findLastIndex((s) => s.headAfter === sent);
	const head = (at < 0 ? undefined : job.steps.slice(at + 1).findLast((s) => s.headAfter)?.headAfter) ?? sent ?? job.steps.findLast((s) => s.headAfter)?.headAfter;
	if (!base || !head) return false;
	const named = places(f.where).map((p) => p.file.replace(/^(?:\.\/)+/, ""));
	const changed = await actions.changedFiles(job.baseRepo ?? job.repo, base, head).catch(() => undefined);
	return changed === undefined || named.some((file) => changed.includes(file));
}

export function issueBody(f: Finding, jobId: string, branch?: string): string {
	return [
		"## Where",
		"",
		...f.where.split(",").map((w) => `- \`${w.trim()}\``),
		"",
		"## Repro / impact",
		"",
		f.impact,
		"",
		"## Suggested fix",
		"",
		f.fix,
		"",
		`Found by crew job \`${jobId}\`. It is outside that job's task, so the job did not fix it.`,
		...(f.dependsOn === undefined ? [] : ["", `It needs the work of crew job \`${jobId}\`${branch ? ` (branch \`${branch}\`)` : ""}, which is not merged yet. GitHub marks it blocked by #${f.dependsOn}, so a crew job for it waits until #${f.dependsOn} is closed.`]),
		...(f.dependsOn !== undefined || f.dependsOnBranch === undefined || !holdMarker(f.dependsOnBranch) ? [] : ["", `It needs the work of crew job \`${jobId}\` (branch \`${f.dependsOnBranch}\`), which is not merged yet. That job has no issue to mark it blocked by, so crew holds this one until a PR from that branch is merged. To start it sooner, delete the line below.`, "", holdMarker(f.dependsOnBranch)!]),
	].join("\n");
}

/**
 * An open issue whose text names every place in `f.where` (#118): the same report, in other words. A host-side `gh issue list
 * --search`, as the duplicate check of New job (#114) uses; never a model. Actions that cannot search find none.
 */
async function samePlaceIssue(actions: Pick<Actions, "searchIssues">, repo: string, f: Finding): Promise<string | undefined> {
	const refs = f.where.split(",").map((w) => w.trim()).filter(Boolean);
	if (!actions.searchIssues || !refs.length) return undefined;
	const found = await actions.searchIssues(repo, { kind: "issue", state: "open", limit: 20, search: `"${refs[0].replace(/["\\]/g, " ")}" in:body` });
	const named = (body: string, ref: string) => new RegExp(`(?<![\\w./-])${ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\d)`).test(body); // src/a.ts:1 is not src/a.ts:12
	return found.find((i) => refs.every((r) => named(i.body, r)))?.url;
}

/**
 * Files `which` (what is left by default), up to MAX_PER_PASS. Searches first for the same title, open or closed, and with
 * `samePlace` (automatic idea filing, #118) for an open issue at the same place for an idea; a crash between filing and saving is
 * then safe too. One failure never stops the rest. Returns a note when some of `which` is still not filed.
 */
export async function fileFindings(actions: FilingActions, job: Job, save: () => void, which = pendingFindings(job), samePlace = false): Promise<string | undefined> {
	const repo = job.baseRepo ?? job.repo;
	const todo = which.filter((x) => !x.issueUrl).slice(0, MAX_PER_PASS);
	const offGitHub = todo.length > 0 && !job.ci && (job.noPr || (await notOnGitHub(actions, job))); // #223: no gh call at all
	for (const f of todo) {
		try {
			if (offGitHub) throw new Error("origin is not a GitHub host");
			const existing = (await actions.findIssue(repo, f.title)) ?? (samePlace && f.kind === "enhancement" ? await samePlaceIssue(actions, repo, f) : undefined);
			delete f.dependsOn;
			delete f.dependsOnBranch;
			if (existing) f.duplicate = true; // an issue that exists is not ours to hold (#327)
			else {
				const blocker = await findingDependency(actions, job, f);
				if (blocker !== undefined) f.dependsOn = blocker;
				const branch = blocker === undefined ? await findingBranch(actions, job, f) : undefined; // #330: no issue to link to
				if (branch !== undefined) f.dependsOnBranch = branch;
			}
			f.issueUrl = existing ?? (await actions.createIssue(repo, f.title, issueBody(f, job.id, job.branch), f.kind));
			delete f.error;
		} catch (e) {
			f.error = ghError(e);
		}
		save();
	}
	const left = which.filter((f) => !f.issueUrl);
	return [filingNote(job, left, offGitHub), await linkBlocked(actions, job, save)].filter(Boolean).join("; ") || undefined;
}

/** run() quotes the whole command, model title included, and this text reaches the CI result and log. */
const ghError = (e: unknown): string => redact((e instanceof Error ? e.message : String(e)).replace(/^gh [\s\S]* -> (\d+): /, "gh exit $1: ")).slice(0, 300);

function filingNote(job: Job, left: Finding[], offGitHub: boolean): string | undefined {
	if (!left.length) return undefined;
	if (offGitHub) return `${NOT_FILED} ${left.length} issue(s): origin is not a GitHub host, so file them by hand (\`crew issues ${job.id}\` lists them)`; // a retry could never work
	const failed = left.find((f) => f.error);
	return `${NOT_FILED} ${left.length} issue(s)${failed ? `, first error: ${failed.error}` : ""}. Retry: crew issues ${job.id} --file`;
}

/**
 * (#327) Marks each filed issue blocked by its finder job's issue, up to MAX_PER_PASS, also those a former pass could not link.
 * A failure leaves the issue filed and goes in the note.
 */
async function linkBlocked(actions: FilingActions, job: Job, save: () => void): Promise<string | undefined> {
	if (!actions.blockIssue) return undefined;
	const failed: string[] = [];
	for (const f of unlinkedFindings(job).slice(0, MAX_PER_PASS)) {
		try {
			await actions.blockIssue(job.baseRepo ?? job.repo, f.issueUrl!, f.dependsOn!);
			f.blockedBy = f.dependsOn;
		} catch (e) {
			failed.push(`#${issueUrlParts(f.issueUrl!)?.number} is not marked blocked by #${f.dependsOn} (${ghError(e)})`);
		}
		save();
	}
	return failed.length ? `${NOT_BLOCKED} ${failed.join("; ")}. Retry: crew issues ${job.id} --file` : undefined;
}

/**
 * Files what the job's steps reported, once each, and puts what is still not filed in the job's note. `auto` (a stop, not a
 * person's `crew issues --file`): a `fileEnhancements` job's ideas stay within MAX_ENHANCEMENTS_PER_JOB (#118).
 */
export async function fileAll(actions: FilingActions, job: Job, save: () => void, auto = false): Promise<void> {
	if (job.findings) job.findings = uniqueFindings(job.findings);
	const pending = pendingFindings(job);
	const which = auto && job.fileEnhancements ? [...pending.filter((f) => f.kind === "bug"), ...ideasWithinCap(job)] : pending;
	job.note = withFilingNote(job.note, await fileFindings(actions, job, save, which, auto && !!job.fileEnhancements));
	save();
}

/** A `fileEnhancements` job's ideas not filed yet, as many as MAX_ENHANCEMENTS_PER_JOB still allows (new issues count, not duplicates). */
function ideasWithinCap(job: Job): Finding[] {
	const filed = (job.findings ?? []).filter((f) => f.kind === "enhancement" && f.issueUrl && !f.duplicate).length;
	return pendingFindings(job).filter((f) => f.kind === "enhancement").slice(0, Math.max(0, MAX_ENHANCEMENTS_PER_JOB - filed));
}

/**
 * `fileEnhancements` (#118), after a step that ended cleanly: its ideas go out at once, labeled `enhancement`, up to MAX_PER_PASS
 * and MAX_ENHANCEMENTS_PER_JOB new issues in all. Bugs wait for the job's stop, as before. Never a CI job without `ci.fileIssues`,
 * never a job that files nothing (`noIssues`). A filed idea keeps its URL on the job, so the stop's filing skips it and a reject
 * keeps it. A failure stays on the finding and in the note. Always saves the job.
 */
export async function fileEnhancementsNow(actions: FilingActions, job: Job, save: () => void, cancelled = false): Promise<void> {
	const on = job.fileEnhancements && !job.noIssues && (!job.ci || job.ci.fileIssues) && !cancelled; // a reject while the step ran: nothing more goes out
	const ideas = on ? ideasWithinCap(job) : [];
	if (ideas.length) job.note = withFilingNote(job.note, await fileFindings(actions, job, save, ideas, true));
	save();
}

/** The stop reason, then what is still not filed or not marked blocked. An older filing note goes: this one replaces it. */
export function withFilingNote(note: string | undefined, filing: string | undefined): string | undefined {
	const reason = note?.split(FILING_NOTE)[0].replace(/; $/, "");
	return [reason, filing].filter(Boolean).join("; ") || undefined;
}

const number = (f: Finding) => {
	const n = f.issueUrl?.match(/\/issues\/(\d+)/)?.[1];
	return n ? `#${n}` : f.issueUrl;
};

/** One line for the job summary: filed numbers (rule 20), duplicates, and what is left. */
export function issuesLine(job: Job): string | undefined {
	const all = job.findings ?? [];
	if (!all.length) return undefined;
	const filed = all.filter((f) => f.issueUrl && !f.duplicate).map(number);
	const dup = all.filter((f) => f.duplicate).map(number);
	const left = pendingFindings(job);
	const failed = left.find((f) => f.error)?.error; // a failed gh issue create stays on the job (#118), also after a later stop note
	const parts = [...(filed.length ? [`filed ${filed.join(", ")}`] : []), ...(dup.length ? [`already exist ${dup.join(", ")}`] : []), ...(left.length ? [`${left.length} not filed${failed ? `, first error: ${failed}` : ""} (crew issues ${job.id} --file)`] : [])];
	return `issues: ${parts.join("; ")}`;
}
