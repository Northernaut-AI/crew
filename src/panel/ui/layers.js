/**
 * The layers before a person on the panel (#208, #180, #179, #182, ADR 0023): the switch and the summary interval in Settings, your earlier
 * answers per folder with Remove, what crew answered without you on the job page, the scope of a grant on the park sheet, and the summary
 * of calls that can wait on the Jobs page. Commands and answers are model or job text: every piece goes through esc. No DOM access here:
 * the tests import it (removePrecedent is in settings.js, showWaiting in core.js).
 */
import { shownCommand } from "./asks.js";
import { esc, folderName, routeFor } from "./render.js";

/** settings.json `summaryMinutes`: absent is 60, 0 turns the summary off. Same values as src/settings.ts and src/calls.ts. */
export const DEFAULT_SUMMARY_MINUTES = 60;
export const MAX_SUMMARY_MINUTES = 1440;

/**
 * Settings, under the approvals: the `autoAnswer` switch of the scope on screen (all folders, or `scope` with its entry: its own value,
 * else the global one) and the summary interval. `data-initial`: Save sends the switch only when it changed. Plain help text.
 */
export function layersSection(settings, scope = "", entry = {}) {
	const on = (scope ? (entry.autoAnswer ?? settings.autoAnswer) : settings.autoAnswer) !== false;
	return `<h3 id="s-auto-title">Before crew asks you</h3>
		<div class="group" role="group" aria-labelledby="s-auto-title">
			<div class="setting"><div class="grow"><label for="s-auto">Answer before asking me${scope ? ` in ${esc(folderName(scope))}` : ""}</label>
				<p class="when-off" id="s-auto-off">Crew stops for you at every refused command and every stop, as before.</p>
				<p class="when-on" id="s-auto-on">Before it stops for you, crew tries your earlier answers, a second model (the judge) and one fixed answer per stop. The job page lists each answer.</p>
				<details class="more when-on"><summary>What crew may answer, and what never</summary><p>Before it stops for you, crew uses your earlier answers in the same folder, then asks a second model (the judge) about a command the permission gate could not check, and tries one fixed answer for a stop: one more worker round for a failing test or a missing commit, the reviewer again for a missing verdict, the job branch checked out again, the resolve round for a conflict with the base. When a worker round finished its task and parked only on checks the gate could not read, crew denies those checks for the job (they never run) and goes on to the review: deny and continue, which the job page lists with its undo. The judge may allow only a command Jev rated below 70%, or with no rating one of the repo's own build, test or lint scripts, never a deletion, an install, a migration, a secret or a protected file, and crew saves the worktree first. Each answer counts toward the caps, and the job page lists them. ${scope ? " This switch is for this folder only (Applies to, below)." : " Choose a folder under Applies to, below, to set it for one folder."}</p></details></div>
				<input type="checkbox" role="switch" id="s-auto" class="switch" aria-describedby="s-auto-off s-auto-on" data-initial="${on ? "1" : "0"}" ${on ? "checked" : ""}></div>
			<div class="setting col"><label for="s-summary">Summary every (minutes)</label>
				<input id="s-summary" class="field" type="number" inputmode="numeric" min="0" max="${MAX_SUMMARY_MINUTES}" step="1" value="${esc(settings.summaryMinutes ?? DEFAULT_SUMMARY_MINUTES)}" aria-describedby="s-summary-help"></div>
			<p class="note" id="s-summary-help">Push approvals, finished jobs, filed ideas, the judge's grants and automatic answers that worked wait for one summary on the Jobs page, and the waiting count leaves out a push approval until its summary is due. A Tier 2 stop, a refused command and every other stop show at once. 0: no summary, each one at once.</p>
		</div>`;
}

/** The interval to save, or `{ error }`: a whole number of minutes from 0 to MAX_SUMMARY_MINUTES. */
export function summaryUpdate(text) {
	const n = Number(String(text ?? "").trim() || DEFAULT_SUMMARY_MINUTES);
	return Number.isInteger(n) && n >= 0 && n <= MAX_SUMMARY_MINUTES ? { summaryMinutes: n } : { error: `The summary interval is a whole number of minutes from 0 to ${MAX_SUMMARY_MINUTES}.` };
}

const when = (iso) => String(iso ?? "").slice(0, 16).replace("T", " ");

