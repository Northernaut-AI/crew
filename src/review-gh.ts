/**
 * GitActions' gh calls on PR review threads (#132). Each names origin's repo, never one gh would pick from other remotes, and runs
 * from the job's folder as the other PR calls do. `-f` sends text as it is: a body starting with `@` is no file to read.
 */
import { parseRemote } from "./pr.ts";
import { run } from "./run.ts";

async function origin(repo: string) {
	const o = parseRemote(await run("git", ["remote", "get-url", "origin"], repo));
	if (!o) throw new Error("origin is not a GitHub repository");
	return { host: o.host, path: `repos/${o.owner}/${o.name}` };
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
	async resolveReviewThread(repo: string, thread: string): Promise<void> {
		const o = await origin(repo);
		await gh(["api", "graphql", "--hostname", o.host, "-f", "query=mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { isResolved } } }", "-f", `id=${thread}`], repo);
	},
};
