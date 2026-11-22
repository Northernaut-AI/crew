import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GitActions, gitIn, run, SAFE_BRANCH, withBodyFile } from "./actions.ts";
import { pinConfig } from "./git-guard.ts";
import type { Handoff } from "./types.ts";

// Moved from src/ci.ts (#394): the hand-off bundle that `crew run --ci --handoff` writes and `crew publish` pushes.

export const ISSUE_REF = /^([\w.-]+)\/([\w.-]+)#(\d+)$/;
const SHA = /^[0-9a-f]{40}$/;

/**
 * A hand-off as `crew publish` may use it. In the publish job it comes from the agent job, which ran untrusted
 * code, so everything is checked; the branch must be `crew/<job>`, never the base or any other branch.
 */
export function checkHandoff(h: Partial<Handoff> | undefined): Handoff {
	if (!h || !SHA.test(h.baseSha ?? "") || !SHA.test(h.headSha ?? "") || h.baseSha === h.headSha) throw new Error("refusing hand-off: baseSha and headSha must be two different 40-hex commits");
	if (!/^crew\/[\w-]+$/.test(h.branch ?? "")) throw new Error(`refusing hand-off: branch must be crew/<job>, got ${h.branch}`);
	if (!/^[\w./-]+$/.test(h.base ?? "") || h.base!.startsWith("-") || h.base!.includes("..")) throw new Error(`refusing hand-off: bad base branch ${h.base}`);
	if (h.closes !== undefined && !ISSUE_REF.test(h.closes)) throw new Error(`refusing hand-off: closes must look like owner/repo#123, got ${h.closes}`);
	if (typeof h.jobId !== "string" || typeof h.title !== "string" || !h.title.trim() || typeof h.body !== "string") throw new Error("refusing hand-off: jobId, title and body must be strings");
	return { jobId: h.jobId, branch: h.branch!, base: h.base!, baseSha: h.baseSha!, headSha: h.headSha!, title: h.title, body: h.body, ...(h.closes ? { closes: h.closes } : {}) };
}

/** `ref -> sha` of the heads in a bundle file. */
async function bundleHeads(repo: string, bundle: string): Promise<Map<string, string>> {
	const lines = (await run("git", ["bundle", "list-heads", bundle], repo)).split("\n").filter(Boolean);
	return new Map(lines.map((l) => l.trim().split(/\s+/).reverse() as [string, string]));
}

/** The PR base in CI: the checked-out branch, else (detached checkout) the remote's default branch. */
async function ciBase(repo: string): Promise<string> {
	return (await run("git", ["branch", "--show-current"], repo)) || (await run("git", ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], repo)).replace(/^origin\//, "");
}

/** Git and GitHub in CI: branch from the checked-out commit, plain `git push`, draft PRs to the checkout's branch. */
export class CiGitActions extends GitActions {
	base = "";

	async prepareBranch(repo: string, branch: string): Promise<void> {
		if (await run("git", ["status", "--porcelain", "--ignore-submodules=dirty"], repo)) throw new Error(`Working tree in ${repo} has uncommitted changes`);
		await pinConfig(gitIn, repo); // #80
		this.base = await ciBase(repo);
		await run("git", ["switch", "-c", branch], repo);
	}

	/** `--handoff`: the branch as `<dir>/fix.bundle` (base..branch, applies on baseSha) plus `<dir>/handoff.json`. Needs no token or network. */
	async handoff(repo: string, dir: string, h: Omit<Handoff, "base">): Promise<void> {
		// An empty base means a resumed job from before crew saved it (job.prBase): refused here rather than a PR to nowhere.
		const full = checkHandoff({ ...h, base: this.base });
		mkdirSync(dir, { recursive: true });
		const bundle = join(dir, "fix.bundle");
		await run("git", ["bundle", "create", bundle, `refs/heads/${full.branch}`, `^${full.baseSha}`], repo);
		const heads = await bundleHeads(repo, bundle);
		if (heads.size !== 1 || heads.get(`refs/heads/${full.branch}`) !== full.headSha) throw new Error(`bundle does not hold ${full.branch} at ${full.headSha.slice(0, 7)}`);
		writeFileSync(join(dir, "handoff.json"), JSON.stringify(full, null, 2));
	}

	async createPr(repo: string, branch: string, title: string, body: string, base = this.base): Promise<string> {
		if (!SAFE_BRANCH.test(base)) throw new Error(`refusing to open a PR into "${base}"`);
		// `=`: a title starting with "-" stays a value.
		return withBodyFile(body, (bodyFile) => run("gh", ["pr", "create", "--draft", "--base", base, "--head", branch, `--title=${title}`, "--body-file", bodyFile], repo));
	}
}

/**
 * The publish job: checks the agent job's hand-off against this checkout (base branch and commit, bundle,
 * head), then pushes exactly headSha to the crew branch and opens the draft PR. Runs no repo or agent code.
 */
export async function publishHandoff(repo: string, dir: string, actions = new CiGitActions()): Promise<{ branch: string; prUrl: string }> {
	const h = checkHandoff(JSON.parse(readFileSync(join(dir, "handoff.json"), "utf8")));
	const bundle = join(dir, "fix.bundle");
	const [base, head] = [await ciBase(repo), await actions.head(repo)];
	if (base !== h.base || head.sha !== h.baseSha) throw new Error(`refusing: the fix is based on ${h.base} at ${h.baseSha.slice(0, 7)}, this checkout is ${base} at ${head.sha.slice(0, 7)}`);
	await run("git", ["bundle", "verify", bundle], repo);
	const heads = await bundleHeads(repo, bundle);
	if (heads.size !== 1 || heads.get(`refs/heads/${h.branch}`) !== h.headSha) throw new Error(`refusing: the bundle does not hold just ${h.branch} at ${h.headSha.slice(0, 7)}`);
	await run("git", ["fetch", "--no-tags", bundle, `refs/heads/${h.branch}`], repo);
	if ((await run("git", ["rev-parse", "FETCH_HEAD"], repo)) !== h.headSha) throw new Error(`refusing: fetched ${h.branch} is not ${h.headSha.slice(0, 7)}`);
	if (!(await actions.isAncestor(repo, h.baseSha, h.headSha))) throw new Error(`refusing: ${h.headSha.slice(0, 7)} is not based on ${h.baseSha.slice(0, 7)}`);
	// Before the push: an open PR into another base would already hold the commits after it (#40).
	const open = await actions.findPr(repo, h.branch, h.base);
	await actions.push(repo, h.branch, h.headSha);
	actions.base = h.base;
	const prUrl = open ?? (await actions.createPr(repo, h.branch, h.title, h.body));
	return { branch: h.branch, prUrl };
}
