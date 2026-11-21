import assert from "node:assert/strict";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { Exec } from "../src/panel/health.ts";
import { listPiSessions, listSkills, panelDefaults, parseModelList, piBranches } from "../src/panel/pi.ts";
import { tempDir } from "./helpers/temp.ts";

const tmp = () => tempDir("panel-pi-");

describe("panel pi view", () => {
	test("sessions: newest first, only .jsonl, names are relative", () => {
		const piDir = tmp();
		const d = join(piDir, "sessions", "--Users-omi-proj--");
		mkdirSync(d, { recursive: true });
		writeFileSync(join(d, "old.jsonl"), "{}\n");
		writeFileSync(join(d, "new.jsonl"), "{}\n{}\n");
		writeFileSync(join(d, "notes.txt"), "x");
		utimesSync(join(d, "old.jsonl"), new Date(2026, 0, 1), new Date(2026, 0, 1));
		const s = listPiSessions(piDir);
		assert.deepEqual(s.map((x) => x.name), ["--Users-omi-proj--/new.jsonl", "--Users-omi-proj--/old.jsonl"]);
		assert.equal(listPiSessions(join(piDir, "missing")).length, 0);
		assert.equal(listPiSessions(piDir, 1).length, 1);
	});

	test("skills: folder with SKILL.md, description from front matter", () => {
		const repo = tmp();
		mkdirSync(join(repo, "skills", "fixer"), { recursive: true });
		mkdirSync(join(repo, "skills", "empty"), { recursive: true });
		writeFileSync(join(repo, "skills", "fixer", "SKILL.md"), "---\nname: fixer\ndescription: Fixes a bug at its root cause.\n---\n# Fixer\n");
		assert.deepEqual(listSkills(repo), [{ name: "fixer", description: "Fixes a bug at its root cause." }]);
		assert.deepEqual(listSkills(join(repo, "nope")), []);
	});

	test("branches: current branch and improve/* waiting for review, through safe git args", async () => {
		const calls: string[][] = [];
		const exec: Exec = async (cmd, args) => {
			calls.push([cmd, ...args]);
			if (args.includes("--show-current")) return { code: 0, out: "main\n" };
			if (args.includes("improve/*")) return { code: 0, out: "  improve/j123-1\n* improve/j456-2\n" };
			return { code: 1, out: "" };
		};
		const r = await piBranches("/pi", exec);
		assert.equal(r.current, "main");
		assert.deepEqual(r.improve, ["improve/j123-1", "improve/j456-2"]);
		assert.ok(calls.every((c) => c[0] === "git" && c.some((x) => x.startsWith("core.hooksPath="))));
		assert.ok(calls.every((c) => c.includes("-C") && c.includes("/pi")));
		assert.ok(calls.every((c) => c.includes("core.fsmonitor=false")));
	});

	test("branches: git failure gives an empty answer, not a crash", async () => {
		const r = await piBranches("/pi", async () => ({ code: 128, out: "fatal" }));
		assert.equal(r.current, undefined);
		assert.deepEqual(r.improve, []);
	});
});

test("parseModelList: provider/model per row, the header and anything else left out", () => {
	assert.deepEqual(parseModelList("provider  model  context\nzai  glm-5.3  1M\n\nnotice\nradius  claude-opus-5-5  1M  128K\n"), ["zai/glm-5.3", "radius/claude-opus-5-5"]);
	assert.deepEqual(parseModelList(""), []);
});

test("panelDefaults: the pick mode and the skips Settings give a new job, for the job sheets (ADR 0042)", () => {
	const home = tempDir("crew-defaults-");
	assert.deepEqual(panelDefaults(home), { pickMode: "best", pickSkips: false, skips: { plan: false, push: false }, phase: { plan: false, review: false } });
	writeFileSync(join(home, "settings.json"), JSON.stringify({ pickMode: "moderate", skipPlanApproval: true }));
	assert.deepEqual(panelDefaults(home), { pickMode: "moderate", pickSkips: false, skips: { plan: true, push: false }, phase: { plan: false, review: false } });
	writeFileSync(join(home, "settings.json"), JSON.stringify({ pickSkips: true }));
	assert.equal(panelDefaults(home).pickSkips, true, "ADR 0046: the Settings value of Let the AI decide");
	writeFileSync(join(home, "settings.json"), JSON.stringify({ headless: true }));
	assert.deepEqual(panelDefaults(home).skips, { plan: true, push: true });
	assert.deepEqual(panelDefaults(home).phase, { plan: false, review: false }, "headless skips the approvals, never a step (ADR 0045)");
	writeFileSync(join(home, "settings.json"), JSON.stringify({ skipReview: true }));
	assert.deepEqual(panelDefaults(home).phase, { plan: false, review: true });
});
