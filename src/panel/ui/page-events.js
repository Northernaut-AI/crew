// The page's typing, keyboard, dialog-close and details-toggle listeners. Moved from app.js for its size limit; `render` comes from app.js.
import { paintPicker, closePicker, pickerKey } from "/picker.js";
import { closeSheet, state } from "/core.js";

export function pageEvents(render) {
	let typing;
	document.addEventListener("input", (ev) => {
		if (ev.target.id === "nj-task") Object.assign(state, { draftTask: ev.target.value, composing: true }); // a thread that comes to need you does not take the pane you type in
		if (ev.target.id === "picker-q") return paintPicker();
		const m = { "f-q": ["filters", "q"], "b-q": ["boardFilter", "q"], "l-q": ["logFilters", "q"], "l-job": ["logFilters", "jobId"], "l-repo": ["logFilters", "repo"] }[ev.target.id];
		if (!m) return;
		state[m[0]][m[1]] = ev.target.value.trim();
		clearTimeout(typing);
		typing = setTimeout(render, 350);
	});

	document.addEventListener("keydown", pickerKey);

	// Esc, and the phone's back gesture, close a sheet with no click.
	document.addEventListener("close", (ev) => {
		if (ev.target.matches?.("dialog.picker")) return closePicker();
		if (!ev.target.matches?.("dialog.sheet")) return;
		closeSheet();
		render();
	}, true);
	document.addEventListener("toggle", (ev) => {
		const key = ev.target.dataset?.step;
		if (key) state.openSteps[key] = ev.target.open;
	}, true);
}
