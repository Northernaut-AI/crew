import { personOnly } from "./decisions.ts";
import { shownCommand } from "./engines/durable-gate.ts";
import { ASK_ONLY_NAMES, listedBy } from "./owner-rules.ts";
import type { CommandAsk, Job, PendingCommand, Step } from "./types.ts";

/**
 * The list mode's rule for a refused command (#273, ADR 0029). The gate refused `asks` because it could not check them (no Jev answer, or
 * Jev's middle band). In a job with `askOnly`: one that matches an `askOnly` command pattern parks the job as before, and says which
 * pattern (`askOnly`); every other is refused and not asked. It is denied for the rest of the job, logged as an answer, and the worker is
 * told why in its next prompt (`listNote`). Nothing runs that did not run before: the refusal stands, only the park goes. Hard refusals
 * (outbound, dangerous, Tier 2, crew's state) are not asks and never reach this; the asks that cannot be granted (an environment reader, a crew command for a person: `why`, `secrets`) park as before.
 */
export function refuseUnlisted(job: Job, step: Step, asks: CommandAsk[]): Pick<PendingCommand, keyof CommandAsk | "askOnly">[] {
	const hard = (a: CommandAsk) => !!a.why || !!a.secrets || personOnly(a.command); // refused before any grant (an environment reader, a crew command for a person): a park stays a park
	const parks = asks.flatMap((a) => {
		const by = listedBy(job, a.command);
		return by ? [{ ...a, askOnly: by }] : hard(a) ? [a] : [];
	});
	const refused = asks.filter((a) => !listedBy(job, a.command) && !hard(a));
	if (!refused.length) return parks;
	job.deniedCommands = [...new Set([...(job.deniedCommands ?? []), ...refused.map((a) => a.command)])];
	for (const a of refused) {
		(job.answers ??= []).push({ kind: "auto", cause: "deny", command: a.command, round: step.round, time: new Date().toISOString(), result: "worked", text: `refused, no person asked (approvals is "list" and no askOnly entry matches): ${shownCommand(a.command).slice(0, 300)}` });
	}
	return parks;
}

/** What the worker is told in its prompt about the commands the list mode refused: the mode, what a person is asked for, and how the owner lets one run. */
export const listNote = (job: Job): string =>
	`This job runs with approvals set to "list": a person is asked only for ${job.askOnly?.length ? job.askOnly.join(", ") : "nothing"} (names: ${ASK_ONLY_NAMES.join(", ")}; anything else is a command pattern). A command the gate cannot check and that matches none of them is refused with no person asked. Do not retry them or variants. If one is needed, say so in your report: the owner adds it under Allowed commands in Settings, Rules.`;
