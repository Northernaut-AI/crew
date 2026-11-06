/**
 * `<CREW_HOME>/proposals.json` (#137): the board issues whose newest job ended as a proposal, accepted, rejected or not decided.
 * A board pass leaves them to people, so it never plans the same Tier 2 change in a loop. Kept outside the job files, so deleting
 * the job keeps the record. Starting the issue by hand (Start job, `crew board --issue <n>`, a list run) clears it.
 * Written as push-urls.json is: a tmp file of its own, then a rename, mode 0600. The permission gate does not protect it yet, as
 * `lists/` and `git-pins/`: a step could remove entries (a board pass plans those issues again), add entries (Auto-pick leaves those
 * issues), or break the file (a board pass stops with its name). That costs plans or picks, not safety: a start by hand still works.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const file = (home: string) => join(home, "proposals.json");
const key = (repo: string, n: number) => `${resolve(repo)}#${n}`;

/** Each `<folder>#<issue>` with when its job ended as a proposal. No file: none. A file crew cannot read throws, naming it. */
function read(home: string): Record<string, string> {
	let text: string;
	try {
		text = readFileSync(file(home), "utf8");
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
		throw e;
	}
	try {
		const left = JSON.parse(text) as unknown;
		if (left && typeof left === "object" && !Array.isArray(left)) return left as Record<string, string>;
	} catch {
		// said below
	}
	throw new Error(`${file(home)} is not a JSON object: fix it, or delete it (then a board pass may plan those issues again)`);
}

// shortcut: read, change, rename with no lock: two processes that write at the same moment can lose one entry (a loop costs a plan, not safety); add a lock if it shows up.
function write(home: string, left: Record<string, string>): void {
	const tmp = `${file(home)}.${process.pid}.${Date.now()}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(left, null, 2)}\n`, { mode: 0o600 });
	renameSync(tmp, file(home));
}

/** The job for issue `n` of folder `repo` ended as a proposal: a board pass leaves the issue. */
export function leaveToPeople(home: string, repo: string, n: number): void {
	write(home, { ...read(home), [key(repo, n)]: new Date().toISOString() });
}

/** The issues of folder `repo` a board pass leaves. */
export function leftToPeople(home: string, repo: string): Set<number> {
	const prefix = `${resolve(repo)}#`;
	return new Set(Object.keys(read(home)).filter((k) => k.startsWith(prefix) && /^\d+$/.test(k.slice(prefix.length))).map((k) => Number(k.slice(prefix.length))));
}

/**
 * A person starts the issue by hand: the record goes, and the new job decides from now on. A file crew cannot read or write never
 * blocks that start: the warning comes back for the start to show.
 */
export function takeBack(home: string, repo: string, n: number): string | undefined {
	try {
		const left = read(home);
		if (!(key(repo, n) in left)) return undefined;
		delete left[key(repo, n)];
		write(home, left);
		return undefined;
	} catch (e) {
		return `#${n}: started, but its proposal record was not cleared (${e instanceof Error ? e.message : e})`;
	}
}
