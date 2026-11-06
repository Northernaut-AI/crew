// The rows of "Files that need a person" in Settings: add, remove, and check each path as you type, with crew's own rule (#149).
import { $, api, state } from "/core.js";
import { openPicker } from "/picker.js";
import { pathRow } from "/riskmap.js";

/** Rows added on this page get ids after the ones the screen drew. */
let added = 1000;
const rows = () => [...document.querySelectorAll("[data-rm-path]")];

/** Asks the server why each path cannot be saved (GET /api/globs): the rule lives in src/settings.ts only. Null for a good one. */
async function problemsOf(paths) {
	if (!paths.length) return [];
	return (await api(`/api/globs?${new URLSearchParams(paths.map((p) => ["glob", p]))}`)).problems;
}

function showProblem(input, problem) {
	const out = document.getElementById(input.getAttribute("aria-describedby").split(" ")[0]);
	out.textContent = problem ?? "";
	if (problem) input.setAttribute("aria-invalid", "true");
	else input.removeAttribute("aria-invalid");
}

/** A failed check (offline, a wrong token) says so where you look; Save paths is checked by the server again anyway. */
const checkFailed = (e) => ($("#rm-error").textContent = `Could not check the paths: ${e.message}`);

async function checkRow(input) {
	try {
		const sent = input.value;
		const [problem] = await problemsOf([sent]);
		// An answer for older text is stale; an empty row is dropped on save, not an error.
		if (input.isConnected && input.value === sent) showProblem(input, sent.trim() ? problem : null);
	} catch (e) {
		checkFailed(e);
	}
}

async function addPath() {
	const input = $("#rm-add");
	const path = input.value.trim();
	try {
		const [problem] = await problemsOf([input.value]);
		const twice = !problem && rows().some((r) => r.value.trim() === path);
		showProblem(input, problem ?? (twice ? `${path} is in the list already` : null));
		if (problem || twice) return input.focus();
	} catch (e) {
		return checkFailed(e);
	}
	$("#rm-none")?.remove();
	$("#rm-rows").insertAdjacentHTML("beforeend", pathRow(path, added++));
	input.value = "";
	input.focus();
}

function removePath(button) {
	const row = button.closest(".rm-row");
	const next = row.nextElementSibling?.querySelector("[data-rm-path]") ?? row.previousElementSibling?.querySelector("[data-rm-path]") ?? $("#rm-add");
	row.remove();
	next.focus(); // the focus stays in the list, not on the page's top
}

/**
 * The paths to save, as typed, with blank rows left out. `problem` when a row is refused: the save waits until it is fixed.
 * Every row is checked again first, so a row typed a moment ago counts too.
 */
export async function riskPathsToSave() {
	if ($("#rm-add").value.trim()) return { paths: [], problem: "Tap Add path to add what you typed, or clear that box, then save." };
	const inputs = rows().filter((r) => r.value.trim());
	const problems = await problemsOf(inputs.map((r) => r.value));
	inputs.forEach((r, i) => showProblem(r, problems[i]));
	return { paths: inputs.map((r) => r.value.trim()), problem: problems.some(Boolean) ? "Fix the paths marked in red, then save." : "" };
}

/** One wait per row, so typing in the next row does not cancel this one's check. */
const typing = new WeakMap();
document.addEventListener("input", (ev) => {
	if (ev.target.matches?.("[data-rm-path]")) {
		clearTimeout(typing.get(ev.target));
		typing.set(ev.target, setTimeout(() => checkRow(ev.target), 300));
	} else if (ev.target.id === "rm-add") showProblem(ev.target, null);
});

document.addEventListener("keydown", (ev) => {
	if (ev.target.id === "rm-add" && ev.key === "Enter") {
		ev.preventDefault();
		addPath();
	}
});

document.addEventListener("click", (ev) => {
	const t = ev.target.closest("button");
	if (t?.dataset.rmRemove !== undefined) removePath(t);
	else if (t && "rmAdd" in t.dataset) addPath();
});

/** All folders, or this folder: the folder one is the first in the list, or the picker when there is none yet. */
document.addEventListener("change", (ev) => {
	if (ev.target.name !== "rm-scope-kind") return;
	if (ev.target.value === "all") state.riskScope = "";
	else {
		const first = $("#rm-scope")?.options[0]?.value;
		if (!first) {
			$('[name="rm-scope-kind"][value="all"]').checked = true; // stays true to what is on screen if the picker is cancelled
			return openPicker("risk");
		}
		state.riskScope = first;
	}
	window.dispatchEvent(new Event("crew:render"));
});
