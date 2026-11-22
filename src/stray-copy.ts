/**
 * A step can leave a copy of a repo in the job tree (#388: `.base-check/`, 344 files, in job j202611182218hrgd), and crew's own job
 * commit then adds it to the branch and the PR. Before that commit, and before the commit of a person's hand edits on an approve,
 * crew looks at each new untracked folder: one that holds its own `package.json` next to a `src/` or `tests/` folder, or more than
 * `STRAY_FILES` files, is not committed unless the plan names a file in it. The job waits and the note names the folder.
 */
import { planPaths } from "./tier2-lift.ts";
import type { Actions, Job } from "./types.ts";

/** More new files than this in one untracked folder is no ordinary change. */
export const STRAY_FILES = 200;

const rel = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "");

/**
 * Why `files` (repo-relative, under `dir`) look like a copy of a repo, or undefined. The `package.json` may be at any depth in the
 * folder (`tmp/base/package.json` in a new `tmp/`): git lists only the outermost new folder.
 */
export function strayReason(dir: string, files: string[]): string | undefined {
	const inside = files.map((f) => rel(f).slice(dir.length + 1));
	const count = `${files.length} ${files.length === 1 ? "file" : "files"}`;
	for (const f of inside) {
		if (f !== "package.json" && !f.endsWith("/package.json")) continue;
		const at = f.slice(0, -"package.json".length); // "" or "base/"
		const sub = ["src/", "tests/"].find((s) => inside.some((g) => g.startsWith(at + s)));
		if (sub) return `its own ${at}package.json and ${at}${sub}, ${count}`;
	}
	return files.length > STRAY_FILES ? `${files.length} files` : undefined;
}

/**
 * The stop note for the job's tree before any commit crew makes in it (a step's work, or a person's hand edits on an approve), or
 * undefined: each new untracked folder `strayReason` flags in which the plan names no file, and that no folder the plan names holds.
 * `then`: what the person does after removing it. Actions with no `untrackedFolders` (test fakes) check nothing.
 */
export async function strayCopyNote(actions: Pick<Actions, "untrackedFolders">, job: Pick<Job, "repo" | "steps">, then = "approve"): Promise<string | undefined> {
	if (!actions.untrackedFolders) return undefined;
	const planned = planPaths(job.steps.findLast((s) => s.role === "planner" && s.status === "done")?.output ?? "").map(rel);
	const stray = (await actions.untrackedFolders(job.repo)).flatMap(({ dir, files }) => {
		const d = rel(dir).replace(/\/$/, "");
		if (planned.some((p) => p === d || p.startsWith(`${d}/`) || d.startsWith(`${p.replace(/\/$/, "")}/`))) return [];
		const why = strayReason(d, files);
		return why ? [`${d}/ (${why})`] : [];
	});
	if (!stray.length) return undefined;
	return `a step left what looks like a copy of a repo in the job tree, not named by the plan: ${stray.slice(0, 3).join(", ")}${stray.length > 3 ? ` and ${stray.length - 3} more` : ""}. Crew did not commit it. Delete it, list it in .git/info/exclude if it is yours, or commit it yourself if the job needs it; then ${then}`;
}
