/** The data of a CI job (`crew run --ci`): moved here from src/types.ts for its file limit. */

/** One row of the plan's scenarios table: `| S<n> | Scenario | Steps in the app | Data | Expected |`. */
export interface Scenario {
	n: number;
	name: string;
	steps: string;
	data: string;
	expected: string;
}

/** What a CI job decided from the target repo at the start, and what crew itself measured. */
export interface CiState {
	/** owner/repo#N the task came from. */
	issue?: string;
	/** Test command and Tier 2 globs, read once before any agent step. */
	testCommand?: string;
	tier2Globs: string[];
	/** The settings' `tier2Exclude` that `tier2Globs` left out (#143): only when the repo had no risk-map.yml. Passed as CREW_TIER2_EXCLUDE. */
	tier2Exclude?: string[];
	/** The product's own commands (product-pack.yml + test command), read once; the gate allows them headless. */
	allowedCommands?: string[];
	/** Commit the job branched from, and the reproducer's last commit. */
	baseSha?: string;
	reproSha?: string;
	/** Exit codes of the test command crew ran: before must fail, after must pass. */
	tests: { before?: { exitCode: number }; after?: { exitCode: number } };
	/** Files the reviewed change touched (base..reviewed commit), for the PR body. */
	changed?: string[];
	/** The plan's test scenarios (model text): each needs a `scenario-<n>` test, and a person repeats them in staging. */
	scenarios?: Scenario[];
	proposal?: string;
	/** `--handoff <dir>`: write the fix there instead of pushing (the job has no GitHub token). */
	handoff?: string;
	/** `--confirm-pr`: every check runs, then the job waits for a human before it pushes and opens the PR. */
	confirmPr?: boolean;
	/** `--run-hooks`: crew's commits run the repo's hooks, without crew's tokens in their environment. */
	runHooks?: boolean;
	/** `--file-issues`: pushing files what the steps reported. Off by default: model text that can come from an outside report, sent with the operator's token. */
	fileIssues?: boolean;
}

/** `<dir>/handoff.json`, beside `<dir>/fix.bundle` (base..branch); `crew publish` pushes headSha to branch and opens the draft PR. */
export interface Handoff {
	jobId: string;
	branch: string;
	/** Branch the job started from: the PR base. */
	base: string;
	baseSha: string;
	headSha: string;
	title: string;
	/** The full draft-PR body. */
	body: string;
	/** owner/repo#N */
	closes?: string;
}
