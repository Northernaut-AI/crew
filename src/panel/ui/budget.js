// Pure helpers for money on the page: crew's spending cap for all jobs (#112), and a job's own cap while it runs or waits (#113). No DOM access here.
import { esc, MAX_COST_CAP_USD } from "./render.js";

/** A job cost cap for people to read: "$5" or "unlimited" (#396). Same as capText in src/config.ts; a test keeps them equal. */
export const capLabel = (cap) => (cap === "unlimited" ? "unlimited" : `$${cap}`);

/** The switch under the cost cap field `field` (#396, ADR 0041). On, it turns the field off (the change listener in composer.js). A switch row as
 * the other toggles in the sheet, so its target is 44 px (#436). */
export const unlimitedBox = (field, checked) => `<div class="setting"><div class="grow"><label for="${field}-unlimited">No job cap (unlimited)</label><p id="${field}-unlimited-help">Needs a cap for all jobs together (Settings).</p></div><input type="checkbox" role="switch" class="switch" id="${field}-unlimited" data-cap-unlimited="${field}" aria-describedby="${field}-unlimited-help"${checked ? " checked" : ""}></div>`;

/** What a job's cost cap field sends: "unlimited" when its box is checked, else the number typed, else undefined (blank: no change, or crew's default). */
export const capFieldValue = (text, unlimited) => (unlimited ? "unlimited" : String(text ?? "").trim() ? Number(text) : undefined);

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

/** The spend in a few words, for the row on the Settings list. */
export function spendShort(spend) {
	const where = { day: "today", month: "this month", total: "in total" }[spend.window] ?? "";
	const spent = `$${Number(spend.spentUsd).toFixed(2)}`;
	return spend.capUsd === undefined ? `No cap · ${spent} spent ${where}` : `${spent} of $${spend.capUsd} ${where}`;
}

/** The Settings section: the cap, its window and the spend now. What reaching it does is in the handbook (budget.md). */
export function spendSection(settings, spend) {
	return `<div class="group">
			<div class="setting col"><label for="s-job-cap">Default cost cap of one job</label>
				<input id="s-job-cap" class="field" type="number" inputmode="decimal" min="0" max="${MAX_COST_CAP_USD}" step="any" placeholder="5" value="${typeof settings.jobCostCapUsd === "number" ? settings.jobCostCapUsd : ""}" aria-describedby="s-job-cap-help"${settings.jobCostCapUsd === "unlimited" ? " disabled" : ""}>
				<p id="s-job-cap-help">The cap of a new job that has no cap of its own. A job that reaches it stops and asks you. In dollars, at most ${MAX_COST_CAP_USD}. Blank: $5. A job's own cap or a folder's <code>.crew.json</code> beats it.</p>
				${unlimitedBox("s-job-cap", settings.jobCostCapUsd === "unlimited")}</div>
			<div class="setting col"><label for="s-spend-cap">Cap for all jobs together, in dollars</label>
				<input id="s-spend-cap" class="field" type="number" inputmode="decimal" min="0" max="${MAX_SPEND_CAP_USD}" step="any" placeholder="No cap" value="${esc(settings.spendCapUsd ?? "")}" aria-describedby="s-spend-help s-spend-now">
				<p id="s-spend-help">At the cap nothing new starts; running jobs stop at their next check. Blank: no cap for all jobs together. Each job keeps its own cap.</p></div>
			<div class="setting col"><label for="s-spend-window">Window</label>
				<select id="s-spend-window" class="field">${SPEND_WINDOWS.map(([v, t]) => `<option value="${v}" ${(settings.spendWindow ?? "month") === v ? "selected" : ""}>${t}</option>`).join("")}</select></div>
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

/** What the Save button sends for the default cap of a job: `{ update }`, or `{ error }` to show. Blank removes it: the built-in $5 again. `unlimited`: the box (#396). */
export function jobCapUpdate(text, badInput, unlimited = false) {
	if (unlimited) return { update: { jobCostCapUsd: "unlimited" } };
	if (badInput) return { error: "Type the default cost cap of a job as a number of dollars, or leave it blank for $5." };
	const t = String(text ?? "").trim();
	if (!t) return { update: { jobCostCapUsd: null } };
	const usd = Number(t);
	if (!(usd > 0 && usd <= MAX_COST_CAP_USD)) return { error: `The default cost cap of a job must be above 0 and at most $${MAX_COST_CAP_USD}.` };
	return { update: { jobCostCapUsd: usd } };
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
	body: `It has spent $${Number(job.costTotal).toFixed(2)}${job.costCap === "unlimited" ? ", with no job cap (unlimited)" : ` of its ${capLabel(job.costCap)} cap`}. A running job takes the new cap at its next check, with no restart. Below what it spent, it stops as over budget at that check. Crew's spending cap for all jobs still applies.`,
	confirm: "Set cap",
	danger: false,
});
