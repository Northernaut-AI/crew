// The app shell is cached so the page opens offline. API answers never are: old job data with live buttons is worse than none, and it would be readable with no token.
const CACHE = "crew-panel-v63";
const SHELL = ["/", "/app.css", "/board.css", "/settings.css", "/docs.css", "/jobs.css", "/threads.css", "/design.css", "/theme.js", "/app.js", "/core.js", "/screens.js", "/picker.js", "/markdown.js", "/settings.js", "/settings-sections.js", "/phase.js", "/models.js", "/riskmap.js", "/riskmap-edit.js", "/rules.js", "/house-rules.js", "/house-rules-edit.js", "/claude-skills.js", "/claude-skills-edit.js", "/board.js", "/board-filter.js", "/board-labels.js", "/list.js", "/list-runs.js", "/asks.js", "/layers.js", "/merge.js", "/stops.js", "/model-choices.js", "/model-choices-edit.js", "/pick-mode.js", "/metrics.js", "/budget.js", "/render.js", "/money.js", "/folders.js", "/board-columns.js", "/run-output.js", "/live.js", "/page-events.js", "/inbox.js", "/jobs.js", "/thread.js", "/thread-view.js", "/chat.js", "/thread-merge.js", "/composer.js", "/bench.js", "/info.js", "/docs", "/docs.js", "/manifest.webmanifest", "/icon.svg"];

self.addEventListener("install", (e) => {
	e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
	self.skipWaiting();
});
self.addEventListener("activate", (e) => {
	e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
});
self.addEventListener("fetch", (e) => {
	const req = e.request;
	const url = new URL(req.url);
	if (req.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
	// Network first, so you never get an old page while online; the cache is the fallback.
	e.respondWith(
		fetch(req)
			.then((res) => {
				if (res.ok) {
					const copy = res.clone();
					caches.open(CACHE).then((c) => c.put(req, copy));
				}
				return res;
			})
			.catch(() => caches.match(req).then((hit) => hit ?? new Response(JSON.stringify({ error: "offline" }), { status: 503, headers: { "content-type": "application/json" } }))),
	);
});
