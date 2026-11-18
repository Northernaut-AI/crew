import { resolve } from "node:path";
import { askChat } from "./chat.ts";
import { optionValue } from "./ci.ts";
import { need } from "./cli-args.ts";
import { createEngine } from "./engines/select.ts";
import { settingsConfigFor } from "./settings.ts";
import type { Store } from "./store.ts";

/**
 * `crew chat <job> [--] "<question>"` or `crew chat --repo <path> [--] "<question>"` (#265, ADR 0031): one read-only answer, printed and
 * saved in the job's chat or the folder's. Words after `--` are the question whatever they say, so one that starts with `-` is fine.
 */
export function chatArgs(args: string[]): { target: { jobId: string } | { folder: string }; message: string } {
	const repo = args[0] === "--repo" ? optionValue(args, "--repo") : undefined;
	const rest = args.slice(repo === undefined ? 1 : 2);
	const message = (rest[0] === "--" ? rest.slice(1) : rest).join(" ").trim();
	if (!message) throw new Error('usage: crew chat <job> [--] "<question>"  or  crew chat --repo <path> [--] "<question>"');
	return { target: repo === undefined ? { jobId: need(args[0]) } : { folder: resolve(repo) }, message };
}

export async function chatMain(args: string[], store: Store, home: string): Promise<void> {
	// A chat that runs with no permission gate would not be read-only: crew-plain has none.
	if (process.env.CREW_PI_NO_EXTENSIONS === "1") throw new Error("crew chat always runs crew's permission gate, so it does not run with crew-plain (CREW_PI_NO_EXTENSIONS=1): use the crew profile");
	const { target, message } = chatArgs(args);
	const job = "jobId" in target ? store.load(target.jobId) : undefined;
	const folder = job ? (job.baseRepo ?? job.repo) : (target as { folder: string }).folder;
	const engine = await createEngine({ ci: false, ...(job ? { job } : {}), home }); // the job's own engine (#194), else settings
	console.log(await askChat({ engine, store, cfg: settingsConfigFor(home)(folder, folder) }, target, message)); // the main folder's .crew.json: a worker can write the worktree's
}
