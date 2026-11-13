/**
 * One list of the places where crew waits for a person (ADR 0036). Each row is on (crew asks you) or off (crew goes on). `askFor` in
 * `<CREW_HOME>/settings.json` holds the rows you turned off (`false`); a row that is absent asks, as crew did before. `headless: true`
 * turns every row off. Only there and from the panel, never from `.crew.json`. The plan, push, merge and Tier 2 switches keep their own
 * keys (`skipPlanApproval`, `skipPushApproval`, `autoMerge`, `skipTier2`); the panel shows them in the same list.
 */

export interface StopRow {
	id: string;
	group: "Files" | "Push" | "Merge" | "Job";
	title: string;
	/** What crew does when the row is off. */
	off: string;
}

export const STOPS = [
	{ id: "tier2Gate", group: "Files", title: "Tier 2 files the gate always keeps (risk-map.yml entries, .pi, secret files, your exceptions)", off: "Crew counts no file as Tier 2, and the permission gate lets steps change these files (CREW_TIER2_OFF)." },
	{ id: "crewFiles", group: "Files", title: "Files that change how crew or your tools run (.crew.json, AGENTS.md, git hooks, tool config)", off: "Crew pushes and merges a change to these files." },
	{ id: "deletes", group: "Files", title: "A tracked file deleted that the plan does not name", off: "Crew pushes and merges the delete." },
	{ id: "secrets", group: "Files", title: "A file that looks like a secret (.env, a key, a certificate, a git-ignored file)", off: "Crew pushes and merges it." },
	{ id: "noGate", group: "Push", title: "A run with no permission gate", off: "The skips and the merge also work with no gate." },
	{ id: "pushUrl", group: "Push", title: "origin's push URL changed since crew last pushed from the folder", off: "Crew pushes to the new URL." },
	{ id: "verdictRewritten", group: "Push", title: "A review that asked for changes with no [must] item (crew counts it as APPROVE)", off: "Crew pushes and merges it." },
	{ id: "overCap", group: "Push", title: "A job over its cost cap at the push or the merge", off: "Crew pushes and merges it. The cap still stops new steps." },
	{ id: "reviewerNeedsHuman", group: "Push", title: "The reviewer says NEEDS HUMAN", off: "Crew pushes as for APPROVE." },
	{ id: "mergeAfterPerson", group: "Merge", title: "A PR of a job where you approved a step or the push", off: "Merge my PRs merges it too." },
	{ id: "mergeOthers", group: "Merge", title: "A PR for an issue other people wrote, or of a fix job", off: "Merge my PRs merges it too." },
	{ id: "mergeCi", group: "Merge", title: "A PR that changes CI", off: "Merge my PRs merges it when its checks are green." },
	{ id: "mergeNoCi", group: "Merge", title: "A PR in a repo with no CI and no passing crew test run", off: "Merge my PRs merges it with no checks." },
	{ id: "revertHold", group: "Merge", title: "A revert crew opened waits for you", off: "Crew keeps merging other PRs in the folder." },
	{ id: "retries", group: "Job", title: "Crew answers each kind of stop itself only once", off: "Crew answers again each time, until the cost cap." },
	{ id: "refusedCommands", group: "Job", title: "Commands the permission gate refused", off: "Crew allows them once and runs the step again, as your approve does." },
	{ id: "reviewRounds", group: "Job", title: "No verdict, or changes still asked after the last review round", off: "Crew runs one more round, as your approve does." },
	{ id: "tests", group: "Job", title: "Tests still fail after the fix rounds", off: "Crew runs one more worker round, as your approve does." },
	{ id: "branch", group: "Job", title: "A step left or moved the branch, or left files uncommitted", off: "Crew goes on as your approve does." },
	{ id: "nestedRepo", group: "Job", title: "A step made a git repository inside the checkout (its config could run commands on this machine)", off: "Crew goes on as your approve does: it commits the folder as it is." },
	{ id: "baseConflict", group: "Job", title: "The base branch conflicts or kept moving", off: "Crew starts the resolve round, as your approve does." },
	{ id: "triage", group: "Job", title: "The duplicate check could not decide", off: "Crew files the issue and starts the job." },
	{ id: "planCheck", group: "Job", title: "A plan crew cannot read as the planner template while plan approval is skipped", off: "Crew goes on with the plan." },
	{ id: "listRun", group: "Job", title: "A list run pause (the PR base changed, no check passed, too many fix jobs)", off: "The list run goes on to its next issue." },
	{ id: "other", group: "Job", title: "Any other stop", off: "Crew goes on as your approve does." },
] as const satisfies readonly StopRow[];

export type StopId = (typeof STOPS)[number]["id"];
export type AskFor = Partial<Record<StopId, boolean>>;
export const STOP_IDS: readonly StopId[] = STOPS.map((s) => s.id);

/** Whether crew asks a person at `id`: never in headless mode, else unless the row is `false`. */
export const asks = (settings: { headless?: boolean; askFor?: AskFor }, id: StopId): boolean => !settings.headless && settings.askFor?.[id] !== false;

/** The file's `askFor`, as it stands: a row crew does not know, or a value that is no boolean, is an error. */
export function checkAskFor(v: unknown): void {
	if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("askFor must be an object of row: true or false");
	for (const [id, on] of Object.entries(v)) {
		if (!(STOP_IDS as readonly string[]).includes(id)) throw new Error(`askFor: no row named ${id}`);
		if (typeof on !== "boolean") throw new Error(`askFor: ${id} must be true or false`);
	}
}

/** A panel save onto the rows: each row sent replaces its value; `true` is the default, so it is dropped. Undefined: no row left off. */
export function mergeAskFor(current: AskFor | undefined, update: AskFor): AskFor | undefined {
	checkAskFor(update);
	const next: AskFor = { ...current, ...update };
	for (const id of STOP_IDS) if (next[id] === true) delete next[id];
	return Object.keys(next).length ? next : undefined;
}
