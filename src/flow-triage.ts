/**
 * New job's duplicate check (#114, ADR 0018), with `triageNewJobs` on: before any branch exists, crew lists the repo's issues and
 * PRs itself (gh, host code), a `triager` step with read tools only answers one closed JSON verdict, and crew decides:
 *
 *   a listed issue or PR covers it -> cancelled, the note names it; crew starts no work, closes nothing, links nothing
 *   none                           -> crew creates the issue (cleaned text), assigns it to you, and the job runs as a board job for it
 *   no usable verdict, a failed gh call -> needs_human (`triage: "asks"`); approve: crew creates and assigns the issue, then starts
 *
 * The issues' text is anyone's: the step can write nothing and its answer is a closed schema, so a prompt injection can at worst
 * make crew ask a person.
 */
import { cleanModelText } from "./issues.ts";
import { triagerPrompt } from "./prompts.ts";
import type { Actions, IssueRef, Job, Step } from "./types.ts";

const RECENT_ISSUES = 50;
const RECENT_PRS = 30;
const SEARCHED = 20;
const BLOCK = /^[ \t]*```crew-triage[ \t]*\r?\n([\s\S]*?)^[ \t]*```[ \t]*\r?$/gm;

/** Up to 5 words of the task's first line, for GitHub's search: its terms all must match, so few and long ones. */
const searchWords = (task: string) => [...new Set(task.split(/\r?\n/)[0].toLowerCase().match(/[a-z0-9][a-z0-9_-]{3,}/g) ?? [])].sort((a, b) => b.length - a.length).slice(0, 5).join(" ");

/** The newest issues and PRs, open or closed, and those GitHub finds for the task's words, once each. A failed gh call throws. */
export async function triageCandidates(actions: Pick<Actions, "searchIssues">, repo: string, task: string, slug?: string): Promise<IssueRef[]> {
	if (!actions.searchIssues) throw new Error("these actions cannot list issues");
	const words = searchWords(task);
	const where = slug ? { slug } : {};
	const lists = await Promise.all([
		actions.searchIssues(repo, { kind: "issue", state: "all", limit: RECENT_ISSUES, ...where }),
		actions.searchIssues(repo, { kind: "pr", state: "all", limit: RECENT_PRS, ...where }),
		...(words ? (["issue", "pr"] as const).map((kind) => actions.searchIssues!(repo, { kind, state: "all", limit: SEARCHED, search: words, ...where })) : []),
	]);
	const seen = new Map<number, IssueRef>();
	for (const i of lists.flat()) if (!seen.has(i.number)) seen.set(i.number, i);
	return [...seen.values()];
}

export type TriageVerdict = { duplicate?: IssueRef; reason: string } | { problem: string };

/** The step's answer, checked as `parseFindings` checks issue blocks: exactly one block, exactly the two keys, a number from `found`. */
export function parseTriage(text: string, found: IssueRef[]): TriageVerdict {
	const blocks = [...text.matchAll(BLOCK)];
	if (blocks.length !== 1) return { problem: blocks.length ? "more than one verdict" : "no verdict" };
	let v: unknown;
	try {
		v = JSON.parse(blocks[0][1]);
	} catch {
		return { problem: "the verdict is not valid JSON" };
	}
	if (!v || typeof v !== "object" || Array.isArray(v) || Object.keys(v).sort().join() !== "duplicateOf,reason") return { problem: 'the verdict must be exactly {"duplicateOf", "reason"}' };
	const { duplicateOf, reason } = v as Record<string, unknown>;
	if (typeof reason !== "string" || !reason.trim()) return { problem: "the verdict has no reason" };
	const why = cleanModelText(reason.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim(), 300); // one line, no control characters, as flow-fallback's `cleaned`
	if (duplicateOf === null) return { reason: why };
	const n = typeof duplicateOf === "string" ? /^#(\d+)$/.exec(duplicateOf)?.[1] : undefined;
	const duplicate = n ? found.find((i) => i.number === Number(n)) : undefined;
	if (!duplicate) return { problem: `duplicateOf must be null or "#<number>" of an issue or PR crew listed from this repo (got ${JSON.stringify(duplicateOf)?.slice(0, 40)})` };
	return { duplicate, reason: why };
}

