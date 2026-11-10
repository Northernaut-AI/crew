/**
 * A list run's claims on GitHub (#275): every picked issue is assigned to the user when the run starts, so nobody else takes it
 * during the hours the run works on the ones before it. An issue another person holds is skipped, never shared. The run
 * removes only the assignments crew made, and only for issues it did not finish.
 */
import type { BoardIssue, GhBoard } from "./board.ts";
import type { ListDeps } from "./list-run.ts";
import { readListPr } from "./list-pr.ts";
import type { ListEntry, ListRun } from "./list-state.ts";
import { originRepo } from "./pr.ts";

/** The note for an issue another person is assigned to, or undefined. */
export async function takenNote(github: GhBoard, repo: string, issue: BoardIssue): Promise<string | undefined> {
	if (!issue.assignees?.length) return undefined;
	const me = await github.login(repo);
	const rest = issue.assignees.filter((a) => a !== me);
	return rest.length ? `#${issue.number} is taken by ${rest.map((a) => `@${a}`).join(", ")}: skipped` : undefined;
}

/**
 * Assigns the user to each issue the run will work on. An issue taken, or one that cannot be assigned, is skipped with the reason.
 * `save` runs after each assign, so a crash leaves the record that release needs. A GitHub read that fails ends the run
 * (cancelled, with the reason), gives back what it claimed and throws: no running run is left with no driver.
 */
export async function claimAll(d: Pick<ListDeps, "github" | "exec" | "cwd">, run: ListRun, issues: BoardIssue[], save: () => void): Promise<void> {
	try {
		for (const [i, entry] of run.issues.entries()) {
			const taken = await takenNote(d.github, run.repo, issues[i]);
			if (taken) {
				Object.assign(entry, { outcome: "skipped", note: taken });
				continue;
			}
			try {
				if (await d.github.assign(run.repo, entry.number)) entry.assignedByCrew = true;
			} catch (e) {
				Object.assign(entry, { outcome: "skipped", note: `#${entry.number} could not be assigned to you: ${e instanceof Error ? e.message : e}: skipped` });
			}
			save();
		}
	} catch (e) {
		Object.assign(run, { status: "cancelled", note: `the run could not claim its issues: ${e instanceof Error ? e.message : e}` });
		await releaseClaims(d, run);
		save();
		throw e;
	}
}

/** An entry whose issue the run gave up: skipped or rejected, or any unfinished one in a cancelled run. */
const given = (run: ListRun, e: ListEntry) => e.assignedByCrew && (e.outcome === "skipped" || e.outcome === "rejected" || (run.status === "cancelled" && e.outcome !== "merged"));

/** Whether the entry's PR merged, read from GitHub: a cancel can land after crew merged and before the entry shows it. */
async function prMerged(d: Pick<ListDeps, "exec" | "cwd">, run: ListRun, e: ListEntry): Promise<boolean> {
	return e.pr !== undefined && (await readListPr(await originRepo(run.repo, d.exec), e.pr, d.exec, d.cwd)).state === "MERGED";
}

/** Removes the user from the issues the run gave up and crew assigned; never from one whose PR merged. A failure keeps the flag, and the note says the issue is still assigned. */
export async function releaseClaims(d: Pick<ListDeps, "github" | "exec" | "cwd">, run: ListRun): Promise<void> {
	for (const e of run.issues.filter((x) => given(run, x))) {
		try {
			if (run.status === "cancelled" && !e.outcome && (await prMerged(d, run, e))) {
				Object.assign(e, { outcome: "merged", note: `PR #${e.pr} merged` });
				continue;
			}
			await d.github.unassign(run.repo, e.number);
			delete e.assignedByCrew;
		} catch (err) {
			const still = `#${e.number} is still assigned to you (${err instanceof Error ? err.message : err})`;
			if (!e.note?.includes("is still assigned to you")) e.note = e.note ? `${e.note}; ${still}` : still;
		}
	}
}
