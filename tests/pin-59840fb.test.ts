import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { envReaderFor } from "../src/decisions.ts";
import { claudeDecision, type ClaudeGateContext } from "../src/engines/claude-gate.ts";
import { gateDecision, type GateRules, needsJev, readsEnvironFiles, refusedBeforeGrants, takesBash } from "../src/engines/durable-gate.ts";
import { CREW_ALWAYS_TIER2 } from "../src/tier2-lists.ts";
import { fakePiRepo } from "./fake-job.ts";
import * as rules from "./fixtures/gate-rules.ts";
import * as rulesAb2a368 from "./fixtures/gate-rules-ab2a368.ts";

/** The northernaut-pi pin at 59840fb (crew#221 on the gate's side): what crew follows of it, on both engines. */
const tmp = mkdtempSync(join(tmpdir(), "crew-pin-59840fb-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const root = join(tmp, "repo");
mkdirSync(join(root, "src"), { recursive: true });
writeFileSync(join(root, "README.md"), "# demo\nOne line.\n");
writeFileSync(join(root, "src", "a.ts"), "export const x = process.env.X;\n");
writeFileSync(join(root, ".env"), "KEY=1\n");
const gate = rules as unknown as GateRules;
/** Windows without Developer Mode cannot make a file symlink: that test skips there, and says why; elsewhere it always runs. */
function canLinkFiles(): boolean {
	if (process.platform !== "win32") return true;
	const dir = mkdtempSync(join(tmpdir(), "crew-link-probe-"));
	try {
		writeFileSync(join(dir, "a"), "");
		symlinkSync(join(dir, "a"), join(dir, "b"));
		return true;
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "EPERM") return false;
		throw e;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
const NO_FILE_LINKS = canLinkFiles() ? false : "Windows without the privilege to make a file symlink (Developer Mode, or SeCreateSymbolicLinkPrivilege)";
/** The two read-only checks of job j202611081954g293 (#221), with Claude Code's `cd "<project>" &&` prefix (forward slashes). */
const cd = `cd "${root.replaceAll("\\", "/")}" &&`;
const CHECKS = [`${cd} git status --short && tail -c 20 README.md | od -c | tail -3`, "git status && git diff -- README.md && tail -n 1 README.md && od -c README.md | tail -n 3 && git log --oneline -3"];
const durable = (command: string, granted: string[] = []) => gateDecision({ tool: "bash", command, cwd: root, role: "worker", input: {}, grantedCommands: granted }, gate);
const ctx: ClaudeGateContext = { role: "worker", root, pluginDir: join(tmp, "plugin"), skills: [], crewHome: join(tmp, "home"), allowedCommands: [], grantedCommands: [], tier2Globs: [...CREW_ALWAYS_TIER2], tier2Exclude: [] };
const claude = (command: string, granted: string[] = []) => claudeDecision({ tool: "Bash", input: { command }, cwd: root }, { ...ctx, grantedCommands: granted }, gate);

describe("northernaut-pi 59840fb on both engines", () => {
	test("the issue's two checks, `grep -rn \"process.env\" src` and a check with 2>/dev/null run with no stop; `cat .env` is refused", () => {
		for (const c of [...CHECKS, 'grep -rn "process.env" src', "git status; git diff --stat 2>/dev/null"]) {
			assert.equal(durable(c), undefined, `durable: ${c}`);
			assert.equal(claude(c), undefined, `Claude Code: ${c}`);
		}
		assert.match(durable("cat .env")?.reason ?? "", /^Command touches Tier 2 or unchecked path\(s\): \.env/);
		assert.match(claude("cat .env") ?? "", /^Command touches Tier 2 or unchecked path\(s\): \.env/);
	});

	test("the bash argument of the path scanners is probed: the new rules take it, older ones do not, an error does not (fails closed)", () => {
		assert.equal(takesBash(gate), true);
		assert.equal(takesBash(rulesAb2a368 as unknown as GateRules), false);
		assert.equal(takesBash({ ...gate, outsidePathsInCommand: () => { throw new Error("boom"); } } as GateRules), false);
		const noBash = { ...gate, outsidePathsInCommand: (cwd: string, c: string, fsr: unknown) => gate.outsidePathsInCommand(cwd, c, fsr, false) } as GateRules;
		assert.equal(takesBash(noBash), false, "rules that ignore it");
		assert.match(gateDecision({ tool: "bash", command: "git status >/dev/null", cwd: root, role: "worker", input: {} }, noBash)?.reason ?? "", /outside the project/, "then a redirect counts as a path: the command asks");
		assert.equal(durable("git status >/dev/null"), undefined, "with the probe: no path for bash");
		assert.match(gateDecision({ tool: "powershell", command: "git status >/dev/null", cwd: root, role: "worker", input: {} }, gate)?.reason ?? "", /^Command touches Tier 2/, "PowerShell: /dev/null is a path");
	});

	test("an environment reader is refused before any grant, on both engines; a wider reader is still a person's to grant", () => {
		for (const c of ["printenv", "env", "export -p"]) {
			assert.match(durable(c, [c])?.reason ?? "", /^Unchecked command/, `durable: ${c}`);
			assert.match(claude(c, [c]) ?? "", /^Unchecked command/, `Claude Code: ${c}`);
			assert.equal(refusedBeforeGrants(gate, c, root, new rules.RealPaths(rules.FS_BUDGET)), true, c);
		}
		assert.equal(durable("env CI=1 npm test", ["env CI=1 npm test"]), undefined, "readsEnvironment after the grants, as the gate");
		assert.equal(refusedBeforeGrants(rulesAb2a368 as never, "printenv", root, undefined), false, "older rules: their order stays");
	});

	test("the judge, the precedents and Jev ask printsEnvironment and readerLinkHits through readsEnvironFiles", { skip: NO_FILE_LINKS }, () => {
		symlinkSync(join(tmp, "outside.txt"), join(root, "notes"));
		writeFileSync(join(tmp, "outside.txt"), "x");
		const fs = (c: string) => readsEnvironFiles(rules, c, root);
		for (const c of ["printenv", "cat .env", "cat notes", "head notes"]) assert.equal(fs(c), true, c);
		for (const c of ["cat README.md", 'grep -rn "process.env" src', "npm test"]) assert.equal(fs(c), false, c);
		assert.equal(readsEnvironFiles({ ...rules, printsEnvironment: undefined }, "npm test", root), true, "rules without the 59840fb exports: fails closed");
		assert.equal(needsJev("Unchecked command (blocked: no UI to confirm): cat notes", "cat notes", rules, root), false);
		for (const decide of [(c: string, g: string[]) => durable(c, g)?.reason, claude])
			assert.match(decide("cat notes", ["cat notes"]) ?? "", /^Command touches Tier 2 or unchecked path\(s\): notes \(a link that leads outside the project\)/, "the gate's step 4: also when granted");
		rmSync(join(root, "notes"));
	});

	test("the judge and the precedents with CREW_PI_REPO at these rules", async () => {
		const pi = fakePiRepo();
		const env = await envReaderFor(root, pi);
		assert.equal(env("printenv"), true);
		assert.equal(env("cat .env"), true);
		assert.equal(env("npm test"), false);
	});
});
