// The sheet that follows a run: polls it until it ends and shows its output. Moved from app.js for its size limit.
import { esc, linkify } from "/render.js";
import { $, api, sheet } from "/core.js";

export async function followOutput(id) {
	sheet(`<h2 id="sheet-title">Output</h2><pre id="run-out" aria-live="polite">starting…</pre><div class="row"><button class="btn" data-close>Close</button></div>`);
	let shown = "";
	let ended = false;
	for (let i = 0; i < 600 && $("#run-out"); i++) {
		try {
			const { run, log } = await api(`/api/runs/${id}`);
			const out = $("#run-out");
			if (!out) break;
			ended = Boolean(run.endedAt);
			const html = linkify(log || "(no output yet)") + (ended ? `\n\n[finished, exit ${esc(run.exitCode)}]` : "");
			// Only on a change: replacing a link while a finger is on it loses the tap.
			if (html !== shown) {
				out.innerHTML = html;
				out.scrollTop = out.scrollHeight;
				shown = html;
			}
			if (ended) break;
		} catch (e) {
			// The phone pauses this page while another app is in front: keep trying, unless the token is bad.
			if (e.auth) break;
		}
		await new Promise((r) => setTimeout(r, 1500));
	}
	const out = $("#run-out");
	if (out && !ended) out.append("\n\n[stopped following; it may still be running. Open it again from the job or Logs.]");
}