/** Your earlier answers, per folder, each with Remove (`data-remove-precedent`): crew then asks again. */
export function precedentsSection(precedents) {
	const folders = new Map();
	for (const p of precedents) folders.set(p.repo, [...(folders.get(p.repo) ?? []), p]);
	const row = (p) => `<li class="precedent"><div class="grow"><code class="mono">${esc(shownCommand(p.command))}</code>
		<p class="meta">${p.decision === "granted" ? "Allowed" : "Refused"} by you, ${esc(when(p.time))} UTC, in <a href="${esc(routeFor({ tab: "jobs", jobId: p.job }))}" class="mono">${esc(p.job)}</a>${p.outcome === "reverted" ? `. <b class="bad-text">That job was reverted: crew does not use this answer.</b>` : ""}</p></div>
		<button class="btn" type="button" data-remove-precedent data-repo="${esc(p.repo)}" data-command="${esc(p.command)}" aria-label="Remove: ${esc(shownCommand(p.command).slice(0, 80))}">Remove</button></li>`;
	return `<h2 id="s-prec-title">Your earlier answers</h2>
		<p class="muted">A command you allowed for a folder from now on runs again in its later jobs, exactly as typed, after the permission gate's own checks. One you refused is refused without asking. Remove one and crew asks you again. Allow only this job on the park sheet to keep none.</p>
		${folders.size ? [...folders].map(([repo, list]) => `<h3>${esc(folderName(repo))} <span class="mono meta">${esc(repo)}</span></h3><ul class="precedents" aria-label="Earlier answers in ${esc(folderName(repo))}">${list.map(row).join("")}</ul>`).join("") : `<p class="muted">None yet.</p>`}`;
}

const KIND = { precedent: "Your earlier answer", judge: "The judge", auto: "Automatic answer" };

/** The job page: what crew answered without you, and the judge's checkpoints. */
export function answersHtml(job) {
	const answers = job.answers ?? [];
	const checkpoints = job.checkpoints ?? [];
	if (!answers.length && !checkpoints.length) return "";
	return `<section class="answers" aria-labelledby="answers-title"><h2 id="answers-title">Answered without you</h2>
		<ul>${answers.map((a) => `<li><b>${esc(KIND[a.kind] ?? a.kind)}</b>, round ${esc(a.round)}${a.result ? ` (${esc(a.result)})` : ""}: ${esc(a.text)}</li>`).join("")}</ul>
		${checkpoints.length ? `<h3>Checkpoints</h3><ul>${checkpoints.map((c) => `<li><code class="mono">${esc(c.ref)}</code> (${esc(String(c.sha).slice(0, 7))}), before the ${esc(c.role)} step of round ${esc(c.round)} with ${c.asks.map((a) => `<code class="mono">${esc(shownCommand(a.command))}</code>`).join(", ")}${c.restored ? `: <b class="bad-text">put back, the tests failed after it</b>` : ""}</li>`).join("")}</ul>` : ""}
	</section>`;
}

/** The park sheet's choice for a grant: this folder from now on (the default), or only this job. */
export const grantScope = () => `<fieldset class="flag"><legend>Allow these commands</legend>
	<div class="row"><input type="radio" name="grant-scope" id="gs-repo" value="repo" checked aria-describedby="gs-help"><label for="gs-repo">This repo from now on</label></div>
	<div class="row"><input type="radio" name="grant-scope" id="gs-once" value="once" aria-describedby="gs-help"><label for="gs-once">Only this job</label></div>
	<p class="flag-help" id="gs-help">From now on: later jobs in this folder may run exactly these commands without asking. Settings lists them, with Remove.</p></fieldset>`;

/**
 * The Jobs page: one row that folds out (`open`: your last choice) to the newest summary that is due, with links to its jobs, and when
 * the next one is. With no summary due yet, one line says when it is.
 */
export function summaryHtml(r, open = false) {
	const last = r?.summaries?.[0];
	if (!r?.minutes || (!last && !r.next)) return "";
	const LABEL = { push: "Ready to push", done: "Finished", ideas: "Issues filed", judge: "Granted without you", auto: "Answered without you" };
	const held = r.held?.length ? `${r.held.length} push approval${r.held.length === 1 ? " waits" : "s wait"} for it` : "";
	const next = r.next ? `The next summary is due at ${esc(when(r.next).slice(11))} UTC${held ? `; ${held}` : ""}.` : "";
	if (!last) return `<p class="digest-line muted">${next}</p>`;
	const n = last.calls.length;
	return `<details class="digest" data-step="digest" ${open ? "open" : ""}><summary><span class="grow">crew answered ${n} thing${n === 1 ? "" : "s"} for you since ${esc(when(last.from).slice(11))} UTC${held ? ` · ${held}` : ""}</span><span class="digest-toggle" aria-hidden="true"></span></summary>
		<ul>${last.calls.map((c) => `<li><a href="${esc(routeFor({ tab: "jobs", jobId: c.job }))}" class="mono">${esc(c.job)}</a> ${esc(LABEL[c.kind] ?? c.kind)}: ${esc(c.text)}</li>`).join("")}</ul>
		<p class="muted">Summary of ${esc(when(last.from))} to ${esc(when(last.to).slice(11))} UTC.${next ? ` ${next}` : ""}</p>
	</details>`;
}
