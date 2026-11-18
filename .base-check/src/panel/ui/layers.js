/**
 * The layers before a person on the panel (#208, #180, #179, #182, ADR 0023): the switch and the summary interval in Settings, your earlier
 * answers per folder with Remove, what crew answered without you in a thread, the scope of a grant on the park sheet, and the summary
 * of calls that can wait on the Jobs page. Commands and answers are model or job text: every piece goes through esc. No DOM access here:
 * the tests import it (removePrecedent is in settings.js, showWaiting in core.js).
 */
import { shownCommand } from "./asks.js";
import { esc, folderName, routeFor } from "./render.js";
import { learnMore } from "./settings-sections.js";

/** settings.json `summaryMinutes`: absent is 60, 0 turns the summary off. Same values as src/settings.ts and src/calls.ts. */
export const DEFAULT_SUMMARY_MINUTES = 60;
export const MAX_SUMMARY_MINUTES = 1440;
/** Under a control that is for all folders, while Applies to names one folder: the control is disabled (#322). */
export const FOR_ALL_FOLDERS = "For all folders: choose All folders under Applies to to change it.";

/**
 * Settings, Answers before asking: the `autoAnswer` switch of the scope on screen (all folders, or `scope` with its entry: its own value,
 * else the global one) and the summary interval. `data-initial`: Save sends the switch only when it changed. What crew may answer is in
 * the handbook (how-it-works.md#before-crew-asks-you).
 */
export function layersSection(settings, scope = "", entry = {}, listMode = false) {
	const on = (scope ? (entry.autoAnswer ?? settings.autoAnswer) : settings.autoAnswer) !== false;
	return `<div class="group">
			<div class="setting"><div class="grow"><label for="s-auto">Answer before asking me${scope ? ` in ${esc(folderName(scope))}` : ""}</label>
				<p class="when-off" id="s-auto-off">Crew stops for you at every refused command and every stop.</p>
				<p class="when-on" id="s-auto-on">Crew first tries your earlier answers, a judge model and one fixed answer.</p>
				${listMode ? `<p class="note" id="s-auto-list">Who is asked is set to your list (Approvals and merge): the judge does not answer, so what your list names comes to you.</p>` : ""}
				<p class="learn-row">${learnMore("how-it-works/before-crew-asks-you", "what crew may answer")}</p></div>
				<input type="checkbox" role="switch" id="s-auto" class="switch" aria-describedby="s-auto-off s-auto-on" data-initial="${on ? "1" : "0"}" ${on ? "checked" : ""}></div>
			<div class="setting col"><label for="s-summary">Summary every (minutes)</label>
				<input id="s-summary" class="field" type="number" inputmode="numeric" min="0" max="${MAX_SUMMARY_MINUTES}" step="1" value="${esc(settings.summaryMinutes ?? DEFAULT_SUMMARY_MINUTES)}" aria-describedby="s-summary-help"${scope ? " disabled" : ""}>
				<p id="s-summary-help">Push approvals and finished jobs wait for one summary. 0: each shows at once.${scope ? ` ${FOR_ALL_FOLDERS}` : ""}</p></div>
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
		<p class="meta">${p.decision === "granted" ? "Allowed" : "Refused"} by you, ${esc(when(p.time))} UTC, in <a href="${esc(routeFor({ tab: "jobs", jobId: p.job }))}" class="mono">${esc(p.job)}</a>${p.sandboxed ? ", in the sandbox: used again only in jobs that run in a sandbox with no network" : ""}${p.outcome === "reverted" ? `. <b class="bad-text">That job was reverted: crew does not use this answer.</b>` : ""}</p></div>
		<button class="btn" type="button" data-remove-precedent data-repo="${esc(p.repo)}" data-command="${esc(p.command)}" aria-label="Remove: ${esc(shownCommand(p.command).slice(0, 80))}">Remove</button></li>`;
	return folders.size ? [...folders].map(([repo, list]) => `<h3>${esc(folderName(repo))} <span class="mono meta">${esc(repo)}</span></h3><ul class="precedents" aria-label="Earlier answers in ${esc(folderName(repo))}">${list.map(row).join("")}</ul>`).join("") : `<p class="muted">None yet.</p>`;
}

const KIND = { precedent: "Your earlier answer", judge: "The judge", auto: "Automatic answer" };

/** The thread's details: what crew answered without you, and the judge's checkpoints. */
export function answersHtml(job) {
	const answers = job.answers ?? [];
	const checkpoints = job.checkpoints ?? [];
	if (!answers.length && !checkpoints.length) return "";
	return `<section class="answers" aria-labelledby="answers-title"><h2 id="answers-title">Answered without you</h2>
		<ul>${answers.map((a) => `<li><b>${esc(KIND[a.kind] ?? a.kind)}</b>, round ${esc(a.round)}${a.result ? ` (${esc(a.result)})` : ""}: ${esc(a.text)}</li>`).join("")}</ul>
		${checkpoints.length ? `<h3>Checkpoints</h3><ul>${checkpoints.map((c) => `<li><code class="mono">${esc(c.ref)}</code> (${esc(String(c.sha).slice(0, 7))}), before the ${esc(c.role)} step of round ${esc(c.round)} with ${c.asks.map((a) => `<code class="mono">${esc(shownCommand(a.command))}</code>`).join(", ")}${c.restored ? `: <b class="bad-text">put back, the tests failed after it</b>` : ""}</li>`).join("")}</ul>` : ""}
	</section>`;
}

/** The park sheet's choice for a grant: this folder from now on (the default), or only this job (`once`: the thread's Allow once). */
export const grantScope = (once = false) => `<fieldset class="flag"><legend>Allow these commands</legend>
	<div class="row"><input type="radio" name="grant-scope" id="gs-repo" value="repo" ${once ? "" : "checked "}aria-describedby="gs-help"><label for="gs-repo">This repo from now on</label></div>
	<div class="row"><input type="radio" name="grant-scope" id="gs-once" value="once" ${once ? "checked " : ""}aria-describedby="gs-help"><label for="gs-once">Only this job</label></div>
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