/** Where the job stops after its triager, or undefined: no duplicate, go on and file the issue. */
export function triageStop(job: Job, verdict: TriageVerdict): { status: Job["status"]; note: string } | undefined {
	if ("problem" in verdict) return asks(job, `the triager gave no usable answer (${verdict.problem})`);
	const d = verdict.duplicate;
	if (d) return { status: "cancelled", note: `the triager found this work already in ${d.kind === "pr" ? "PR" : "issue"} #${d.number} (${d.state.toLowerCase()}): ${verdict.reason}. Crew started nothing, and closed or linked nothing. ${d.url}. If it is other work, start the job again with --no-triage` };
	return undefined;
}

/** needs_human, waiting for a person to say: no duplicate, file the issue and start. */
export function asks(job: Job, why: string): { status: "needs_human"; note: string } {
	job.triage = "asks";
	return { status: "needs_human", note: `${why}: crew did not create an issue. Approve to create it, assign it to you and start the job; or reject` };
}

/** The issue for the task: its first line as the title, the whole task as the body, cleaned as an issue crew files. */
export function taskIssue(job: Job): { title: string; body: string } {
	const first = job.task.split(/\r?\n/).find((l) => l.trim()) ?? job.task;
	const title = cleanModelText(first.trim().slice(0, 120), 200);
	return { title, body: [cleanModelText(job.task, 6000), "", `Opened by crew job \`${job.id}\` before it started, after a duplicate check (#114).`].join("\n") };
}

/**
 * Crew files the task's issue and assigns it to you, each once: a retry after a failed call does only what is left. Then the job is
 * a board job for that issue. A failed gh call returns the needs_human stop that names it: never skipped.
 */
export async function fileTaskIssue(actions: Actions, job: Job, save: () => void): Promise<{ status: "needs_human"; note: string } | undefined> {
	try {
		if (job.issue === undefined) {
			// The PR's repo, also on an approve after `gh repo view` failed in the triage: never origin as a fallback (#114).
			if (!actions.prRepo) throw new Error("these actions cannot tell which repo gh opens the PR in");
			job.issueRepo ??= await actions.prRepo(job.repo);
			save();
			const { title, body } = taskIssue(job);
			const url = await actions.createIssue(job.repo, title, body, undefined, job.issueRepo);
			const n = Number(/\/issues\/(\d+)\s*$/.exec(url.trim())?.[1]);
			if (!n) throw new Error(`gh gave no issue URL (${url.trim().slice(0, 80)})`);
			job.issue = n;
			job.issueOpened = true;
			save();
		}
		if (!actions.assignIssue) throw new Error("these actions cannot assign an issue");
		if (await actions.assignIssue(job.repo, job.issue, job.issueRepo)) job.assignedByCrew = true;
		delete job.triage;
		save();
		return undefined;
	} catch (e) {
		const error = (e instanceof Error ? e.message : String(e)).split(/\r?\n/)[0].slice(0, 300);
		return asks(job, job.issue === undefined ? `crew could not create the issue (${error})` : `issue #${job.issue} is open, but crew could not assign it to you (${error})`);
	}
}

/** What the triage needs from the dispatcher (src/flow.ts): its step (job and spending caps, fallback model) and its stop. */
export interface TriageRun {
	actions: Actions;
	job: Job;
	save(): void;
	step(prompt: string): Promise<Step>;
	stop(status: Job["status"], note: string): Job;
	cancelled(): boolean;
}

/** The whole check: the stopped job, or undefined once the issue is filed and assigned. Any failure asks a person: no branch exists yet. */
export async function runTriage(r: TriageRun): Promise<Job | undefined> {
	try {
		if (!r.actions.prRepo) throw new Error("these actions cannot tell which repo gh opens the PR in");
		r.job.issueRepo ??= await r.actions.prRepo(r.job.repo); // the repo the PR goes to: the issue, its duplicates and `Closes` are there (#114)
		r.save();
		const found = await triageCandidates(r.actions, r.job.repo, r.job.task, r.job.issueRepo);
		const step = await r.step(triagerPrompt(r.job, found));
		if (r.cancelled()) return r.job; // rejected while the triager ran: no issue, no branch; the reject sets the status
		const held = triageStop(r.job, parseTriage(step.output ?? "", found)) ?? (await fileTaskIssue(r.actions, r.job, r.save));
		return held ? r.stop(held.status, held.note) : r.cancelled() ? r.job : undefined;
	} catch (e) {
		return r.cancelled() ? r.job : r.stop("needs_human", asks(r.job, `the duplicate check failed (${e instanceof Error ? e.message : e})`).note);
	}
}
