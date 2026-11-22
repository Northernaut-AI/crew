import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { gateWhere, onPath } from "../src/gate-where.ts";
import { PI_PIN } from "../src/rules-age.ts";
import { tempDir as temp } from "./helpers/temp.ts";

const tempDir = () => temp("crew-where-");

describe("gateWhere: which Pi and gate a step checked (#339)", () => {
	test("onPath finds a name in PATH's folders in order, takes a path as it is, and finds nothing else", () => {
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
});
