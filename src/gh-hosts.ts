import { tmpdir } from "node:os";
import { parseRemote } from "./pr.ts";
import { run } from "./run.ts";
import type { Actions, Job } from "./types.ts";

/** origin's push URL as the checkout's config says now, or none (no origin, or a URL git could read as an option). */
export async function originUrl(repo: string): Promise<string | undefined> {
	const url = (await run("git", ["remote", "get-url", "--push", "origin"], repo).catch(() => "")).trim();
	return url && !url.startsWith("-") && !/\s/.test(url) ? url : undefined;
}

/**
 * The hosts gh is logged in to, by name only (#223): `gh auth status --json hosts` with a filter that prints only the host names, so no
 * token is ever in the output (gh masks them anyway without --show-token). From a neutral folder. Undefined when gh cannot say.
 */
export async function readGithubHosts(gh: (args: string[]) => Promise<string> = (args) => run("gh", args, tmpdir())): Promise<string[] | undefined> {
	return gh(["auth", "status", "--json", "hosts", "--jq", ".hosts | keys | .[]"]).then(
		(out) => out.split(/\r?\n/).map((h) => h.trim().toLowerCase()).filter((h) => /^[\w.-]+(:\d+)?$/.test(h)),
		() => undefined,
	);
}

let hosts: Promise<string[] | undefined> | undefined;
/** `readGithubHosts`, asked once per process. */
export const githubHosts = (): Promise<string[] | undefined> => (hosts ??= readGithubHosts());

/**
 * The job's origin is no GitHub host (#223): crew then pushes and opens no PR, does no auto merge, and files no issue. The URL is the push URL
 * saved at the start, else origin's now (a Git LFS repo saves none). GitHub is github.com or a host gh is logged in to (`githubHosts`); a URL
 * `parseRemote` cannot read (a folder, file://) is no GitHub host. Not known (no URL, or gh cannot list its hosts): false, so gh decides, as before.
 */
export async function notOnGitHub(actions: Pick<Actions, "originUrl" | "githubHosts">, job: Pick<Job, "pushUrl" | "repo" | "baseRepo">): Promise<boolean> {
	const url = job.pushUrl ?? (await actions.originUrl?.(job.baseRepo ?? job.repo));
	if (url === undefined) return false;
	const host = parseRemote(url)?.host.toLowerCase();
	if (host === undefined) return true;
	if (host === "github.com" || host === "ssh.github.com") return false;
	const known = await actions.githubHosts?.();
	return known !== undefined && !known.includes(host);
}
