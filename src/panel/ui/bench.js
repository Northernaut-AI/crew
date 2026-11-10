// The System page's Run benchmark (#228): the estimate first (GET /api/bench), then a confirm sheet, then `crew bench --jobs <these> --yes`
// as a panel run. Its confirm button is a `data-do` button, so app.js starts it and the sheet follows its output as for any job action.
import { esc } from "/render.js";
import { api, notify, sheet } from "/core.js";

export const benchSection = () => `<section aria-labelledby="bench-title"><h2 id="bench-title">Benchmark</h2>
	<p class="muted">Replays your newest finished jobs with today's skills, prompts, models and engine, each in a scratch worktree, and compares tests, rounds, touches and cost with how they went. It never pushes or opens a PR. It costs money: the next step shows the estimate first.</p>
	<button class="btn" type="button" data-bench>Run benchmark</button></section>`;

/** The sheet for `crew bench`'s plan: what it replays, the estimate and the cap, the warnings the CLI prints, and the same command. */
function benchSheet(plan) {
	if (!plan.jobs.length) return sheet(`<h2 id="sheet-title">Nothing to replay yet</h2><p>A benchmark replays finished, approved local jobs that have a plan and a start commit. This crew folder has none yet.</p><div class="row"><button class="btn" data-close>Close</button></div>`);
	const n = plan.jobs.length;
	const ids = plan.jobs.join(",");
	sheet(`<h2 id="sheet-title">Replay ${n} job${n === 1 ? "" : "s"}?</h2>
		<p>Crew runs ${n === 1 ? "this job" : "these jobs"} again with today's setup and compares the result with how ${n === 1 ? "it" : "they"} went. It never pushes or opens a PR.</p>
		<dl class="facts"><dt>Estimate</dt><dd class="num">$${esc(Number(plan.estimateUsd).toFixed(2))} (what ${n === 1 ? "it" : "they"} cost)</dd><dt>Cap</dt><dd class="num">$${esc(plan.capUsd)}: the run stops there</dd><dt>Jobs</dt><dd class="mono">${esc(plan.jobs.join(", "))}</dd></dl>
		${plan.estimateUsd > plan.capUsd ? `<p class="bad-text">The estimate is above the cap: the run may stop before its last job.</p>` : ""}
		${plan.testsOnHost.length ? `<p class="warn">The tests of ${esc(plan.testsOnHost.join(", "))} run on this machine, outside the permission gate, as those jobs did. Today's worker can change what they run, and they run with your login and network.</p>` : ""}
		<div class="cmd"><code>crew bench --jobs ${esc(ids)} --yes</code></div>
		<div class="row"><button class="btn" data-close autofocus>Cancel</button><button class="btn primary" data-do="bench" data-bench-jobs="${esc(ids)}">Run benchmark</button></div>`);
}

document.addEventListener("click", (ev) => {
	if (!ev.target.closest?.("[data-bench]")) return;
	api("/api/bench").then(benchSheet, (e) => notify(e.message, true));
});
