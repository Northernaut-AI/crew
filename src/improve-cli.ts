import { refuseNewJob } from "./budget.ts";
import { optionValue } from "./ci.ts";
import { need, positional } from "./cli-args.ts";
import { piRepoDir } from "./config.ts";
import { createEngine } from "./engines/select.ts";
import { GitTrialEnv } from "./improve/env.ts";
import { IMPROVE_CAP_USD, Improver, replayable, SAMPLES, SMALL_EDIT_CHARS, SMALL_EDIT_SAMPLES } from "./improve/index.ts";
import { settingsConfigFor } from "./settings.ts";
import type { Store } from "./store.ts";

/** `crew improve <job> [--pi <path>] [--base <commit>] [--compact <skill>]`, moved out of src/cli.ts for the file limit (#187). */
export async function improveMain(rest: string[], store: Store, home: string): Promise<void> {
	const baseIdx = rest.indexOf("--base");
	const piRepo = piRepoDir(optionValue(rest, "--pi"));
	const compact = optionValue(rest, "--compact");
	const id = need(positional(rest, ["--pi", "--base", "--compact"])[0] ?? (compact ? store.list().filter(replayable).at(-1)?.id : undefined)); // merge and cut needs a job for its trial (#187)
	refuseNewJob(store); // crew's spending cap (#112); improve's own spend is not counted against it
	const runs = compact ? `${SMALL_EDIT_SAMPLES} runs per arm` : `${SMALL_EDIT_SAMPLES} runs per arm for an edit of at most ${SMALL_EDIT_CHARS} characters, else ${SAMPLES}`;
	console.log(`Improving from job ${id} (skills in ${piRepo}${compact ? `, merge and cut ${compact}` : ""}); ${runs}; cost cap $${IMPROVE_CAP_USD} ...`);
	const run = await new Improver(store, await createEngine({ ci: false, improve: true }), new GitTrialEnv(), settingsConfigFor(home)).run(id, piRepo, baseIdx >= 0 ? rest[baseIdx + 1] : undefined, compact);
	console.log(`${run.id}  ${run.status}  $${run.costTotal.toFixed(2)}/$${run.costCap}${run.note ? `  (${run.note})` : ""}`);
	run.candidates.forEach((e, i) => console.log(`  edit ${i + 1}: ${e.file}: ${e.reason}`));
	run.checks.forEach((c) => console.log(`  check: ${c.name}  (${c.command})`));
	run.rejected.forEach((r) => console.log(`  rejected: ${r.why}`));
	run.arms.forEach((a) => console.log(`  ${a.label}: ${a.why}${a.edit !== undefined && run.winners.includes(a.edit) ? "  <- wins" : ""}`));
	run.replay.forEach((r) => console.log(`  replay ${r.jobId} edit ${r.edit + 1}: baseline ${r.baseline ?? "-"}, with edit ${r.withEdit ?? "-"}${r.worse ? " (worse: dropped)" : ""}`));
	if (run.branch) console.log(`  next: review the commit on ${run.branch} in ${piRepo}, then from that folder: git push -u origin ${run.branch} && gh pr create --fill`);
}
