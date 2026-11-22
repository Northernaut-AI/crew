// The page's live updates and pull to refresh. Moved from app.js for its size limit; `render` comes from app.js.
import { $, token } from "/core.js";

// ---- live updates (Server-Sent Events), with a slow poll as the fallback ----
export function live(render) {
	if (!token()) return;
	const es = new EventSource(`/api/events?token=${encodeURIComponent(token())}`);
	let t;
	es.addEventListener("change", () => {
		clearTimeout(t);
		t = setTimeout(() => !$("#sheet-root").innerHTML && render(), 300);
	});
	// Nothing announces what changed while the phone slept or the connection was down.
	es.onopen = () => !$("#sheet-root").innerHTML && render();
	es.onerror = () => {
		es.close();
		setTimeout(() => live(render), 5000);
	};
}

// ---- pull to refresh ----
let y0 = null;
export function pullToRefresh(render) {
	addEventListener("touchstart", (e) => { y0 = scrollY === 0 && !e.target.closest?.("[data-scroll]")?.scrollTop ? e.touches[0].clientY : null; }, { passive: true });
	addEventListener("touchmove", (e) => { if (y0 !== null) $("#ptr").hidden = e.touches[0].clientY - y0 < 80; }, { passive: true });
	addEventListener("touchend", (e) => {
		if (y0 !== null && e.changedTouches[0].clientY - y0 >= 80) render();
		$("#ptr").hidden = true;
		y0 = null;
	});
}
