import assert from "node:assert/strict";
import { get } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import type { Exec } from "../src/panel/health.ts";
import { loadToken, startPanel } from "../src/panel/server.ts";

const ID = "j202611021906ab12";
const job = { id: ID, task: "hello <b>", repo: "/r/a", branch: "crew/x", status: "awaiting_plan_approval", round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: "2026-11-02T10:00:00Z", updatedAt: "" };

const started: { close: () => Promise<void> }[] = [];
after(async () => {
	for (const s of started) await s.close();
});

async function boot(opts: { host?: string; exec?: Exec; browseRoot?: string } = {}) {
	const home = mkdtempSync(join(tmpdir(), "panel-srv-"));
	for (const d of ["jobs", "improve", "panel/runs"]) mkdirSync(join(home, d), { recursive: true });
	writeFileSync(join(home, "jobs", `${ID}.json`), JSON.stringify(job));
	const cli = join(home, "fake.js");
	writeFileSync(cli, "console.log('ok');");
	const p = await startPanel({ home, port: 0, piDir: join(home, "pi"), cli, piRepo: join(home, "nopi"), exec: async () => ({ code: 1, out: "" }), ...opts, browseRoot: opts.browseRoot ?? home });
	started.push(p);
	const base = `http://127.0.0.1:${(p.server.address() as AddressInfo).port}`;
	return { home, p, base, auth: { "x-panel-token": p.token } };
}

