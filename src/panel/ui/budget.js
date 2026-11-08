// Pure helpers for money on the page: crew's spending cap for all jobs (#112), and a job's own cap while it runs or waits (#113). No DOM access here.
import { esc } from "./render.js";

/** Same limit as MAX_SPEND_CAP_USD in config.ts, which the browser cannot import; a test keeps them equal. */
export const MAX_SPEND_CAP_USD = 5000;

/** The `spendWindow` setting: value and label. Fixed text. */
export const SPEND_WINDOWS = [["day", "Each UTC day"], ["month", "Each UTC month"], ["total", "All time"]];

/** One sentence: the cap, and what all jobs spent in its window (the server's `spend` report). */
export function spendNow(spend) {
	const where = spend.window === "total" ? "in total" : `${spend.window === "day" ? "today" : "this month"} (UTC, since ${String(spend.since ?? "").slice(0, 10)})`;
	const spent = `$${Number(spend.spentUsd).toFixed(2)}`;
	if (spend.capUsd === undefined) return `No cap is set. All jobs spent ${spent} ${where}.`;
	// Same words as spendText in src/budget.ts (#200): a reservation is not spent and stops no job.
	const reserved = spend.reservedUsd ? ` (and $${Number(spend.reservedUsd).toFixed(2)} reserved by Claude Code steps that run now)` : "";
	return `${spent} of $${spend.capUsd} spent ${where}${reserved}.${spend.spentUsd >= spend.capUsd ? " The cap is reached: no new job or step starts." : ""}`;
}

/** The Settings section: the cap, its window and the spend now. */
export function spendSection(settings, spend) {
	return `<h3 id="s-spend-title">Spending cap for all jobs</h3>
		<p class="muted" id="s-spend-help">One limit on what all jobs together may spend, on top of each job's own cap. When the spend reaches it, no new job or step starts, and a running job stops as over budget at its next check. Days and months are UTC. Leave the cap blank for no limit.</p>
		<div class="group" role="group" aria-labelledby="s-spend-title">
			<div class="setting col"><label for="s-spend-cap">Cap in dollars</label>
				<input id="s-spend-cap" class="field" type="number" inputmode="decimal" min="0" max="${MAX_SPEND_CAP_USD}" step="any" placeholder="No cap" value="${esc(settings.spendCapUsd ?? "")}" aria-describedby="s-spend-help s-spend-now"></div>
			<div class="setting col"><label for="s-spend-window">Window</label>
				<select id="s-spend-window" class="field" aria-describedby="s-spend-help">${SPEND_WINDOWS.map(([v, t]) => `<option value="${v}" ${(settings.spendWindow ?? "month") === v ? "selected" : ""}>${t}</option>`).join("")}</select></div>
			<p class="spend-now" id="s-spend-now">${esc(spendNow(spend))}</p>
		</div>`;
}

/**
 * What the Save button sends for the cap: `{ update }`, or `{ error }` to show. `badInput`: the browser could not read the number,
 * so its value is "" and would remove the cap without a word.
 */
export function spendUpdate(text, badInput, window) {
	if (badInput) return { error: "Type the spending cap as a number of dollars, or leave it blank for no cap." };
	const t = String(text ?? "").trim();
	if (!t) return { update: { spendCapUsd: null } };
	const usd = Number(t);
	if (!(usd > 0 && usd <= MAX_SPEND_CAP_USD)) return { error: `The spending cap must be above 0 and at most $${MAX_SPEND_CAP_USD}.` };
	return { update: { spendCapUsd: usd, spendWindow: window } };
}

/**
 * Change cost cap only where crew hands the cap over and runs nothing: a job another crew process runs (`runner`), or a job that waits
 * for a person. Never a CI job, nor during a push, which spends nothing. Same rule as capHandedOver in src/budget.ts.
 */
const WAITING = ["awaiting_plan_approval", "awaiting_push_approval", "needs_human"];
export const canChangeCap = (job) => !job.ci && job.status !== "pushing" && (job.runner !== undefined || WAITING.includes(job.status));

/** The Change cost cap sheet. An over-budget job has its own sheet: Resume with a higher cap. */
export const capCopy = (job) => ({
	title: "Change the cost cap?",
	body: `It has spent $${Number(job.costTotal).toFixed(2)} of its $${job.costCap} cap. A running job takes the new cap at its next check, with no restart. Below what it spent, it stops as over budget at that check. Crew's spending cap for all jobs still applies.`,
	confirm: "Set cap",
	danger: false,
});
