import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { boardLockFile } from "../src/board.ts";
import { checkHealth, type Exec, HealthCache } from "../src/panel/health.ts";

function fixture() {
	const home = mkdtempSync(join(tmpdir(), "panel-health-"));
	const piDir = join(home, "pi-agent");
	for (const d of ["jobs", "worktrees", "panel/runs"]) mkdirSync(join(home, d), { recursive: true });
	mkdirSync(piDir, { recursive: true });
	return { home, piDir };
}
const fakeExec = (table: Record<string, { code: number; out: string }>): Exec => async (cmd, args) => table[`${cmd} ${args.join(" ")}`] ?? { code: -1, out: "not found" };
const byId = (r: Awaited<ReturnType<typeof checkHealth>>, id: string) => r.find((c) => c.id === id)!;

describe("panel health", () => {
	test("healthy setup: everything ok, provider names only", async () => {
		const { home, piDir } = fixture();
		writeFileSync(join(piDir, "auth.json"), JSON.stringify({ anthropic: { type: "oauth", access: "SECRET-ACCESS-VALUE" }, openai: { key: "SECRET-KEY-VALUE" } }));
		writeFileSync(join(piDir, "settings.json"), JSON.stringify({ packages: ["git:github.com/Northernaut-AI/northernaut-pi"] }));
		writeFileSync(join(piDir, "mcp.json"), JSON.stringify({ mcpServers: { arc: { url: "http://x", headers: { Authorization: "SECRET-HEADER" } }, other: {} } }));
		const exec = fakeExec({
			"northernaut-pi --version": { code: 0, out: "1.2.3" },
			"gh auth status": { code: 0, out: "Logged in to github.com" },
		});
		const r = await checkHealth({ home, piDir, exec, env: { CREW_PI: "northernaut-pi", TYPESAFE_API_KEY: "SECRET-JEV", HOME: "/h" } });
		assert.equal(byId(r, "pi").status, "ok");
		assert.match(byId(r, "pi").detail, /1\.2\.3/);
		assert.equal(byId(r, "gate").status, "ok");
		assert.equal(byId(r, "gh").status, "ok");
		assert.equal(r.find((c) => c.id === "spush"), undefined, "crew no longer checks for a Sphinx alias");
		assert.equal(byId(r, "jev").status, "ok");
		assert.match(byId(r, "providers").detail, /anthropic/);
		assert.match(byId(r, "providers").detail, /openai/);
		assert.match(byId(r, "mcp").detail, /arc/);
		assert.match(byId(r, "env").detail, /CREW_PI/);
		assert.doesNotMatch(byId(r, "env").detail, /northernaut-pi/);
		assert.doesNotMatch(JSON.stringify(r), /SECRET/);
	});

	test("missing things are reported with a fix hint", async () => {
		const { home, piDir } = fixture();
		const r = await checkHealth({ home, piDir, exec: fakeExec({}), env: {} });
		for (const id of ["pi", "gate", "gh"]) {
			assert.equal(byId(r, id).status, "fail", id);
			assert.ok(byId(r, id).hint, `${id} hint`);
		}
		assert.equal(byId(r, "providers").status, "fail");
		assert.equal(byId(r, "mcp").status, "warn");
		assert.equal(byId(r, "jev").status, "warn");
		assert.equal(byId(r, "jev").detail, "missing");
	});

	test("broken auth.json does not crash and leaks nothing", async () => {
		const { home, piDir } = fixture();
		writeFileSync(join(piDir, "auth.json"), "{ SECRET-broken");
		const r = await checkHealth({ home, piDir, exec: fakeExec({}), env: {} });
		assert.equal(byId(r, "providers").status, "fail");
		assert.doesNotMatch(JSON.stringify(r), /SECRET/);
	});

	test("a command that hangs is cut off by the exec timeout, not by the check", async () => {
		const { home, piDir } = fixture();
		const exec: Exec = async () => ({ code: -1, out: "timeout" });
		const r = await checkHealth({ home, piDir, exec, env: {} });
		assert.equal(byId(r, "pi").status, "fail");
	});

	test("a stale board pass lock and orphan worktrees are flagged", async () => {
		const { home, piDir } = fixture();
		const lock = boardLockFile(home, "/w/a");
		writeFileSync(lock, "");
		const old = new Date(Date.now() - 3 * 3600_000);
		utimesSync(lock, old, old);
		mkdirSync(join(home, "worktrees", "orphan"));
		const r = await checkHealth({ home, piDir, exec: fakeExec({}), env: {} });
		assert.equal(byId(r, "board-lock").status, "warn");
		assert.match(byId(r, "board-lock").hint ?? "", /board-pass-a-[0-9a-f]+\.lock/);
		assert.equal(byId(r, "worktrees").status, "warn");
		assert.match(byId(r, "worktrees").detail, /orphan/);
	});

	test("results are cached", async () => {
		const { home, piDir } = fixture();
		let calls = 0;
		const exec: Exec = async () => {
			calls++;
			return { code: 0, out: "x" };
		};
		let t = 1000;
		const cache = new HealthCache({ home, piDir, exec, env: {} }, 30_000, () => t);
		await cache.get();
		const first = calls;
		await cache.get();
		assert.equal(calls, first);
		t += 31_000;
		await cache.get();
		assert.ok(calls > first);
	});
});
