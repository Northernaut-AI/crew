/** The CI reproducer's checks, moved here from src/flow.ts for its file limit. */
import { commitStep, fewFiles } from "./flow-steps.ts";
import { strayCopyNote } from "./stray-copy.ts";
import type { Actions, CiState, Job, Step, TestRunner } from "./types.ts";

/** CI, after the reproducer's step: crew commits its test, which must be a new commit and leave nothing loose, then runs the tests, which must fail. Why the job stops, or undefined. */
export async function afterReproducer(actions: Actions, job: Job, ci: CiState, step: Step, runTests: TestRunner, save: () => void): Promise<string | undefined> {
	let head = await actions.head(job.repo);
	if (head.branch !== job.branch) return `reproducer left branch ${job.branch} (now on ${head.branch || "a detached HEAD"})`;
	// #388: an approve would not commit the reproducer's test (a CI job commits no hand edits), so the job fails with its place kept: Resume runs a new reproducer step, which finds this step's test still in the tree.
	const stray = await strayCopyNote(actions, job, "resume the job");
	if (stray) throw new Error(stray);
	if (await commitStep(actions, job, "test: reproduce the reported bug (crew)")) head = await actions.head(job.repo);
	const committed = !!step.headBefore && head.sha !== step.headBefore && (await actions.isAncestor(job.repo, step.headBefore, head.sha));
	if (!committed) return "could not reproduce: the reproducer made no changes";
	ci.reproSha = head.sha;
	const loose = await actions.uncommitted(job.repo);
	if (loose.length) return `reproducer left uncommitted changes: ${fewFiles(loose)}`;
	ci.tests.before = { exitCode: (await runTests(job.repo, ci.testCommand!)).exitCode };
	save();
	if (ci.tests.before.exitCode === 0) return `could not reproduce: \`${ci.testCommand}\` passes with the reproduction test`;
	return undefined;
}
