/**
 * A list run's claims on GitHub (#275): every picked issue is assigned to the user when the run starts, so nobody else takes it
 * during the hours the run works on the ones before it. An issue another person holds is skipped, never shared. The run
 * removes only the assignments crew made, and only for issues it did not finish.
 */
import type { BoardIssue, GhBoard } from "./board.ts";
import type { ListEntry, ListRun } from "./list-state.ts";

/** The note for an issue another person is assigned to, or undefined. */
export async function takenNote(github: GhBoard, repo: string, issue: BoardIssue): Promise<string | undefined> {
	if (!issue.assignees?.length) return undefined;
	const me = await github.login(repo);
	const rest = issue.assignees.filter((a) => a !== me);
	return rest.length ? `#${issue.number} is taken by ${rest.map((a) => `@${a}`).join(", ")}: skipped` : undefined;
}

/** Assigns the user to each issue the run will work on. An issue taken, or one that cannot be assigned, is skipped with the reason. */
export async function claimAll(github: GhBoard, run: ListRun, issues: BoardIssue[]): Promise<void> {
	for (const [i, entry] of run.issues.entries()) {
		const taken = await takenNote(github, run.repo, issues[i]);
		if (taken) {
			Object.assign(entry, { outcome: "skipped", note: taken });
			continue;
		}
		try {
			if (await github.assign(run.repo, entry.number)) entry.assignedByCrew = true;
		} catch (e) {
			Object.assign(entry, { outcome: "skipped", note: `#${entry.number} could not be assigned to you: ${e instanceof Error ? e.message : e}: skipped` });
		}
	}
}

/** An entry whose issue the run gave up: skipped or rejected, or any unfinished one in a cancelled run. */
const given = (run: ListRun, e: ListEntry) => e.assignedByCrew && (e.outcome === "skipped" || e.outcome === "rejected" || (run.status === "cancelled" && e.outcome !== "merged"));

/** Removes the user from the issues the run gave up and crew assigned. A failure keeps the flag, and the note says the issue is still assigned. */
export async function releaseClaims(github: GhBoard, run: ListRun): Promise<void> {
	for (const e of run.issues.filter((x) => given(run, x))) {
		try {
			await github.unassign(run.repo, e.number);
			delete e.assignedByCrew;
		} catch (err) {
			const still = `#${e.number} is still assigned to you (${err instanceof Error ? err.message : err})`;
			if (!e.note?.includes("is still assigned to you")) e.note = e.note ? `${e.note}; ${still}` : still;
		}
	}
}
