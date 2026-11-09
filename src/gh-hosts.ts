import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { parseRemote } from "./pr.ts";
import { run } from "./run.ts";
import type { Actions, Job } from "./types.ts";

/**
 * origin's push URL, then its fetch URL, as git reads them now (`insteadOf` applied), raw: a path with a space stays whole. None
 * without an origin (`ls-remote --get-url` would echo the name back).
 */
export async function originUrls(repo: string): Promise<string[]> {
	const read = (args: string[]) => run("git", args, repo).then((s) => s.trim(), () => "");
	const push = await read(["remote", "get-url", "--push", "origin"]);
	return push ? [...new Set([push, await read(["ls-remote", "--get-url", "origin"])].filter(Boolean))] : [];
}

/**
 * A local path origin (review I1): absolute, a Windows drive or UNC path, `file://`, or a relative path that exists from `repo`,
 * with spaces or without. Never a GitHub host.
 */
export function localPath(url: string, repo: string): boolean {
	if (/^file:\/\//i.test(url) || url.startsWith("/") || url.startsWith("\\\\") || /^[A-Za-z]:[\\/]/.test(url)) return true;
	return !/^[a-z][\w+.-]*:\/\//i.test(url) && !/^[^/\\]*:/.test(url) && existsSync(resolve(repo, url)); // no scheme, no scp-form `host:`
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

/** One URL: true when it is surely no GitHub host, false when it is GitHub, undefined when crew cannot tell. */
async function urlOffGitHub(actions: Pick<Actions, "githubHosts">, url: string, repo: string): Promise<boolean | undefined> {
	if (localPath(url, repo)) return true;
	const host = parseRemote(url)?.host.toLowerCase();
	if (host === undefined) return undefined;
	if (host === "github.com" || host === "ssh.github.com") return false;
	const known = await actions.githubHosts?.();
	return known === undefined ? undefined : !known.includes(host);
}

/**
 * The job's origin is no GitHub host (#223): crew then pushes and opens no PR, does no auto merge, and files no issue. The URLs are the push
 * URL saved at the start and origin's push and fetch URLs now (gh reads the fetch URL; a Git LFS repo saves none). A local path is no GitHub
 * host; otherwise GitHub is github.com or a host gh is logged in to (`githubHosts`). True when any URL is surely not GitHub; not known
 * (no URL, a URL crew cannot read, or gh cannot list its hosts): false, so gh decides, as before.
 */
export async function notOnGitHub(actions: Pick<Actions, "originUrls" | "githubHosts">, job: Pick<Job, "pushUrl" | "repo" | "baseRepo">): Promise<boolean> {
	const repo = job.baseRepo ?? job.repo;
	const urls = new Set([...(job.pushUrl ? [job.pushUrl] : []), ...((await actions.originUrls?.(repo)) ?? [])]);
	for (const url of urls) if ((await urlOffGitHub(actions, url, repo)) === true) return true;
	return false;
}
