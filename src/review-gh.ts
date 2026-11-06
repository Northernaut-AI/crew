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

function ids(pr: number, commentId: number): void {
	if (![pr, commentId].every(Number.isSafeInteger)) throw new Error(`refusing comment ${commentId} of PR ${pr}`);
}

export const reviewGh = {
	async replyToReview(repo: string, pr: number, commentId: number, body: string): Promise<void> {
		ids(pr, commentId);
		const o = await origin(repo);
		await run("gh", ["api", "--hostname", o.host, "--method", "POST", `${o.path}/pulls/${pr}/comments/${commentId}/replies`, "-f", `body=${body}`], repo);
	},
	async threadReplies(repo: string, pr: number, commentId: number): Promise<string[]> {
		ids(pr, commentId);
		const o = await origin(repo);
		const out = await run("gh", ["api", "--hostname", o.host, "--paginate", `${o.path}/pulls/${pr}/comments`, "--jq", `.[] | select(.in_reply_to_id == ${commentId}) | .body | tojson`], repo);
		return out.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as string);
	},
	async resolveReviewThread(repo: string, thread: string): Promise<void> {
		const o = await origin(repo);
		await run("gh", ["api", "graphql", "--hostname", o.host, "-f", "query=mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { isResolved } } }", "-f", `id=${thread}`], repo);
	},
};
