import { resolve } from "node:path";
import { originRepo } from "./actions.ts";
import { optionValue } from "./ci.ts";
import { cleanModelText } from "./issues.ts";
import { formatRetro, retro, type RetroFinding, type RetroOptions } from "./retro.ts";
import { readJobs } from "./retro-read.ts";
import type { Store } from "./store.ts";
import type { Actions } from "./types.ts";

/** Only these leave the machine, through `cleanModelText`: the normalised signal, counts, job ids and dates (#298). */
const MAX_JOB_IDS = 20;
const VALUE_FLAGS = ["--since", "--jobs", "--repo", "--file"];
const USAGE = "crew retro takes --since <date>, --jobs <n>, --repo <folder>, --json, --file <n,m> and --yes";

export function issueTitle(f: RetroFinding): string {
	return cleanModelText(`Repeated ${f.signal} in ${f.count} jobs: ${f.text}`.replace(/\s+/g, " "), 120).replace(/\s+/g, " ");
}

export function issueText(f: RetroFinding): string {
	const body = [
		"## Signal",
		"",
		`Kind: ${f.kind}. Signal: ${f.signal}. Text, with ids, paths and numbers removed: \`${f.text.replace(/`/g, "'")}\``,
		"",
		"## Evidence",
		"",
		`- Seen in ${f.count} crew jobs between ${f.first} and ${f.last} (score ${f.score}: ${f.count} jobs x severity ${f.severity}).`,
		`- Job ids: ${f.jobs.slice(0, MAX_JOB_IDS).map((j) => `\`${j}\``).join(", ")}${f.jobs.length > MAX_JOB_IDS ? ", and more" : ""}`,
		"",
		"## Suggested next step",
		"",
		f.next,
		"",
		`Signal id: \`retro-${f.id}\`. Found by \`crew retro\` from crew's job history with plain rules, no model. No file contents, diffs, prompts or step output are in this issue.`,
	].join("\n");
	return cleanModelText(body, 4000);
}

function parse(args: string[]): { opts: RetroOptions; json: boolean; yes: boolean; file?: string; repo?: string } {
	for (let i = 0; i < args.length; i++) {
		if (VALUE_FLAGS.includes(args[i])) {
			if (args[i + 1] !== undefined && !args[i + 1].startsWith("--")) i++;
		} else if (!["--json", "--yes"].includes(args[i])) throw new Error(`unknown argument ${args[i]}: ${USAGE}`);
	}
	const since = optionValue(args, "--since");
	const jobs = optionValue(args, "--jobs");
	const repo = optionValue(args, "--repo");
	if (since !== undefined && Number.isNaN(new Date(since).getTime())) throw new Error(`--since ${since} is not a date (for example 2026-11-01)`);
	if (jobs !== undefined && !/^[1-9]\d*$/.test(jobs)) throw new Error(`--jobs ${jobs} is not a whole number above 0`);
	const at = args.indexOf("--file");
	const next = args[at + 1];
	const file = at < 0 ? undefined : next !== undefined && !next.startsWith("--") ? next : "";
	return {
		opts: { ...(since !== undefined ? { since: new Date(since) } : {}), ...(jobs !== undefined ? { jobs: Number(jobs) } : {}), ...(repo !== undefined ? { repo: resolve(repo) } : {}) },
		json: args.includes("--json"),
		yes: args.includes("--yes"),
		...(file !== undefined ? { file } : {}),
		...(repo !== undefined ? { repo: resolve(repo) } : {}),
	};
}

function picks(file: string, found: RetroFinding[]): RetroFinding[] {
	if (!/^\d+(,\d+)*$/.test(file)) throw new Error("crew retro --file needs the list numbers to file, for example --file 1,3 (it never files all)");
	const numbers = [...new Set(file.split(",").map(Number))];
	const bad = numbers.find((n) => n < 1 || n > found.length);
	if (bad !== undefined) throw new Error(`--file ${bad}: the list has ${found.length} problem(s)`);
	return numbers.map((n) => found[n - 1]);
}

type FilingActions = Pick<Actions, "findIssue" | "createIssue" | "searchIssues">;

/** The same duplicate search as crew's own filing: the whole title in any state, then the signal id in an open or closed issue's text. */
async function existing(actions: FilingActions, repo: string, f: RetroFinding): Promise<string | undefined> {
	const byTitle = await actions.findIssue(repo, issueTitle(f));
	if (byTitle || !actions.searchIssues) return byTitle;
	const found = await actions.searchIssues(repo, { kind: "issue", state: "all", limit: 20, search: `"retro-${f.id}" in:body` });
	return found.find((i) => i.body.includes(`retro-${f.id}`))?.url;
}

/** `crew retro [--since <date>] [--jobs <n>] [--repo <folder>] [--json] [--file <n,m> [--yes]]`: the list, or the issues the person picked. */
export async function retroMain(args: string[], store: Store, actions: FilingActions, resolveTarget: (folder: string) => Promise<string> = originRepo): Promise<string> {
	const { opts, json, yes, file, repo } = parse(args);
	if (json && file !== undefined) throw new Error("--json and --file do not go together");
	const { jobs, skipped } = readJobs(store.dir, opts);
	const found = retro(jobs);
	if (file === undefined) return json ? JSON.stringify({ jobs: jobs.length, skipped, findings: found }, null, 2) : formatRetro(found, jobs.length, skipped);
	// Jobs of every repo must not be filed into one repo's issues: the jobs counted are those of the target.
	if (repo === undefined) throw new Error("crew retro --file needs --repo <folder>: only the jobs of that repo are counted, and its origin gets the issue");
	const chosen = picks(file, found);
	if (!yes) return [`Target: ${await resolveTarget(repo)}`, ...chosen.map((f) => `Title: ${issueTitle(f)}\nLabel: ${f.kind}\n\n${issueText(f)}`), "Dry run: nothing filed. Add --yes to file these."].join("\n\n----\n\n");
	const lines: string[] = [];
	for (const f of chosen) {
		try {
			const dup = await existing(actions, repo, f);
			lines.push(dup ? `already filed: ${dup}  ${issueTitle(f)}` : `filed: ${await actions.createIssue(repo, issueTitle(f), issueText(f), f.kind)}  ${issueTitle(f)}`);
		} catch (e) {
			lines.push(`not filed (${cleanModelText(e instanceof Error ? e.message : String(e), 300)}): ${issueTitle(f)}`);
		}
	}
	return lines.join("\n");
}
