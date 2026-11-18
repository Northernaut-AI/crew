import { run } from "./run.ts";

/** (#327) An issue's place from its URL: `repo` is `host/owner/name`, as `issueRepoOf` (src/board.ts) saves it on a job. */
export function issueUrlParts(url: string): { host: string; owner: string; name: string; repo: string; number: number } | undefined {
	const m = /^https:\/\/(\w[\w.-]*)\/(\w[\w.-]*)\/(\w[\w.-]*)\/issues\/(\d+)$/.exec(url.trim());
	return m ? { host: m[1], owner: m[2], name: m[3], repo: `${m[1]}/${m[2]}/${m[3]}`, number: Number(m[4]) } : undefined;
}

/**
 * GitHub's own dependency link (#327): issue `issueUrl` is blocked by issue `blocker` of the same repo, so the board, Start job and a
 * list run hold it until `blocker` is closed. The API wants the blocker's numeric id, not its number. Text goes to gh as arguments, no shell.
 */
export async function blockIssue(repo: string, issueUrl: string, blocker: number): Promise<void> {
	const o = issueUrlParts(issueUrl);
	if (!o) throw new Error(`not an issue URL: ${issueUrl.slice(0, 120)}`);
	if (!Number.isSafeInteger(blocker) || blocker < 1) throw new Error(`refusing blocker ${blocker}`);
	const host = o.host === "github.com" ? [] : ["--hostname", o.host];
	const path = `repos/${o.owner}/${o.name}/issues`;
	const id = (await run("gh", ["api", ...host, `${path}/${blocker}`, "--jq", ".id"], repo)).trim();
	if (!/^\d+$/.test(id)) throw new Error(`gh gave no id for issue #${blocker}`);
	await run("gh", ["api", ...host, "--method", "POST", `${path}/${o.number}/dependencies/blocked_by`, "-F", `issue_id=${id}`], repo);
}