describe("panel server", () => {
	test("the folder route needs the token, lists inside the root and refuses outside", async () => {
		const { base, auth, home } = await boot({ browseRoot: undefined });
		assert.equal((await fetch(`${base}/api/folders`)).status, 401);
		const inside = await fetch(`${base}/api/folders?path=${encodeURIComponent(home)}`, { headers: auth });
		assert.equal(inside.status, 200);
		assert.ok((await inside.json()).entries.some((e: { name: string }) => e.name === "jobs"));
		const outside = await fetch(`${base}/api/folders?path=${encodeURIComponent(tmpdir())}`, { headers: auth });
		assert.equal(outside.status, 400);
	});

	test("binds to 127.0.0.1 by default", async () => {
		const { p } = await boot();
		assert.equal((p.server.address() as AddressInfo).address, "127.0.0.1");
	});

	test("token file is created once with mode 0600", async () => {
		const home = mkdtempSync(join(tmpdir(), "panel-tok-"));
		const a = loadToken(home);
		assert.match(a, /^[0-9a-f]{48}$/);
		assert.equal(loadToken(home), a);
		if (process.platform !== "win32") assert.equal(statSync(join(home, "panel", "token")).mode & 0o777, 0o600);
	});

	test("API needs the token", async () => {
		const { base, auth } = await boot();
		assert.equal((await fetch(`${base}/api/jobs`)).status, 401);
		assert.equal((await fetch(`${base}/api/jobs`, { headers: { "x-panel-token": "wrong" } })).status, 401);
		const ok = await fetch(`${base}/api/jobs`, { headers: auth });
		assert.equal(ok.status, 200);
		const jobs = (await ok.json()) as { id: string; next: string }[];
		assert.equal(jobs[0].id, ID);
		assert.equal(jobs[0].next, "approve");
	});

	test("JSON routes", async () => {
		const { base, auth } = await boot();
		const j = async (path: string) => (await fetch(`${base}${path}`, { headers: auth })).json() as Promise<any>;
		assert.equal((await j(`/api/jobs/${ID}`)).id, ID);
		assert.equal((await fetch(`${base}/api/jobs/not-an-id`, { headers: auth })).status, 400);
		assert.equal((await fetch(`${base}/api/jobs/j000000000000zzzz`, { headers: auth })).status, 404);
		assert.ok(Array.isArray(await j("/api/log")));
		assert.ok(Array.isArray(await j("/api/improve")));
		assert.equal((await j("/api/board")).lock.locked, false);
		assert.ok(Array.isArray((await j("/api/system")).checks));
		assert.ok(Array.isArray(await j("/api/runs")));
	});

	test("branches route: lists origin's branches for the job's main checkout", async () => {
		let asked: string[] = [];
		const { base, auth, home } = await boot({
			exec: async (_cmd, args) => {
				if (args.includes("config")) {
					asked = args;
					return { code: 0, out: "https://x.io/o/r\n" };
				}
				return { code: 0, out: "a\trefs/heads/main\nb\trefs/heads/crew/x\nc\trefs/heads/develop\n" };
			},
		});
		writeFileSync(join(home, "jobs", `${ID}.json`), JSON.stringify({ ...job, repo: "/worktrees/x", baseRepo: "/r/a" }));
		const r = await fetch(`${base}/api/jobs/${ID}/branches`, { headers: auth });
		assert.equal(r.status, 200);
		assert.deepEqual(await r.json(), { branches: ["main", "develop"] }, "the job's own crew/x is left out");
		assert.deepEqual(asked.slice(0, 2), ["-C", "/r/a"]);
		assert.equal((await fetch(`${base}/api/jobs/${ID}/branches`)).status, 401);
		assert.equal((await fetch(`${base}/api/jobs/x;ls/branches`, { headers: auth })).status, 400);
		assert.equal((await fetch(`${base}/api/jobs/j000000000000zzzz/branches`, { headers: auth })).status, 404);
	});

	test("branches route: a git failure is a 502 with the reason, secrets hidden", async () => {
		const { base, auth } = await boot({ exec: async (_cmd, args) => (args.includes("config") ? { code: 0, out: "https://x.io/o/r" } : { code: 128, out: "fatal: bad GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz012345" }) });
		const r = await fetch(`${base}/api/jobs/${ID}/branches`, { headers: auth });
		assert.equal(r.status, 502);
		const { error } = (await r.json()) as { error: string };
		assert.match(error, /fatal: bad/);
		assert.doesNotMatch(error, /ghp_/);
	});

	test("POST needs the token header, not a query token, and the same origin", async () => {
		const { base, auth } = await boot();
		const body = JSON.stringify({ action: "log", profile: "crew", jobId: ID });
		const post = (headers: Record<string, string>, url = `${base}/api/actions`) => fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
		assert.equal((await post({})).status, 401);
		assert.equal((await post({}, `${base}/api/actions?token=${auth["x-panel-token"]}`)).status, 401);
		assert.equal((await post({ ...auth, origin: "http://evil.example" })).status, 403);
		const ok = await post({ ...auth, origin: base });
		assert.equal(ok.status, 202);
		assert.match(((await ok.json()) as { run: { id: string } }).run.id, /^r/);
	});

	test("bad actions are 400", async () => {
		const { base, auth } = await boot();
		const r = await fetch(`${base}/api/actions`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ action: "approve", profile: "crew", jobId: "x; ls" }) });
		assert.equal(r.status, 400);
		const r3 = await fetch(`${base}/api/actions`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ action: "run", profile: "crew", task: "x", repo: "/tmp/x", ci: "yes" }) });
		assert.equal(r3.status, 400);
		const r2 = await fetch(`${base}/api/actions`, { method: "POST", headers: auth, body: "{not json" });
		assert.equal(r2.status, 400);
	});

	test("SSE sends an event when a job file changes", async () => {
		const { base, home, auth } = await boot();
		const got = new Promise<string>((resolve, reject) => {
			const t = setTimeout(() => reject(new Error("no event")), 5000);
			get(`${base}/api/events?token=${auth["x-panel-token"]}`, (res) => {
				assert.equal(res.statusCode, 200);
				assert.match(String(res.headers["content-type"]), /text\/event-stream/);
				let buf = "";
				res.on("data", (c) => {
					buf += c;
					if (buf.includes("event: change")) {
						clearTimeout(t);
						res.destroy();
						resolve(buf);
					}
				});
			}).on("error", () => {});
			// Give the watcher a moment to attach, then change a job.
			setTimeout(() => writeFileSync(join(home, "jobs", `${ID}.json`), JSON.stringify({ ...job, status: "working" })), 300);
		});
		assert.match(await got, /"kind":"jobs"/);
	});

	test("events need the token", async () => {
		const { base } = await boot();
		assert.equal((await fetch(`${base}/api/events`)).status, 401);
	});

	test("static files are served and cannot escape the UI folder", async () => {
		const { base } = await boot();
		const index = await fetch(`${base}/`);
		assert.equal(index.status, 200);
		assert.match(await index.text(), /viewport/);
		assert.equal((await fetch(`${base}/app.css`)).status, 200);
		for (const evil of ["/../server.ts", "/%2e%2e/server.ts", "/..%2f..%2fpackage.json", "/%00", "/ui/../../x", "/app.css%00.js"]) {
			const r = await fetch(`${base}${evil}`);
			assert.ok([400, 403, 404].includes(r.status), `${evil} -> ${r.status}`);
		}
	});

	test("/docs serves the handbook with no token, from its own folder only", async () => {
		const { base } = await boot();
		for (const path of ["/docs", "/docs/"]) {
			const page = await fetch(`${base}${path}`);
			assert.equal(page.status, 200);
			assert.match(page.headers.get("content-type") ?? "", /text\/html/);
			assert.match(await page.text(), /docs\.js/);
		}
		assert.equal((await fetch(`${base}/docs.js`)).status, 200);
		const chapter = await fetch(`${base}/docs/budget.md`);
		assert.equal(chapter.status, 200);
		assert.match(chapter.headers.get("content-type") ?? "", /text\/markdown/);
		assert.equal(chapter.headers.get("x-content-type-options"), "nosniff");
		assert.match(await chapter.text(), /# Budget and cost cap/);
		for (const evil of ["/docs/nope.md", "/docs/..%2f..%2fREADME.md", "/docs/%2e%2e/adr/0001-pi-as-engine.md", "/docs/../../README.md", "/docs/budget.md%00.js", "/docs/budget", "/docs/sub/budget.md"]) {
			const r = await fetch(`${base}${evil}`);
			assert.ok([400, 404].includes(r.status), `${evil} -> ${r.status}`);
		}
		assert.equal((await fetch(`${base}/docs/budget.md`, { method: "POST" })).status, 405);
	});

	test("the handbook route opens no API: the API still needs the token", async () => {
		const { base } = await boot();
		assert.equal((await fetch(`${base}/api/jobs`)).status, 401);
	});

	test("job text is JSON, never HTML", async () => {
		const { base, auth } = await boot();
		const r = await fetch(`${base}/api/jobs`, { headers: auth });
		assert.match(r.headers.get("content-type") ?? "", /application\/json/);
		assert.equal(r.headers.get("x-content-type-options"), "nosniff");
	});
});
