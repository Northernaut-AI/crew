/**
 * The step-end Tier 2 check (#273 item 6, ADR 0050). The gate refuses a file tool's change of a Tier 2 path, but a command can still
 * change one (an install that rewrites `package.json`, a script that writes CI config). The push check found that one review later. For a
 * job whose push no person approves, crew now asks the push check's question right after each worker round: on the same diff (from
 * `workBase`) and with the same rows. When the only thing it would stop for is Tier 2 files that a person's yes can free, the job stops
 * now, before the review, and the approve frees them (`liftTier2` reads `tier2Changed`), so the push does not stop again. Anything else
 * the push would stop for (a file only a person may change, a secret, a rules file, a deletion) is left to the push: one stop, not two.
 */
import { mergeRoundMessage } from "./base-sync.ts";
import { jobTier2Sources } from "./ci-checks.ts";
import { extensionArgs } from "./engine.ts";
import { skipsPush } from "./flow-steps.ts";
import { type FileChange, localStopRows } from "./list-stops.ts";
import { TIER2_CHANGED, tier2Split, tier2StopNote } from "./tier2-lift.ts";
import type { Actions, Job, Step } from "./types.ts";
import { readSettings } from "./settings.ts";
import { asks } from "./stops.ts";
import { workBase } from "./work-base.ts";

/** With no permission gate and the noGate row on, the push always stops (`pushNeedsPerson`): an early stop would be a second one. */
const gateOffAsks = (home: string): boolean => extensionArgs().length > 0 && asks(readSettings(home), "noGate");

/**
 * The stop note for the Tier 2 files a worker round left in the job's diff, or undefined. Only for a local job whose push no person
 * approves, and only when the push check would stop for nothing but Tier 2 files a yes can free. A round whose refused commands wait for
 * a person keeps that park. A conflict-resolution round (its diff still holds the base's changes until `workerRoundStop` moves
 * `syncedSha`), a run with no gate that asks at the push anyway, and a diff crew cannot read are left to the push check.
 */
export async function stepEndTier2Note(actions: Pick<Actions, "diffChanges" | "ignoredPaths" | "hooksGlob">, job: Job, step: Step, head: string, home: string, plan = ""): Promise<string | undefined> {
	const base = workBase(job);
	if (job.ci || job.listRun || !skipsPush(job) || job.pendingCommands?.length || mergeRoundMessage(job) || gateOffAsks(home) || !base || !step.headBefore || step.headBefore === head || !actions.diffChanges) return undefined;
	let files: FileChange[];
	let ignored: string[] = [];
	let hooks: string[] = [];
	try {
		files = await actions.diffChanges(job.repo, base, head);
		const added = files.filter((f) => f.status === "added").map((f) => f.path);
		if (actions.ignoredPaths) ignored = await actions.ignoredPaths(job.baseRepo ?? job.repo, added);
		if (actions.hooksGlob) hooks = await actions.hooksGlob(job.baseRepo ?? job.repo);
	} catch {
		return undefined; // the push check reads the diff again, and a diff it cannot read stops the job there
	}
	const rows = localStopRows(job, home, plan, ignored, hooks);
	const tier2Row = rows.find((r) => r.id === "tier2");
	if (!tier2Row) return undefined; // a list mode job that does not ask for Tier 2 (ADR 0029): the push does not stop for it either
	const sources = jobTier2Sources(job, home);
	const globs = sources.map((s) => s.glob);
	const changed = [...new Set(tier2Row.hits(files, globs))];
	if (!changed.length) return undefined;
	if (rows.some((r) => r.id !== "tier2" && r.hits(files, globs).length)) return undefined; // the push stops for that anyway: one stop, with everything
	const { free, kept } = tier2Split(changed, sources);
	if (kept.length || free.length !== changed.length) return undefined; // only a person may change it: the push asks once
	step.tier2Changed = free;
	step.headAfter = head; // the round did commit (pick-back and the issue links read it)
	return tier2StopNote(free, [], TIER2_CHANGED);
}
