/**
 * GitActions' gh calls on PR review threads (#132) and the comment of an accepted proposal (#137). Each names origin's repo, never
 * one gh would pick from other remotes, and runs from the job's folder as the other PR calls do. `-f` sends text as it is: a body
 * starting with `@` is no file to read.
 */
import { parseRemote } from "./pr.ts";
import { run, withBodyFile } from "./run.ts";

async function origin(repo: string) {
	const o = parseRemote(await run("git", ["remote", "get-url", "origin"], repo));
	if (!o) throw new Error("origin is not a GitHub repository");
	return { host: o.host, path: `repos/${o.owner}/${o.name}`, slug: `${o.host}/${o.owner}/${o.name}` };
}

/** `run`, with an error that leaves out the command line: it holds the reply's text, which must not decide what the error means. */
async function gh(args: string[], repo: string): Promise<string> {
	try {
		return await run("gh", args, repo);
	} catch (e) {
		const m = e instanceof Error ? e.message : String(e);
		const cmd = `gh ${args.join(" ")}`;
		throw new Error(m.startsWith(cmd) ? `gh ${args[0]}${m.slice(cmd.length)}` : m);
	}
}

function ids(pr: number, commentId: number): void {
	if (![pr, commentId].every(Number.isSafeInteger)) throw new Error(`refusing comment ${commentId} of PR ${pr}`);
}

export const reviewGh = {
	async replyToReview(repo: string, pr: number, commentId: number, body: string): Promise<void> {
		ids(pr, commentId);
		const o = await origin(repo);
		await gh(["api", "--hostname", o.host, "--method", "POST", `${o.path}/pulls/${pr}/comments/${commentId}/replies`, "-f", `body=${body}`], repo);
	},
	async threadReplies(repo: string, pr: number, commentId: number): Promise<string[]> {
		ids(pr, commentId);
		const o = await origin(repo);
		const out = await gh(["api", "--hostname", o.host, "--paginate", `${o.path}/pulls/${pr}/comments`, "--jq", `.[] | select(.in_reply_to_id == ${commentId}) | .body | tojson`], repo);
		return out.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as string);
	},
	/** Whether `branch` on origin still contains `sha`: GitHub compares them, so the commit need not be fetched. */
	async branchHas(repo: string, branch: string, sha: string): Promise<boolean> {
		if (!/^[0-9a-f]{40}$/.test(sha) || !/^[\w./-]+$/.test(branch) || branch.startsWith("-")) throw new Error(`refusing to compare ${sha} with ${branch}`);
		const o = await origin(repo);
		const status = (await gh(["api", "--hostname", o.host, `${o.path}/compare/${sha}...${branch}`, "--jq", ".status"], repo)).trim();
		return status === "ahead" || status === "identical";
	},
	/** Your comment that already ends with `mark` (a crash after the post, before the save) is taken, not posted twice. */
	async commentIssueOnce(repo: string, n: number, body: string, mark: string): Promise<string> {
		if (!Number.isSafeInteger(n) || n < 1) throw new Error(`refusing issue ${n}`);
		const o = await origin(repo);
		const me = (await gh(["api", "--hostname", o.host, "user", "--jq", ".login"], repo)).trim();
		const mine = `.[] | select(.user.login == ${JSON.stringify(me)} and (.body | rtrimstr("\\n") | endswith(${JSON.stringify(mark)}))) | .html_url`;
		const posted = (await gh(["api", "--hostname", o.host, "--paginate", `${o.path}/issues/${n}/comments`, "--jq", mine], repo)).split("\n").find((l) => l.trim());
		if (posted) return posted.trim();
		// --body-file: a long body would pass the command line limit (32 KB on Windows). gh prints the new comment's URL.
		return (await withBodyFile(body, (file) => gh(["issue", "comment", String(n), "-R", o.slug, "--body-file", file], repo))).trim();
	},
	async resolveReviewThread(repo: string, thread: string): Promise<void> {
		const o = await origin(repo);
		await gh(["api", "graphql", "--hostname", o.host, "-f", "query=mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { isResolved } } }", "-f", `id=${thread}`], repo);
	},
};
