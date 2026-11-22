/**
 * (#330) A hold for a finding whose finder job had no issue (a New job not triaged, a fix-PR job): GitHub's blocked-by link needs an issue
 * to point at, so crew writes the job's branch into the finding's issue body as a marker, and every reader of the board (Auto-pick, Start
 * job, a list run, the panel) holds the issue until a PR from that branch is merged. A person releases it by deleting the marker line.
 */

/** A branch name crew writes and reads back: letters, digits and `._/-`, no `..`, `--` or leading `-` (so it ends no HTML comment and is no gh option). */
export const safeBranch = (branch: string): boolean => /^[A-Za-z0-9._/-]{1,200}$/.test(branch) && !branch.startsWith("-") && !branch.includes("..") && !branch.includes("--");

const MARKER = /<!-- crew: held until a PR from branch (\S+) is merged -->/;

/** The marker line for `branch`; undefined for a name `safeBranch` refuses. */
export const holdMarker = (branch: string): string | undefined => (safeBranch(branch) ? `<!-- crew: held until a PR from branch ${branch} is merged -->` : undefined);

/** The branch an issue body says it waits for, or undefined (no marker, or a name `safeBranch` refuses: no hold). */
export function heldBranch(body: string): string | undefined {
	const branch = MARKER.exec(body)?.[1];
	return branch !== undefined && safeBranch(branch) ? branch : undefined;
}

/** gh's arguments for the merged PRs from `branch`, the newest 20 (`slug`: owner/name when gh does not run in the repo). */
export const mergedPrArgs = (branch: string, slug?: string): string[] => ["pr", "list", ...(slug ? ["-R", slug] : []), "--head", branch, "--state", "merged", "--json", "number,mergedAt", "--limit", "20"];

/**
 * Whether gh's answer to `mergedPrArgs` names a PR merged after `since` (the held issue's creation, ISO time): an older PR from a branch
 * of the same name (a fix-PR job's reused branch) is not the finder job's work. No `since`: any merged PR. Anything else (no such PR, an
 * answer crew cannot read, a gh error: `undefined`) holds.
 */
export function anyMerged(out: string | undefined, since?: string): boolean {
	if (out === undefined) return false;
	const after = since === undefined ? -Infinity : Date.parse(since);
	try {
		const list: unknown = JSON.parse(out);
		return Array.isArray(list) && list.some((p: { mergedAt?: unknown } | null) => typeof p?.mergedAt === "string" && Date.parse(p.mergedAt) > after);
	} catch {
		return false; // not JSON: crew cannot tell, so the issue stays held
	}
}
