import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { execFileSync } from "node:child_process";
import { gateWhere, onPath, shortCommit } from "../src/gate-where.ts";
import { warnOnce } from "../src/pi-markers.ts";
import { PI_PIN } from "../src/rules-age.ts";
import { tempDir as temp } from "./helpers/temp.ts";

const tempDir = () => temp("crew-where-");

describe("gateWhere: which Pi and gate a step checked (#339)", () => {
	// The `:` list of Linux and macOS: a Windows temp folder has a drive letter with `:` in it, so this case runs off Windows only.
	test("onPath finds a name in PATH's folders in order, takes a path as it is, and finds nothing else", { skip: process.platform === "win32" }, () => {
		const [a, b] = [tempDir(), tempDir()];
		writeFileSync(join(b, "pi"), "");
		assert.equal(onPath("pi", { PATH: [a, b].join(":") }, "linux"), join(b, "pi"));
		writeFileSync(join(a, "pi"), "");
		assert.equal(onPath("pi", { PATH: [a, b].join(":") }, "linux"), join(a, "pi"), "the first folder wins");
		assert.equal(onPath("nope", { PATH: a }, "linux"), undefined);
		assert.equal(onPath(join(b, "pi"), { PATH: "" }, "linux"), join(b, "pi"), "a path is itself");
		assert.equal(onPath(join(b, "gone"), { PATH: b }, "linux"), undefined);
		assert.equal(onPath("pi", {}, "linux"), undefined, "no PATH");
	});

	test("onPath on Windows: `;` between folders, the variable in any letter case, `.exe` tried for a bare name as spawn does", () => {
		const d = tempDir();
		writeFileSync(join(d, "pi.cmd"), "");
		assert.equal(onPath("pi.cmd", { Path: `x;${d}` }, "win32"), join(d, "pi.cmd"), "Path, as Windows names it");
		assert.equal(onPath("pi", { PATH: d }, "win32"), undefined, "spawn does not run pi.cmd for `pi`");
		writeFileSync(join(d, "pi.exe"), "");
		assert.equal(onPath("pi", { PATH: d }, "win32"), join(d, "pi.exe"));
	});

	test("names the Pi command and its file, the gate package Pi's settings name with its commit, and crew's pin", () => {
		const [bin, piDir, gate] = [tempDir(), tempDir(), tempDir()];
		writeFileSync(join(bin, "pi"), "");
		mkdirSync(join(gate, "extensions", "lib"), { recursive: true });
		writeFileSync(join(gate, "extensions", "lib", "gate-rules.ts"), "");
		writeFileSync(join(gate, "package.json"), JSON.stringify({ name: "northernaut-pi" }));
		writeFileSync(join(piDir, "settings.json"), JSON.stringify({ packages: [gate] }));
		const env = { PATH: bin, PI_CODING_AGENT_DIR: piDir };
		const pin = PI_PIN.slice(0, 7);
		assert.equal(gateWhere("pi", env, () => "abc1234"), `Checked: Pi \`pi\` (${join(bin, "pi")}), gate ${gate} (commit abc1234); crew's pin is northernaut-pi ${pin}.`);
		assert.equal(gateWhere("pi", env, () => undefined), `Checked: Pi \`pi\` (${join(bin, "pi")}), gate ${gate} (commit unknown); crew's pin is northernaut-pi ${pin}.`);
		writeFileSync(join(piDir, "settings.json"), JSON.stringify({ packages: [] }));
		assert.equal(gateWhere("pi", { PI_CODING_AGENT_DIR: piDir, PATH: "" }, () => "x"), `Checked: Pi \`pi\` (not found on PATH), Pi's settings name no northernaut-pi package; crew's pin is northernaut-pi ${pin}.`);
	});

	test("shortCommit: the commit of a folder at the top of a checkout; a folder inside another checkout, or none, has no commit", () => {
		const repo = tempDir();
		const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
		git("init", "-q");
		git("commit", "-q", "--allow-empty", "-m", "x");
		assert.equal(shortCommit(repo), git("rev-parse", "--short", "HEAD").trim());
		const inside = join(repo, "gate");
		mkdirSync(inside);
		assert.equal(shortCommit(inside), undefined, "git does not answer for a folder with the parent's commit");
		assert.equal(shortCommit(tempDir()), undefined);
	});

	test("warnOnce builds its added text only when it writes the line", () => {
		const lines: string[] = [];
		const was = console.error;
		console.error = (m: unknown) => void lines.push(String(m));
		let built = 0;
		const more = () => (built++, "Checked: x.");
		try {
			for (let i = 0; i < 3; i++) warnOnce("crew: a #339 test line.", "gate-where-test", more);
			warnOnce("crew: a #339 test line, nothing added.", "gate-where-test-2", () => "");
		} finally {
			console.error = was;
		}
		assert.deepEqual(lines, ["crew: a #339 test line. Checked: x.", "crew: a #339 test line, nothing added."]);
		assert.equal(built, 1, "a key said before builds nothing (it may run git)");
	});
});
