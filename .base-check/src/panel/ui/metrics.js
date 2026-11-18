/**
 * The System page's Outcomes card (#177, ADR 0025): how often crew needed a person in the last 30 days, and how its jobs ended, from
 * `/api/system`'s `metrics` (src/metrics.ts). Every value goes through esc. A folder's numbers fold in a <details>, which the keyboard
 * opens. No DOM access here: the tests import it.
 */
import { esc, folderName } from "./render.js";

/** The words for each cause of a person touch (src/job-events.ts). */
export const CAUSE_LABELS = { plan: "Plan approval", push: "Push approval", park: "Refused commands", tier2: "Tier 2", tests: "Tests still failed", verdict: "No verdict", rounds: "Round limit", conflict: "Base branch", commit: "No commit", branch: "Left the branch", cap: "Cost cap", failed: "Failed", triage: "Triage", revert: "Revert of crew's merge", undo: "Undo of a deny", other: "Other stop" };

const pct = (r) => (r === undefined || r === null ? "unknown" : `${Math.round(Number(r) * 100)}%`);
const money = (n) => `$${Number(n ?? 0).toFixed(2)}`;
const tally = (t) => `${t?.worked ?? 0} worked, ${t?.failed ?? 0} failed`;

/** The gate's commands by rule (ADR 0008, from each job's gate log): a job with no complete log is unknown, never counted as 0. */
function gateRows(t) {
	const known = t.gateKnown ?? 0;
	if (!t.gate || !known) return [["Gate commands", "unknown"]];
	const unknown = t.jobs - known;
	const sum = (pick) => Object.values(t.gate.byRule).reduce((n, c) => n + pick(c), 0);
	const rules = Object.entries(t.gate.byRule).sort((a, b) => ruleTotal(b[1]) - ruleTotal(a[1]) || a[0].localeCompare(b[0]));
	return [
		["Gate commands", `${t.gate.commands} in ${known} job${known === 1 ? "" : "s"}${unknown ? `; ${unknown} unknown (no complete gate log)` : ""}`],
		["Allowed by a rule", String(sum((c) => c.allow))],
		["Judged by Jev", `${sum((c) => c.judgeAllow + c.judgeAsk)} (${sum((c) => c.judgeAsk)} asked)`],
		["Refused", String(sum((c) => c.refuse))],
		...rules.map(([rule, c]) => [`· rule ${rule}`, `${c.allow} allowed, ${c.judgeAllow + c.judgeAsk} judged, ${c.refuse} refused, park rate ${pct(ruleTotal(c) ? (c.judgeAsk + c.refuse) / ruleTotal(c) : 0)}`]),
	];
}
const ruleTotal = (c) => c.allow + c.judgeAllow + c.judgeAsk + c.refuse;

/** The rows of one total: a fact and its value, as text. A total that knows no job's touches says unknown, never 0. */
export function outcomeRows(t) {
	const known = t.known > 0;
	const causes = Object.entries(CAUSE_LABELS).filter(([c]) => t.touches?.[c]).map(([c, label]) => [`· ${label}`, String(t.touches[c])]);
	return [
		["Jobs", `${t.jobs}${t.jobs - t.known ? ` (${t.jobs - t.known} from before crew counted touches)` : ""}`],
		["Person touches", known ? `${t.touchTotal} (${t.touchesPerJob} per job)` : "unknown"],
		...(known ? causes : []),
		["Done with no touch", known ? `${t.zeroTouchJobs} of ${t.doneKnown}` : "unknown"],
		["Park rate", pct(t.parkRate)],
		["Rounds per job", String(t.roundsPerJob ?? 0)],
		["Stopped at the round limit", known ? String(t.roundsHitJobs) : "unknown"],
		["Automatic answers", tally(t.auto)],
		["Judge grants", tally(t.judge)],
		["PRs", `${t.prsPushed} pushed, ${t.mergedByCrew} merged by crew, ${t.leftOpen ?? 0} left open by auto merge (${t.ciRefused ?? 0} change CI), ${t.reverted} reverted`],
		...gateRows(t),
		["Cost", `${money(t.cost)}${t.costPerMergedPr !== undefined && t.costPerMergedPr !== null ? `, ${money(t.costPerMergedPr)} per merged PR` : ""}`],
	];
}

const table = (caption, t) => `<div class="table"><table><caption class="muted mono">${esc(caption)}</caption><tbody>${outcomeRows(t).map(([k, v]) => `<tr><th scope="row">${esc(k)}</th><td>${esc(v)}</td></tr>`).join("")}</tbody></table></div>`;

/** The card, or nothing when the server sent no metrics. */
export function outcomesHtml(m) {
	if (!m?.all) return "";
	const folders = Object.entries(m.byFolder ?? {});
	return `<section class="doc" aria-labelledby="outcomes-title"><h2 id="outcomes-title">Outcomes, last ${esc(m.days)} days</h2>
		<p class="muted">How often crew needed you, and how its jobs ended. A person touch is your approve, reject or resume of a job that waited for you. A merge by a person is not counted: crew does not ask GitHub. Other windows: <code>crew stats --days N</code>.</p>
		${table("All folders", m.all)}
		${folders.length > 1 ? folders.map(([f, t]) => `<details><summary>${esc(folderName(f))} · ${esc(t.jobs)} jobs</summary>${table(f, t)}</details>`).join("") : ""}
	</section>`;
}
