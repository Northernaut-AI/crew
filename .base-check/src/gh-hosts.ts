import { execFile } from "node:child_process";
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

/** How long a host list is reused: a `gh auth login --hostname <host>` counts within a minute, also in a long-running panel (review minor). */
export const HOSTS_TTL_MS = 60_000;
let cached: { at: number; hosts: string[] } | undefined;
/** `readGithubHosts`, reused for `HOSTS_TTL_MS`; a list gh could not give is never kept. */
export async function githubHosts(read: () => Promise<string[] | undefined> = readGithubHosts, now = Date.now()): Promise<string[] | undefined> {
	if (cached && now - cached.at < HOSTS_TTL_MS) return cached.hosts;
	const hosts = await read();
	cached = hosts ? { at: now, hosts } : undefined;
	return hosts;
}

const sshG = (host: string) =>
	new Promise<string>((done, fail) => execFile("ssh", ["-G", host], { timeout: 5000, windowsHide: true }, (e, out) => (e ? fail(e) : done(out))));

/**
 * The real host behind an ssh host or alias (`Host github-work` in ~/.ssh/config), as gh resolves it (review I2): `ssh -G`, which only
 * prints the config and opens no connection, 5 seconds at most. Undefined when ssh fails or is not installed.
 */
export async function sshHost(host: string, ssh: (host: string) => Promise<string> = sshG): Promise<string | undefined> {
	if (!/^\w[\w.-]*$/.test(host)) return undefined;
	return ssh(host).then((out) => /^hostname (\S+)$/m.exec(out)?.[1]?.toLowerCase(), () => undefined);
}

/** One URL: true when it is surely no GitHub host, false when it is GitHub, undefined when crew cannot tell. */
async function urlOffGitHub(actions: Pick<Actions, "githubHosts" | "sshHost">, url: string, repo: string): Promise<boolean | undefined> {
	if (localPath(url, repo)) return true;
	const named = parseRemote(url)?.host.toLowerCase();
	const host = named !== undefined && !/^https:/i.test(url) ? await actions.sshHost?.(named) : named; // ssh and scp form: the alias's real host
	if (host === undefined) return undefined;
	if (host === "github.com" || host === "ssh.github.com") return false;
	const known = await actions.githubHosts?.();
	return known === undefined ? undefined : !known.includes(host);
}

/**
 * The job's origin is no GitHub host (#223): crew then pushes and opens no PR, does no auto merge, and files no issue. The URLs are the push
 * URL saved at the start and origin's push and fetch URLs now (`insteadOf` applied; gh reads the fetch URL; a Git LFS repo saves none). A local
 * path is no GitHub host; otherwise GitHub is github.com or a host gh is logged in to (`githubHosts`), after an ssh alias is resolved (`sshHost`). True when any URL is surely not GitHub; not known
 * (no URL, a URL crew cannot read, or gh cannot list its hosts): false, so gh decides, as before.
 */
export async function notOnGitHub(actions: Pick<Actions, "originUrls" | "githubHosts" | "sshHost">, job: Pick<Job, "pushUrl" | "repo" | "baseRepo">): Promise<boolean> {
	const repo = job.baseRepo ?? job.repo;
	const urls = new Set([...(job.pushUrl ? [job.pushUrl] : []), ...((await actions.originUrls?.(repo)) ?? [])]);
	for (const url of urls) if ((await urlOffGitHub(actions, url, repo)) === true) return true;
	return false;
}
