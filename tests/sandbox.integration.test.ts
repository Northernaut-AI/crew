import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { hostUser, removeSandbox, sandboxRunArgs } from "../src/sandbox.ts";
import { skipOrFail } from "./e2e/pi-env.ts";

const docker = (args: string[], timeout = 30_000) => spawnSync("docker", args, { encoding: "utf8", timeout, windowsHide: true });

/** Real Docker: a container started with crew's own arguments sees only its folder, at /work, with no network. */
test("sandbox container: writes reach the job folder, no network, nothing else of the host", { timeout: 15 * 60_000 }, async (t) => {
	// Exit code only, with a timeout: a missing or stopped daemon never hangs the suite.
	const info = docker(["info"]);
	if (info.status !== 0) return skipOrFail(t, `Docker is not available (docker info: ${info.error?.message ?? `exit ${info.status}`})`);
	const dir = mkdtempSync(join(tmpdir(), "crew sbx-"));
	const outside = mkdtempSync(join(tmpdir(), "crew-outside-"));
	const marker = `crew-secret-${process.pid}-${Date.now()}`;
	writeFileSync(join(outside, marker), "host only");
	const name = `crew-it${process.pid}`;
	t.after(async () => {
		await removeSandbox(name).catch(() => undefined);
		rmSync(dir, { recursive: true, force: true });
		rmSync(outside, { recursive: true, force: true });
	});
	const run = docker(sandboxRunArgs(name, dir, { image: "node:24-bookworm-slim", network: "none" }, hostUser()), 10 * 60_000);
	assert.equal(run.status, 0, run.stderr);
	const exec = (cmd: string[]) => docker(["exec", "-w", "/work", name, ...cmd], 60_000);

	const write = exec(["sh", "-c", "echo ok > /work/ok.txt"]);
	assert.equal(write.status, 0, write.stderr);
	assert.ok(existsSync(join(dir, "ok.txt")));
	assert.equal(readFileSync(join(dir, "ok.txt"), "utf8").trim(), "ok");

	const net = exec(["node", "-e", "fetch('https://example.com').then(()=>process.exit(0),()=>process.exit(3))"]);
	assert.equal(net.status, 3, `fetch must fail without a network (exit ${net.status}): ${net.stderr}`);

	const hostPath = join(outside, marker).replace(/\\/g, "/");
	const seen = exec(["sh", "-c", `test -e '${hostPath}' || find / -name '${marker}' 2>/dev/null | grep -q .`]);
	assert.equal(seen.status, 1, `a host file outside the job folder is visible in the container: ${seen.stdout}`);
});
