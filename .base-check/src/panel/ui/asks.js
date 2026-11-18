/**
 * Park and ask (#101, ADR 0014): a needs-you job that waits on commands the permission gate could not check (no Jev answer).
 * Plain text only: the page escapes all of it, since the commands are model text.
 */

/** The list mode of a job (#273, ADR 0029) in one plain line for the details, or null when the job asks as usual. */
export const approvalsText = (job) => (Array.isArray(job.askOnly) ? `list: a person is asked only for ${job.askOnly.length ? job.askOnly.join(", ") : "nothing"}; a command the gate cannot check and that matches none of them is refused, not asked` : null);

/** The commands a parked job waits on, or null. */
export const parkedOn = (job) => (job.status === "needs_human" && Array.isArray(job.pendingCommands) && job.pendingCommands.length ? job.pendingCommands : null);

/**
 * Same as shownCommand in src/engines/durable-gate.ts, which the browser cannot import; a test keeps them equal. Every character
 * shows: a backslash as \\, newline, tab and carriage return as \n, \t and \r, anything else outside printable ASCII as \u{hex}.
 */
export const shownCommand = (command) =>
	[...command].map((c) => (c === "\\" ? "\\\\" : c === "\n" ? "\\n" : c === "\t" ? "\\t" : c === "\r" ? "\\r" : c >= " " && c <= "~" ? c : `\\u{${c.codePointAt(0).toString(16)}}`)).join("");
const ESCAPES = "(\\\\ is a backslash, \\n, \\t and \\r a newline, tab and carriage return, \\u{hex} any other character)";

/** Same words as GRANT_RISK and OTHERS_RISK in src/flow-asks.ts; a test keeps them equal. */
export const GRANT_RISK = "The gate allows no extra words after a granted command. A granted command runs code in this repo that the worker may have changed, with your login and network.";
export const OTHERS_RISK = "This job works from other people's text or code (a GitHub issue or someone's PR): that text may have led the worker to this command, and that code is what it runs.";
const risks = (job) => [GRANT_RISK, ...(job.issue !== undefined || job.pushTo ? [OTHERS_RISK] : [])];

const commands = (n) => `${n} command${n === 1 ? "" : "s"}`;

/** A command as a list line: no grant can allow it (`why`), or the gate's reason. */
const line = (ask) => (ask.why ? `Cannot be granted (${ask.why}): ${shownCommand(ask.command)}` : `${shownCommand(ask.command)}  (${ask.reason}${ask.secrets ? "; may print secrets: it reads the environment" : ""}${ask.rejectedBefore ? "; you rejected it before in this repo: Approve replaces that answer" : ""})`);

/** The gate's rule id after the note (ADR 0008 decision 7: the page shows the rule of every park and refusal); an older gate sent none. */
const withRule = (note, rule) => (rule ? `${note}; rule: ${rule}` : note);

/** Why a command waits, without the command: no grant can allow it (`why`), or the gate's reason. */
const askNote = (ask) => withRule(ask.why ? `Cannot be granted: ${ask.why}` : [ask.reason, ...(ask.askOnly ? [`asked because it matches your askOnly entry ${ask.askOnly}`] : []), ...(ask.secrets ? ["may print secrets: it reads the environment"] : []), ...(ask.rejectedBefore ? ["you rejected it before in this repo: Approve replaces that answer"] : [])].join("; "), ask.rule);

/** What happened and what to do, in place of explainStop for a parked job. `commands`: each one apart, so the page shows it in a code block, not inside a sentence (#228). */
export function parkedWhy(job) {
	const p = parkedOn(job);
	if (!p) return null;
	const { role, round } = p[0];
	const grantable = p.filter((c) => !c.why).length;
	const readers = p.filter((c) => c.why === "environment reader").length;
	return {
		points: [`The permission gate could not check ${commands(p.length)} of the ${role} (round ${round}), and nobody can answer it during a run, so it refused them ${ESCAPES}:`],
		commands: p.map((ask) => ({ command: shownCommand(ask.command), note: askNote(ask) })),
		todo: [
			...(p.some((c) => !c.why && c.secrets) ? ["A command marked may print secrets reads the environment: Approve lets it print what the step's environment holds (keys and tokens crew did not remove)."] : []),
			...(grantable ? [`Approve allows exactly the commands that can be granted for one more ${role} step, which starts at once, and in later jobs of this folder too unless you choose Only this job.`, ...risks(job)] : []),
			...(grantable + readers < p.length ? [`A command that cannot be granted: run it yourself, then Approve to go on without it${grantable ? "" : `: the job goes on from where it stopped, and the ${role} does not run again`}. You can say what you did or found; the next step reads it.`] : []),
			...(readers ? [`A command that reads the environment: the gate refuses it before any grant, so Approve cannot allow it. Reject to deny it, or do that part by hand without printing a secret, then Approve to go on without it${grantable ? "" : `: the job goes on from where it stopped, and the ${role} does not run again`}.`] : []),
			"Reject denies them: later steps are told not to run them, and the job waits for you again. Then Approve goes on without them, and Reject cancels the job.",
		],
	};
}

/** The next-step line for a parked job, or null. */
export const parkedHint = (job) => (parkedOn(job) ? { text: "Read the commands above. Approve runs that step again with them allowed. Reject denies them." } : null);

/** The confirm sheet before Approve or Reject on a parked job (`list`: the commands, one per line), or null. Allowing is the riskier choice, so it is the red one. */
export function parkedConfirm(action, job) {
	const p = parkedOn(job);
	if (!p || (action !== "approve" && action !== "reject")) return null;
	const list = p.map((ask) => (ask.why || ask.secrets ? line(ask) : shownCommand(ask.command)));
	const grantable = p.filter((c) => !c.why).length;
	if (action === "approve" && !grantable) return { title: "Go on without these commands?", body: `No grant can allow them${p.some((c) => c.why === "environment reader") ? " (the gate refuses a command that reads the environment before any grant)" : ""}: run them yourself first, never printing a secret. The job then goes on from where it stopped (the ${p[0].role} does not run again), and later steps are told not to run them ${ESCAPES}:`, list, confirm: "Go on", danger: false, result: true };
	if (action === "approve") return { title: `Allow ${commands(grantable)}?`, body: `The ${p[0].role} runs again, and the gate lets it run exactly the commands that can be granted. ${risks(job).join(" ")} ${ESCAPES}`, list, confirm: "Allow", danger: true, scope: true }; // scope: this repo from now on, or only this job (#180)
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
