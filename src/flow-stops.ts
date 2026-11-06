import { readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { plannedTier2, tier2Globs, tier2Hits } from "./ci-checks.ts";
import { extensionArgs } from "./engine.ts";
import { replyPreview } from "./fix-review.ts";
import { skipsPlan } from "./flow-steps.ts";
import { listPlanStop, listPushStop } from "./list-stops.ts";
import { type Actions, type Job, PrBaseMismatch, type Step } from "./types.ts";

/**
 * Where a local job stops after its plan (#99, #100). A plan that touches Tier 2 is never passed by a skip: the gate refuses
 * Tier 2 changes in a crew step, so the worker would spend every round on work that cannot land. With `tier2: proposal` the
 * job ends with the plan as its proposal. Undefined: go on to the worker.
 */
export function localPlanStop(job: Job, plan: string): { status: Job["status"]; note?: string } | undefined {
	const tier2 = plannedTier2(plan, tier2Globs(job.baseRepo ?? job.repo));
	const list = tier2.slice(0, 5).join(", ");
	if (tier2.length && job.tier2 === "proposal") return { status: "proposal", note: `plan touches Tier 2 (${list}): no code written (tier2: proposal). The plan is the proposal; a person makes this change` };
	const note = [tier2.length ? `plan touches Tier 2 (${list}): a crew step cannot change Tier 2 files. Approve only if a person makes those changes, or reject` : undefined, job.reviewNote, listPlanStop(job, plan)].filter(Boolean).join("; ") || undefined;
	if (!skipsPlan(job) || note) return { status: "awaiting_plan_approval", ...(note ? { note } : {}) };
	if (extensionArgs().length) return { status: "awaiting_plan_approval", note: "plan approval is skipped, but this run has no permission gate: a person decides" }; // also on approve or resume (#77)
	return undefined;
}

/** Files that run code on install or test, or point the package manager somewhere else, at any depth. */
const GUARDED_ANYWHERE = ["package.json", ".npmrc", ".yarnrc", ".yarnrc.yml", "bunfig.toml", ".pnpmfile.cjs", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb", "product-pack.yml"];

/** Always a person's call before an unattended push, whatever risk-map.yml says: CI config, crew's own rules, git and package manager config. */
export const PUSH_GUARD_GLOBS = [
	".github/**", ".gitlab-ci.yml", ".gitlab/**", ".circleci/**", "azure-pipelines.yml", "bitbucket-pipelines.yml", ".buildkite/**", ".travis.yml", ".drone.yml", "Jenkinsfile",
	"risk-map.yml", ".crew.json", ".pi/**", ".gitmodules", ".githooks/**", ".husky/**", ".yarn/**", "pnpm-workspace.yaml",
	...GUARDED_ANYWHERE.flatMap((name) => [name, `**/${name}`]),
];

/**
 * Why an approving review must still wait for a person when the push approval is skipped (#77), or undefined.
 * Crew skips only the approvals it can stand behind: no gate, a verdict crew rewrote, a cap passed, or a protected file changed each stop it.
 */
export function pushNeedsPerson(job: Job, opts: { rewritten: boolean; changed: string[] | undefined; globs: string[]; gateOff: boolean }): string | undefined {
	if (opts.gateOff) return "push approval is skipped, but this run has no permission gate: a person decides";
	if (job.pushUrlWas) return `origin's push URL changed since crew last pushed from this folder (was ${job.pushUrlWas}, now ${job.pushUrl}): a person decides`;
	if (opts.rewritten) return "the reviewer asked for changes but listed no [must] item; crew counted it as APPROVE, so a person decides";
	if (job.costTotal > job.costCap) return `cost $${job.costTotal.toFixed(2)} > cap $${job.costCap}: a person decides on the push`;
	if (!opts.changed) return "crew could not tell which files changed: a person decides";
	const hits = tier2Hits(opts.changed, [...PUSH_GUARD_GLOBS, ...opts.globs]);
	if (hits.length) return `the change touches protected files (${hits.slice(0, 5).join(", ")}${hits.length > 5 ? ", ..." : ""}): a person decides`;
	return undefined;
}

/** `pushNeedsPerson` for the reviewed commit: the changes since the worker started (since the merged base, #131), against the main checkout's risk-map.yml (the worker does not edit that one). */
export async function unattendedPushStop(actions: Actions, job: Job, headSha: string, rewritten: boolean): Promise<string | undefined> {
	const base = job.syncedSha ?? job.steps.find((s) => s.role === "worker" && s.headBefore)?.headBefore;
	const changed = base ? await Promise.resolve().then(() => actions.changedFiles(job.repo, base, headSha)).catch(() => undefined) : undefined;
	return pushNeedsPerson(job, { rewritten, changed, globs: tier2Globs(job.baseRepo ?? job.repo), gateOff: extensionArgs().length > 0 }) ?? (await listPushStop(actions, job, base, headSha)); // and a list run's table (#96)
}

/** A worker round the gate stopped from changing Tier 2 files: stop now, not after more review rounds on work that cannot land (#99). */
export function tier2BlockNote(step: Step): string | undefined {
	const paths = step.tier2Blocked ?? [];
	if (!paths.length) return undefined;
	return `the permission gate refused the worker's change to, or command on, Tier 2 file${paths.length === 1 ? "" : "s"} (${paths.slice(0, 5).join(", ")}): a crew step cannot change Tier 2 files. Make those changes yourself, then approve; or reject`;
}

/**
 * Why a worker round left nothing to commit (#68). When the permission gate blocked the worker's commands (with no answer
 * from Jev it blocks every unchecked command), that is the likely cause, so the note says so and names the first ones.
 */
export function noCommitsNote(job: Job, step: Step): string {
	const base = `worker made no new commits in round ${job.round}`;
	const blocked = step.blocked ?? [];
	if (!blocked.length) return base;
	const shown = blocked.slice(0, 3).map((c) => `\`${c}\``).join(", ");
	return `${base}: the permission gate blocked ${blocked.length} of its command${blocked.length === 1 ? "" : "s"} (${shown}${blocked.length > 3 ? ", ..." : ""}). With no answer from Jev the gate blocks every command it cannot check: see the step's log, then approve to let the worker try again`;
}

/** `<CREW_HOME>/push-urls.json`: per folder, the push URL crew last pushed to. In crew's state, which the gate keeps steps out of. */
const pinsFile = (jobsDir: string) => join(dirname(jobsDir), "push-urls.json");
const readPins = (jobsDir: string): Record<string, string> => {
	try {
		return JSON.parse(readFileSync(pinsFile(jobsDir), "utf8"));
	} catch {
		return {};
	}
};

/**
 * The URL crew last pushed to from `repo`, when it is not `url`: an earlier job's step could have rewritten the checkout's
 * config, and this job reads the URL from there (#80). Undefined when they match or nothing was pushed from here yet.
 */
export function pushUrlChange(jobsDir: string, repo: string, url: string | undefined): string | undefined {
	const was = readPins(jobsDir)[pinKey(repo)];
	return url && was && was !== url ? was : undefined;
}

/** One key per folder: its real path, and on Windows in lower case. */
function pinKey(repo: string): string {
	let p = resolve(repo);
	try {
		p = realpathSync.native(p);
	} catch {
		// a folder that is gone keeps its plain path
	}
	return process.platform === "win32" ? p.toLowerCase() : p;
}

/** Best effort: a pin that fails must not fail a push that already happened. A tmp file of its own, for passes that push at once. */
export function pinPushUrl(jobsDir: string, repo: string, url: string): void {
	try {
		const pins = { ...readPins(jobsDir), [pinKey(repo)]: url };
		const tmp = `${pinsFile(jobsDir)}.${process.pid}.${Date.now()}.tmp`;
		writeFileSync(tmp, `${JSON.stringify(pins, null, 2)}\n`, { mode: 0o600 });
		renameSync(tmp, pinsFile(jobsDir));
	} catch {
		// the next job from this folder finds no pin, as on its first push
	}
}

/** The push approval note says when origin's push URL changed since crew last pushed from this folder: a person's push pins it (#80). */
export function withPushUrlNote(job: Job, note?: string): string | undefined {
	const url = job.pushUrlWas ? `origin's push URL changed since crew last pushed from this folder (was ${job.pushUrlWas}, now ${job.pushUrl}): check it before you approve` : undefined;
	return [note, url, replyPreview(job)].filter(Boolean).join("; ") || undefined;
}

/** A done job's note: a review fix names the threads GitHub refused its reply on (#132). */
export function doneNote(job: Job): string | undefined {
	const skipped = job.reviewComments?.filter((c) => c.skipped) ?? [];
	return skipped.length ? `pushed; crew could not reply on review thread${skipped.length === 1 ? "" : "s"} ${skipped.map((c) => `${c.id} (${c.skipped})`).join(", ")}` : undefined;
}

/** A fix job's PR while it is open: by its number when the job saved one, since a fork's PR can have the same branch name. */
export async function openFixPr(actions: Actions, job: Job): Promise<string | undefined> {
	if (job.fixPr !== undefined && actions.openPr) return actions.openPr(job.repo, job.fixPr, job.pushTo!);
	// A fix job pushes into its PR whatever that PR's base is: the base check is for a job's own PR (#40).
	return actions.findPr(job.repo, job.pushTo!).catch((e) => {
		if (e instanceof PrBaseMismatch) return e.url;
		throw e;
	});
}
