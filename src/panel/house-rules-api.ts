import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { MAX_HOUSE_RULES, ORDER_SENTENCE } from "../house-rules.ts";
import { folderKey, isLocalPath, readSettings, repoEntry, type CrewSettings } from "../settings.ts";
import { listJobs } from "./data.ts";

/** The panel's two reads for house rules (#272, ADR 0030). Both read a fixed file, never a path from the request. */
export interface RulesAnswer {
	status: number;
	body: unknown;
}

/** The most bytes of a settings save: house rules at their limit, each character escaped to 6 bytes in JSON at worst (\u00XX), plus the other fields. */
export const SETTINGS_BODY_MAX = MAX_HOUSE_RULES * 6 + 4096;

/** The most bytes of a repo's AGENTS.md the panel shows. A longer file is not shown, not cut. */
export const MAX_AGENTS_VIEW_BYTES = 64 * 1024;

type Read = { text: string } | { absent: true } | { problem: string };

/**
 * The text of `file`, which must be a regular file inside `root` once links are followed, at most `maxBytes`. A link that leaves `root` is
 * refused (a repo's AGENTS.md can point anywhere); with `allowLink` false the file itself may be no link at all. Absent: no such file.
 * The file is opened first, then its real path is checked and shown to be the very file open (same device and inode), so a swap of a path
 * component after the open cannot send the read elsewhere.
 */
function readInside(root: string, file: string, maxBytes: number, label: string, allowLink: boolean): Read {
	let fd: number;
	try {
		fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (allowLink ? 0 : (constants.O_NOFOLLOW ?? 0))); // non-blocking: a FIFO in a repo must not hang the panel
	} catch (e) {
		const code = (e as NodeJS.ErrnoException).code;
		if (code === "ENOENT" || code === "ENOTDIR") return { absent: true };
		return { problem: code === "ELOOP" ? `${label} is a link, so it is not read.` : `${label} cannot be read: ${(e as Error).message}` };
	}
	try {
		const st = fstatSync(fd);
		if (!st.isFile()) return { problem: `${label} is not a regular file.` };
		// Before the real-path check: where O_NOFOLLOW does not exist (Windows), a link to a file outside opens, and must get the same reason as on POSIX (#390).
		if (!allowLink && lstatSync(file).isSymbolicLink()) return { problem: `${label} is a link, so it is not read.` };
		const real = realpathSync(file);
		const rel = relative(realpathSync(root), real);
		if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return { problem: `${label} is a link to a file outside its folder, so it is not read.` };
		const same = statSync(real);
		if (same.ino !== st.ino || same.dev !== st.dev) return { problem: `${label} changed while crew read it, so it is not read.` };
		if (st.size > maxBytes) return { problem: `${label} is ${st.size} bytes, more than the ${maxBytes} that crew reads.` };
		const buf = Buffer.alloc(st.size);
		let got = 0;
		while (got < buf.length) {
			const n = readSync(fd, buf, got, buf.length - got, got);
			if (n === 0) break;
			got += n;
		}
		return { text: buf.subarray(0, got).toString("utf8").replace(/^\uFEFF/, "") };
	} catch (e) {
		return { problem: `${label} cannot be read: ${(e as Error).message}` };
	} finally {
		closeSync(fd);
	}
}

/** The real path of a folder, or the path as written when it does not resolve (the folder is gone). */
function realOrAsWritten(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return path;
	}
}

/** The folders crew knows: those of its jobs and those with settings. A folder from the request counts only when it matches one. */
function knownFolder(home: string, settings: CrewSettings, given: string): string | undefined {
	const known = [...listJobs(home).map((j) => j.baseRepo ?? j.repo), ...Object.keys(settings.repos ?? {})];
	return known.find((k) => folderKey(realOrAsWritten(k)) === folderKey(realOrAsWritten(given))); // real paths on both sides: /var and /private/var are one folder
}

/** `~/.claude/CLAUDE.md` for the Import button: only on this call, only this path, the house rules' size limit, no link out of `~/.claude`. Saves nothing. */
export function importClaudeMd(userHome: string): RulesAnswer {
	const label = "~/.claude/CLAUDE.md";
	const root = join(userHome, ".claude");
	const read = readInside(root, join(root, "CLAUDE.md"), MAX_HOUSE_RULES * 4, label, false); // 4 bytes: the most a character takes
	if ("absent" in read) return { status: 404, body: { error: `There is no ${label} to import.` } };
	if ("problem" in read) return { status: 400, body: { error: read.problem } };
	if (read.text.length > MAX_HOUSE_RULES) return { status: 400, body: { error: `${label} is ${read.text.length} characters; house rules take at most ${MAX_HOUSE_RULES}. Trim that file, or paste only the part a job needs.` } };
	return { status: 200, body: { text: read.text, source: label } };
}

/**
 * What a job in `folder` will use, in order: the order sentence, the user's rules (the folder's own or the global ones) and the folder's
 * AGENTS.md. `folder` must be a folder crew knows. The AGENTS.md is the repo's text: the page shows it as escaped text only.
 */
export function effectiveRules(home: string, folder: string | undefined): RulesAnswer {
	const settings = readSettings(home);
	const global = settings.houseRules ?? "";
	const base = { limit: MAX_HOUSE_RULES, order: ORDER_SENTENCE, global };
	if (folder === undefined) return { status: 200, body: { ...base, effective: { source: global.trim() ? "all folders" : "none", text: global.trim() }, override: null, agents: null } };
	const override = repoEntry(settings, folder)?.houseRules ?? null; // a settings lookup: it reads no file
	const text = (override ?? global).trim();
	const effective = { source: override !== null ? "this folder" : text ? "all folders" : "none", text };
	const known = knownFolder(home, settings, folder);
	if (known === undefined) return { status: 200, body: { ...base, override, effective, agents: { unknown: true } } }; // no AGENTS.md read for a folder crew does not know
	const read = readInside(known, join(known, "AGENTS.md"), MAX_AGENTS_VIEW_BYTES, "AGENTS.md", true);
	const agents = "text" in read ? { source: join(known, "AGENTS.md"), text: read.text, size: read.text.length } : { source: join(known, "AGENTS.md"), ...("absent" in read ? { absent: true } : { problem: read.problem }) };
	return { status: 200, body: { ...base, override, effective, agents } };
}

/** GET /api/house-rules?repo= and POST /api/house-rules/import, after the panel's token checks. Undefined: another path. */
export function houseRulesApi(method: string | undefined, path: string, params: URLSearchParams, home: string, userHome: string = homedir()): RulesAnswer | undefined {
	if (method === "POST" && path === "/api/house-rules/import") return importClaudeMd(userHome);
	if (method !== "GET" || path !== "/api/house-rules") return undefined;
	const repo = params.get("repo") || undefined;
	return repo !== undefined && !isLocalPath(repo) ? { status: 400, body: { error: "repo must be an absolute local path without .." } } : effectiveRules(home, repo);
}
