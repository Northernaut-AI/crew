/**
 * Park and ask (#101, ADR 0013): a needs-you job that waits on commands the permission gate could not check (no Jev answer).
 * Plain text only: the page escapes all of it, since the commands are model text.
 */

/** The commands a parked job waits on, or null. */
export const parkedOn = (job) => (job.status === "needs_human" && Array.isArray(job.pendingCommands) && job.pendingCommands.length ? job.pendingCommands : null);

/** Same as shownCommand in src/engines/durable-gate.ts, which the browser cannot import; a test keeps them equal. Newline and tab as \n and \t, so every character shows. */
export const shownCommand = (command) => command.replace(/\n/g, "\\n").replace(/\t/g, "\\t");

/** Same words as GRANT_RISK and OTHERS_RISK in src/flow-asks.ts; a test keeps them equal. */
export const GRANT_RISK = "It also allows the same command followed by more plain words; it runs code in this repo that the worker may have changed, with your login and network.";
export const OTHERS_RISK = "This job works from other people's text or code (a GitHub issue or someone's PR): that text may have led the worker to this command, and that code is what it runs.";
const risks = (job) => [GRANT_RISK, ...(job.issue !== undefined || job.pushTo ? [OTHERS_RISK] : [])];

const commands = (n) => `${n} command${n === 1 ? "" : "s"}`;

/** What happened and what to do, in place of explainStop for a parked job. */
export function parkedWhy(job) {
	const p = parkedOn(job);
	if (!p) return null;
	const { role, round } = p[0];
	return {
		points: [`The permission gate could not check ${commands(p.length)} of the ${role} (round ${round}), and nobody can answer it during a run, so it refused them (\\n and \\t stand for a newline and a tab):`, ...p.map((c) => `${shownCommand(c.command)}  (${c.reason})`)],
		todo: [
			`Approve allows exactly these commands for one more ${role} step, which starts at once.`,
			...risks(job),
			"Reject denies them: later steps are told not to run them, and the job waits for you again. Then Approve goes on without them, and Reject cancels the job.",
		],
	};
}

/** The next-step line for a parked job, or null. */
export const parkedHint = (job) => (parkedOn(job) ? { text: "Read the commands above. Approve runs that step again with them allowed once. Reject denies them." } : null);

/** The confirm sheet before Approve or Reject on a parked job (`list`: the commands, one per line), or null. Allowing is the riskier choice, so it is the red one. */
export function parkedConfirm(action, job) {
	const p = parkedOn(job);
	if (!p || (action !== "approve" && action !== "reject")) return null;
	const list = p.map((c) => shownCommand(c.command));
	if (action === "approve") return { title: `Allow ${commands(p.length)} once?`, body: `The ${p[0].role} runs again, and the gate lets it run exactly these, in that one step only. ${risks(job).join(" ")}`, list, confirm: "Allow once", danger: true };
	return { title: `Deny ${commands(p.length)}?`, body: "The job is not cancelled. It waits for you again: then Approve goes on without these commands, and Reject cancels it. Later steps are told not to run them:", list, confirm: "Deny", danger: false };
}

/** One line for the Board card: how many commands wait, and the first one, cut. */
export function parkedLine(job) {
	const p = parkedOn(job);
	if (!p) return "";
	const shown = shownCommand(p[0].command);
	const first = shown.length > 80 ? `${shown.slice(0, 80)}...` : shown;
	return `Asks to run ${commands(p.length)}: ${first}${p.length > 1 ? ", ..." : ""}`;
}
