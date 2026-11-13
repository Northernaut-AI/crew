/**
 * The list of stops on Settings, Approvals and merge (ADR 0036). Headless mode at the top; then, after the plan, push, merge and Tier 2
 * switches of the same page, one switch for each row of src/stops.ts (`stops` from GET /api/settings). On: crew stops and asks you there.
 * Off: crew goes on by itself. All of them are for all folders, so a folder scope shows them disabled, as the skips. Pure, for the tests:
 * the save (`stopsChange`) and the live switch are in settings.js.
 */
import { FOR_ALL_FOLDERS } from "./layers.js";
import { esc } from "./render.js";

export const STOP_GROUPS = ["Files", "Push", "Merge", "Job"];
/** The switches of the rows: `s-stop-<id>`. */
export const STOP_ROW = 'input[id^="s-stop-"]';

/** Headless mode, at the top of the page. `row`: the page's switch row (settings.js). */
export const headlessSection = (settings, scope, row) => `<h3 id="s-stops-title">Where crew asks you</h3>
	<p class="muted">Each place where crew can stop for you has a switch on this page. On: crew waits for you there. Off: crew goes on by itself, as your approve would. The cost cap of a job still stops new steps.${scope ? ` ${FOR_ALL_FOLDERS}` : ""}</p>
	<div class="group" role="group" aria-labelledby="s-stops-title">
		${row("s-headless", "Headless mode", "Each switch on this page decides where crew asks you.", "Crew asks you nothing: every stop is off, new jobs skip the plan and the push, Merge my PRs is on, and Tier 2 is off for new jobs.", !!settings.headless, { warn: true, initial: true, disabled: !!scope })}
	</div>`;

/** The rows of the list, by group, after the page's other switches. With headless mode on they are disabled: every one is off then. */
export function stopRowsSection(settings, stops, scope, row) {
	const disabled = !!scope || !!settings.headless;
	const rows = (group) => stops.filter((s) => s.group === group).map((s) => row(`s-stop-${s.id}`, esc(s.title), esc(s.off), "Crew stops and asks you.", settings.askFor?.[s.id] !== false, { initial: true, disabled })).join("");
	const tests = row("s-run-tests", "Run the repo's tests on this machine", "Crew runs no test outside a sandbox. In a repo with no CI, Merge my PRs then waits for you.", "New local jobs run the test command here, outside the gate, with your login: the worker can change what it runs.", !!settings.runTests, { warn: true, initial: true, disabled: !!scope });
	return `<h3>More places where crew asks you</h3>
	<p class="note" id="s-stops-headless"${settings.headless ? "" : " hidden"}>Headless mode is on: every switch below is off.</p>
	${STOP_GROUPS.map((g) => `<h4 id="s-stops-${g.toLowerCase()}">${g}</h4><div class="group" role="group" aria-labelledby="s-stops-${g.toLowerCase()}">${rows(g)}${g === "Job" ? tests : ""}</div>`).join("")}`;
}

/** `askFor` from the row switches you changed (each `{ id, checked, initial }`), or undefined when none changed. */
export function askForChanges(boxes) {
	const changed = boxes.filter((b) => b.checked !== (b.initial === "1"));
	return changed.length ? Object.fromEntries(changed.map((b) => [b.id.slice("s-stop-".length), b.checked])) : undefined;
}
