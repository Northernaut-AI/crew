// Offline reading: the app shell is cached, and the last good answer of each API call is kept.
const CACHE = "crew-panel-v1";
const SHELL = ["/", "/app.css", "/app.js", "/render.js", "/manifest.webmanifest", "/icon.svg"];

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
	if (req.method !== "GET" || url.origin !== location.origin || url.pathname === "/api/events") return;
	// Network first, so you never read old state while online; the cache is the fallback.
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
