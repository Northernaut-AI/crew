import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import { gateRulesSource } from "../src/gate-proof.ts";
import { checkHealth, type Exec, realExec } from "../src/panel/health.ts";
import { PI_PIN, rulesAgeProblem } from "../src/rules-age.ts";
import { personEnv } from "./fake-crew.ts";

/** #221 final review I2: the gate rules by identity, and a source older than `~/dev` or crew's pin said with its commits. */
const tmp = mkdtempSync(join(tmpdir(), "crew-rules-age-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const git = (dir: string, ...args: string[]) => {
	const r = spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
	assert.equal(r.status, 0, r.stderr);
	return r.stdout.trim();
};
/** A gate checkout (package.json `northernaut-pi`, the fixture rules) with two commits: [older, newer]. */
function gateRepo(dir: string, name = "northernaut-pi"): [string, string] {
	mkdirSync(join(dir, "extensions", "lib"), { recursive: true });
	git(dir, "init", "-q");
	copyFileSync(join(import.meta.dirname, "fixtures", "gate-rules.ts"), join(dir, "extensions", "lib", "gate-rules.ts"));
	writeFileSync(join(dir, "package.json"), JSON.stringify({ name, type: "module" }));
	git(dir, "add", ".");
	git(dir, "commit", "-q", "-m", "one");
	const older = git(dir, "rev-parse", "HEAD");
	writeFileSync(join(dir, "README.md"), "two\n");
	git(dir, "add", ".");
	git(dir, "commit", "-q", "-m", "two");
	return [older, git(dir, "rev-parse", "HEAD")];
}
const dev = join(tmp, "dev", "northernaut-pi"); // `~/dev/northernaut-pi` with HOME at tmp
const [older, newer] = gateRepo(dev);
const stale = join(tmp, "old", "northernaut-pi");
mkdirSync(join(tmp, "old"));
spawnSync("git", ["clone", "-q", dev, stale]);
git(stale, "checkout", "-q", older);

describe("crew's pin", () => {
	test("PI_PIN is the commit CI checks out", () => {
		const ci = readFileSync(join(import.meta.dirname, "..", ".github", "workflows", "ci.yml"), "utf8");
		assert.equal(/repository: Northernaut-AI\/northernaut-pi\s+ref: ([0-9a-f]{40})/.exec(ci)?.[1], PI_PIN);
	});
});

describe("rulesAgeProblem: older is decided by git", () => {
	test("an ancestor of the dev checkout and of the pin: said, with both commits", async () => {
		const p = await rulesAgeProblem(realExec, stale, dev, newer);
		assert.match(p ?? "", new RegExp(`\\(${stale.replaceAll("\\", "\\\\")}, commit ${older.slice(0, 7)}\\) are older than your checkout .* \\(commit ${newer.slice(0, 7)}\\) and older than crew's pin \\(commit ${newer.slice(0, 7)}\\): the step gate itself is older`));
	});

	test("the same commit or a newer one: nothing", async () => {
		assert.equal(await rulesAgeProblem(realExec, dev, stale, older), undefined, "newer than the other checkout and the pin");
		assert.equal(await rulesAgeProblem(realExec, dev, dev, newer), undefined, "the pin itself");
	});

	test("a pin in neither repo: said too; no git checkout: crew cannot tell, so nothing", async () => {
		assert.match((await rulesAgeProblem(realExec, dev, dev, "1".repeat(40))) ?? "", /without crew's pin \(commit 1111111\) in its history/);
		assert.equal(await rulesAgeProblem(realExec, join(tmp, "none"), dev, newer), undefined);
		const anything: Exec = async () => ({ code: 0, out: "1.5.0" });
		assert.equal(await rulesAgeProblem(anything, stale, dev, newer), undefined, "an answer that is no commit is no proof");
	});
});

describe("the gate rules by identity", () => {
	test("a local path or git entry counts only when its package.json names the gate", () => {
		const piDir = join(tmp, "pi-id");
		const vendored = join(tmp, "vendor");
		gateRepo(vendored, "some-other-package");
		const unnamed = join(piDir, "git", "github.com", "Northernaut-AI", "northernaut-pi");
		mkdirSync(join(unnamed, "extensions", "lib"), { recursive: true });
		copyFileSync(join(import.meta.dirname, "fixtures", "gate-rules.ts"), join(unnamed, "extensions", "lib", "gate-rules.ts"));
		writeFileSync(join(piDir, "settings.json"), JSON.stringify({ packages: [vendored, "git:github.com/Northernaut-AI/northernaut-pi", stale] }));
		assert.deepEqual(gateRulesSource({ PI_CODING_AGENT_DIR: piDir }, dev), { dir: resolve(stale), from: "package" }, "the vendored copy and the git folder with no package.json are skipped");
		writeFileSync(join(piDir, "settings.json"), JSON.stringify({ packages: [vendored] }));
		assert.deepEqual(gateRulesSource({ PI_CODING_AGENT_DIR: piDir }, dev), { dir: resolve(dev), from: "dev" });
	});
});

describe("the System tab and crew status say so", () => {
	const gitOnly: Exec = async (cmd, args, o) => (cmd === "git" ? realExec(cmd, args, o) : { code: -1, out: "not in this test" });

	test("System tab: the gate check warns, with the commits", async () => {
		const piDir = join(tmp, "pi-tab");
		mkdirSync(piDir, { recursive: true });
		writeFileSync(join(piDir, "settings.json"), JSON.stringify({ packages: [stale] }));
		const home = mkdtempSync(join(tmp, "crew-"));
		const gate = (await checkHealth({ home, piDir, exec: gitOnly, env: {}, piRepo: dev })).find((c) => c.id === "gate")!;
		assert.equal(gate.status, "warn", gate.detail);
		assert.match(gate.detail, new RegExp(`commit ${older.slice(0, 7)}\\) are older than your checkout .*\\(commit ${newer.slice(0, 7)}\\)`));
	});

	test("crew status: a warning first, with the commits", () => {
		const r = spawnSync(process.execPath, [join(import.meta.dirname, "..", "src", "cli.ts"), "status"], { cwd: tmp, env: { ...personEnv(), CREW_HOME: mkdtempSync(join(tmp, "home-")), CREW_PI_REPO: stale, HOME: tmp, USERPROFILE: tmp }, encoding: "utf8" });
		assert.equal(r.status, 0, r.stderr);
		const first = r.stdout.split("\n")[0];
		assert.ok(first.startsWith(`warning: the gate rules crew's steps run (${resolve(stale)}, commit ${older.slice(0, 7)}) are older than your checkout ${dev} (commit ${newer.slice(0, 7)})`), r.stdout);
	});
});
