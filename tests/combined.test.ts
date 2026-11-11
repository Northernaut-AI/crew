import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { ClaudeJsonCollector } from "../src/engines/claude-json.ts";
import { gateLogLine } from "../src/engines/claude-gate.ts";
import { RouterEngine } from "../src/engines/claude.ts";
import { configModels, jobGateProven, LIVE_CHECK_FAILED, runsOnClaudeCode, stepModels } from "../src/gate-proof.ts";
import { DEFAULTS } from "../src/config.ts";
import type { Engine, Step } from "../src/types.ts";
import { PLAN6, tinyCrew } from "./fake-crew.ts";
import { AHEAD_OF_PIN } from "./helpers/ahead-of-pin.ts";
import { tempDir } from "./helpers/temp.ts";

/** The interactions of the combined branch (F: #188, #116, #189; B: #177, #178; #220: #195), ADR 0024's last update. */

/** A Pi folder with the gate package installed (`gate: true`), or with no package at all. */
function piDir(gate: boolean): NodeJS.ProcessEnv {
	const dir = tempDir("crew-combined-pi-");
	writeFileSync(join(dir, "settings.json"), JSON.stringify({ packages: gate ? ["git:github.com/Northernaut-AI/northernaut-pi"] : [] }));
	mkdirSync(join(dir, "git/github.com/Northernaut-AI/northernaut-pi/extensions"), { recursive: true });
	writeFileSync(join(dir, "git/github.com/Northernaut-AI/northernaut-pi/extensions/permission-gate.ts"), "");
	return { PI_CODING_AGENT_DIR: dir };
}

/** The tests of /proc and of links to an environment file test Linux behaviour; on Linux they always run. */
const LINUX_ONLY = process.platform === "linux" ? false : "Linux only: it reads /proc and links to /proc/self/environ";

/** A panel file as the tests read it everywhere (tests/panel-ui.test.ts): CRLF from a Windows checkout made LF. */
const ui = (f: string) => readFileSync(new URL(`../src/panel/ui/${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

const step = (role: Step["role"], model: string, more: Partial<Step> = {}): Step => ({ role, round: 1, sessionId: `j-${role}`, model, status: "done", startedAt: "", cost: 0, ...more });
const CLAUDE = "anthropic/claude-sonnet-4-5";

describe("auto merge and engines: the proof of the gate on the job's engine", () => {
	test("Pi and durable jobs keep Pi's proof; a Claude Code job is proven by its live hook check, and its Pi steps need Pi's proof", () => {
		const none = piDir(false);
		const gate = piDir(true);
		assert.equal(jobGateProven({ engine: "pi" }, [CLAUDE], none), false, "a Pi job needs the gate package in Pi's settings");
		assert.equal(jobGateProven({}, [CLAUDE], gate), true, "a job saved before #194 runs on Pi");
		assert.equal(jobGateProven({ engine: "durable" }, [CLAUDE], none), false);
		assert.equal(jobGateProven({ engine: "claude" }, [CLAUDE, `${CLAUDE}:high`], none), true, "every step on Claude Code: crew's hook is the gate");
		assert.equal(jobGateProven({ engine: "claude" }, [CLAUDE, "openai/gpt-5"], none), false, "the openai step runs on Pi");
		assert.equal(jobGateProven({ engine: "claude" }, [CLAUDE, "openai/gpt-5"], gate), true);
		assert.equal(jobGateProven({ engine: "claude", gateUnseen: true }, [CLAUDE], gate), false, "a step failed its live check: no proof");
		assert.equal(jobGateProven({ engine: "pi", gateUnseen: true }, [CLAUDE], gate), false, "gateUnseen first, on any engine (fix-INT1)");
		assert.equal(jobGateProven({ gateUnseen: true }, [CLAUDE], { ...gate, CREW_ENGINE: "claude" }), false, "a job saved before #194 on CREW_ENGINE=claude");
		assert.equal(jobGateProven({}, [CLAUDE], { ...none, CREW_ENGINE: "claude" }), true, "a job saved before #194 runs on CREW_ENGINE=claude: crew's hook is its gate");
		assert.equal(jobGateProven({}, [CLAUDE, "openai/gpt-5"], { ...none, CREW_ENGINE: "claude" }), false, "and its Pi steps need Pi's proof");
		assert.equal(jobGateProven({}, [CLAUDE], none), false, "a job saved before #194 with no CREW_ENGINE: Pi's proof");
	});

	test("the models a job runs on and ran on, fallbacks included", () => {
		assert.deepEqual(configModels({ models: { ...DEFAULTS.models, worker: CLAUDE }, fallbacks: { worker: "openai/gpt-5" } }).filter((m) => m === CLAUDE || m === "openai/gpt-5"), [CLAUDE, "openai/gpt-5"]);
		const job = { steps: [step("worker", CLAUDE, { fallbackFrom: { model: "openai/gpt-5", reason: "rate limit" } }), step("reviewer", CLAUDE, { fallbackFailed: [{ model: "google/gemini", error: "x" }] })] };
		assert.deepEqual(stepModels(job), [CLAUDE, "openai/gpt-5", CLAUDE, "google/gemini"]);
	});

	test("runsOnClaudeCode is RouterEngine's own rule", () => {
		const router = new RouterEngine({} as Engine, {} as Engine);
		for (const m of [CLAUDE, "anthropic/x:high", "openai/gpt-5", "openrouter/anthropic/claude", "Anthropic/x", ""]) assert.equal(runsOnClaudeCode(m), router.holdsBudget(m), m);
	});

	test("LIVE_CHECK_FAILED is each refusal of phase 1's live check, as the collector words it, and no other error", () => {
		const errors: string[] = [];
		const stopped = (lines: object[]) => {
			const c = new ClaudeJsonCollector();
			c.onStop = (why) => errors.push(why);
			c.push(`${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
			return c;
		};
		const use = (id: string, input: object, type = "tool_use") => ({ type: "assistant", message: { content: [{ type, id, name: "Bash", input }] } });
		const end = { type: "result", subtype: "success", result: "ok", total_cost_usd: 0.01 };
		stopped([use("t1", { command: "ls" }), { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1" }] } }]);
		stopped([use("t2", {}, "server_tool_use")]);
		const refused = (c: ClaudeJsonCollector, log: ReturnType<typeof gateLogLine>[]) => {
			try {
				c.result(log, "login");
			} catch (e) {
				errors.push((e as Error).message);
			}
		};
		refused(stopped([use("t3", { command: "ls" }), end]), []);
		refused(stopped([use("t4", { command: "ls" }), end]), [gateLogLine("t4", "Bash", undefined, { command: "rm -rf x" })]);
		// #220's second round: the stream may show only crew's plugin, skills and PreToolUse hook.
		stopped([{ type: "system", subtype: "init", plugins: [{ name: "theirs", path: "/elsewhere" }], skills: [] }]);
		stopped([{ type: "system", subtype: "init", plugins: [], skills: ["theirs:skill"] }]);
		stopped([{ type: "system", subtype: "hook_response", hook_event: "SessionStart", hook_name: "theirs" }]);
		stopped([{ type: "system", subtype: "hook_response", hook_event: "PreToolUse", hook_name: "theirs", stdout: "{}" }]);
		refused(stopped([{ type: "system", subtype: "hook_started", hook_event: "PreToolUse", hook_name: "x", hook_id: "h1" }, end]), []);
		const long = new ClaudeJsonCollector();
		long.push(`${"x".repeat(6 * 1024 * 1024)}\n${JSON.stringify(end)}\n`);
		refused(long, []);
		assert.equal(errors.length, 10);
		for (const e of errors) assert.match(e, LIVE_CHECK_FAILED);
		for (const other of ["Claude Code run did not finish cleanly (error_during_execution)", "over budget: Claude Code stopped at the step's budget", "worker step timed out after 45 min"]) assert.doesNotMatch(other, LIVE_CHECK_FAILED);
	});

	test("a step that fails its live check takes the job's proof away, also after a resume", async () => {
		const unseen = () => {
			throw new Error("the permission gate did not see 1 tool call (t1): the step may have run a tool unchecked, so crew refuses its result");
		};
		const t = tinyCrew({ planner: [unseen, PLAN6] });
		const failed = await t.crew.start("task", "/repo");
		assert.equal(failed.status, "failed");
		assert.equal(t.store.load(failed.id).gateUnseen, true);
		const resumed = await t.crew.resume(failed.id);
		assert.notEqual(resumed.status, "failed");
		assert.equal(t.store.load(failed.id).gateUnseen, true, "kept: the tool that ran unchecked may have changed the tree");
		const clean = tinyCrew({ planner: [() => { throw new Error("Claude Code run did not finish cleanly (error_during_execution)"); }] });
		const other = await clean.crew.start("task", "/repo");
		assert.equal(clean.store.load(other.id).gateUnseen, undefined, "any other failure keeps the proof");
	});
});

describe("the default skips on a Claude Code job, proven again in the job's tree (afterBranch)", () => {
	test("kept with every model on Claude Code and no Pi gate; dropped when a model runs on Pi", async () => {
		const { afterBranch } = await import("../src/flow-new-job.ts");
		const { TinyActions } = await import("./fake-crew.ts");
		const before = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = piDir(false).PI_CODING_AGENT_DIR;
		try {
			const job = (engine: "claude" | "pi") => ({ id: "j1", task: "t", repo: "/repo", branch: "crew/j1", status: "planning" as const, round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: "", updatedAt: "", engine, repoCommands: [], skipPlanApproval: true as const, skipPushApproval: true as const, skipsByProof: ["plan", "push"] as ("plan" | "push")[] });
			const home = tempDir("crew-combined-home-");
			const kept = job("claude");
			await afterBranch(new TinyActions(), kept, home, [CLAUDE]);
			assert.deepEqual([kept.skipPlanApproval, kept.skipPushApproval], [true, true]);
			const mixed = job("claude");
			await afterBranch(new TinyActions(), mixed, home, [CLAUDE, "openai/gpt-5"]);
			assert.deepEqual([mixed.skipPlanApproval, mixed.skipPushApproval, mixed.skipsByProof], [undefined, undefined, undefined]);
			const pi = job("pi");
			await afterBranch(new TinyActions(), pi, home, [CLAUDE]);
			assert.equal(pi.skipPlanApproval, undefined, "a Pi job keeps Pi's proof");
		} finally {
			if (before === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = before;
		}
	});
});

describe("the panel's default skips follow the same proof (GET /api/settings gateProven)", () => {
	test("the engine new jobs start on, with the models they run on", async () => {
		const { defaultGateProven } = await import("../src/panel/pi.ts");
		const saved = { pi: process.env.PI_CODING_AGENT_DIR, engine: process.env.CREW_ENGINE };
		process.env.PI_CODING_AGENT_DIR = piDir(false).PI_CODING_AGENT_DIR;
		delete process.env.CREW_ENGINE;
		try {
			const home = tempDir("crew-combined-panel-");
			const allClaude = Object.fromEntries(Object.keys(DEFAULTS.models).map((r) => [r, CLAUDE]));
			const proven = (settings: object) => (writeFileSync(join(home, "settings.json"), JSON.stringify(settings)), defaultGateProven(home));
			assert.equal(proven({}), false, "Pi with no gate package");
			assert.equal(proven({ engine: "claude" }), false, "the default reviewer model runs on Pi");
			assert.equal(proven({ engine: "claude", models: allClaude }), true);
			process.env.CREW_ENGINE = "pi";
			assert.equal(proven({ engine: "claude", models: allClaude }), false, "CREW_ENGINE beats settings.engine, as for crew run");
			const { proofEngine } = await import("../src/panel/pi.ts");
			assert.equal(proofEngine(home), "pi", "the panel names Pi's proof under CREW_ENGINE=pi");
			delete process.env.CREW_ENGINE;
			assert.equal(proofEngine(home), "claude", "else settings.engine: the panel names crew's live hook check");
			process.env.CREW_ENGINE = "nope";
			assert.equal(proofEngine(home), "pi", "an engine no job could start on: Pi's");
		} finally {
			for (const [k, v] of [["PI_CODING_AGENT_DIR", saved.pi], ["CREW_ENGINE", saved.engine]] as const) {
				if (v === undefined) delete process.env[k];
				else process.env[k] = v;
			}
		}
	});
});

describe("person-only commands of the three branches never start from a step", () => {
	const none = { stepAncestor: () => undefined };
	test("bench, precedents, merge and every command that runs or catches up an auto merge: refused under any step variable", async () => {
		const { PERSON_ONLY } = await import("../src/decisions.ts");
		const { refusedInStep, STEP_VARS } = await import("../src/step-guard.ts");
		const { catchesUp } = await import("../src/auto-merge.ts");
		for (const c of ["bench", "precedents", "merge", "pr-ready", "run", "resume", "approve", "reject", "board", "panel"]) assert.ok(PERSON_ONLY.has(c), c);
		for (const c of PERSON_ONLY) for (const v of STEP_VARS) assert.match(refusedInStep(c, [], { [v]: "" }, none) ?? "", /is for a person/, `${c} with ${v}`);
		assert.match(refusedInStep("issues", ["--file"], { CREW_ROLE: "worker" }, none) ?? "", /is for a person/);
		for (const v of STEP_VARS) assert.match(refusedInStep("run", ["x", "--skip-merge-approval"], { [v]: "worker" }, none) ?? "", /is for a person/, `an agent role cannot start a job with the merge skip (#267): ${v}`);
		const above = { stepAncestor: () => ({ pid: 9, role: "worker" }) };
		for (const [c, rest] of [["bench", ["--yes"]], ["precedents", ["--remove", "x"]]] as const) assert.match(refusedInStep(c, [...rest], {}, above) ?? "", /process 9 above it has CREW_ROLE/, c);
		// The catch-up of open merge phases runs only after a command, and only after one that a step is refused.
		for (const c of ["status", "stats", "log", "issues", "bench", "precedents", "merge", "run", "resume", "approve"]) if (catchesUp(c, [])) assert.ok(refusedInStep(c, [], { CREW_ROLE: "worker" }, none), c);
		assert.deepEqual(["status", "stats", "log"].map((c) => catchesUp(c, [])), [false, false, false]);
	});

	test("a Claude Code step (#220) carries the step variables too, so the same refusal holds there", async () => {
		const { claudeEnv } = await import("../src/engines/claude.ts");
		const { refusedInStep } = await import("../src/step-guard.ts");
		const env = claudeEnv({ role: "worker", sessionId: "s", model: CLAUDE, tools: ["bash"], prompt: "p", cwd: "/repo", resume: false }, { PATH: "/usr/bin" }, {}, "linux");
		assert.equal(env.CREW_ROLE, "worker");
		for (const c of ["bench", "precedents", "merge", "run"]) assert.match(refusedInStep(c, [], env, none) ?? "", /inside a crew worker step/, c);
	});
});

describe("the panel's service worker after the merge", () => {
	test("its shell lists every panel file of the three branches (merge.js, metrics.js too), under one cache above each branch's", async () => {
		const { readdirSync, readFileSync } = await import("node:fs");
		const ui = new URL("../src/panel/ui/", import.meta.url);
		const sw = readFileSync(new URL("sw.js", ui), "utf8");
		const served = (f: string) => (f === "index.html" ? "/" : f === "docs.html" ? "/docs" : `/${f}`);
		for (const f of readdirSync(ui).filter((f) => f !== "sw.js")) assert.ok(sw.includes(`"${served(f)}"`), `${f} is in the cached shell`);
		const version = Number(/^const CACHE = "crew-panel-v(\d+)";$/m.exec(sw)?.[1]);
		assert.ok(version >= 30, "F had v29, B v26, #220 v27: the merge is one above all of them");
	});
});

describe("fix round 1: the panel's skips follow the engine you select, and the CLI decides what the panel showed", () => {
	const api = { settings: {}, gateProven: false, proofEngine: "pi", gateProofs: { pi: false, durable: false, claude: true } };

	test("New job: default pi with no proof, Claude Code picked, switches untouched: shown on, sent on, and crew run skips", async () => {
		const { engineProof, settingsSkips, skipsToSend } = await import("../src/panel/ui/merge.js");
		const { resolveRunOptions } = await import("../src/run-options.ts");
		const before = settingsSkips(api.settings, engineProof(api, "").proven);
		assert.deepEqual(before, { plan: false, push: false }, "Default: the default engine's proof");
		const { engine, proven } = engineProof(api, "claude");
		const shown = settingsSkips(api.settings, proven);
		assert.deepEqual([engine, shown], ["claude", { plan: true, push: true }], "re-rendered for Claude Code");
		const sent = skipsToSend("claude", api.proofEngine, shown, {});
		assert.deepEqual(sent, { skipPlanApproval: true, skipPushApproval: true }, "another engine than the default: both as shown");
		for (const cliProof of [true, false]) { // whatever the CLI finds in the job's folder, the explicit flags decide
			const chosen = resolveRunOptions({}, { ...sent, engine: "claude" }, false, cliProof);
			assert.deepEqual([!!chosen.skipPlanApproval, !!chosen.skipPushApproval], [shown.plan, shown.push]);
		}
		assert.deepEqual(skipsToSend("", api.proofEngine, before, {}), {}, "Default: the CLI applies the same default proof");
		const back = { ...api, proofEngine: "claude", gateProven: true, gateProofs: { pi: false, durable: false, claude: true } };
		const pi = settingsSkips({}, engineProof(back, "pi").proven);
		assert.deepEqual([pi, skipsToSend("pi", back.proofEngine, pi, {})], [{ plan: false, push: false }, { skipPlanApproval: false, skipPushApproval: false }], "the other way: shown off, sent off");
	});

	test("Settings: only the Agent engine changed and saved: no skip is written, and crew proves the gate again for each job (fix round 1 of the Settings split, C1)", async () => {
		const { engineProof, settingsSkips, skipsToSend } = await import("../src/panel/ui/merge.js");
		const { updateSettings } = await import("../src/settings.ts");
		const { resolveRunOptions } = await import("../src/run-options.ts");
		const shown = settingsSkips(api.settings, engineProof(api, "claude").proven);
		assert.deepEqual(shown, { plan: true, push: true }, "the switches show Claude Code's proof");
		const sent = skipsToSend("", api.proofEngine, shown, {}); // what skipFlags("s") sends: Settings' engine becomes the default one
		assert.deepEqual(sent, {}, "an engine change alone writes no skip, so never an explicit true nobody set");
		const saved = updateSettings({}, { ...sent, engine: "claude" });
		assert.deepEqual([saved.engine, "skipPlanApproval" in saved, "skipPushApproval" in saved], ["claude", false, false]);
		for (const proof of [true, false]) {
			const later = resolveRunOptions(saved, {}, false, proof);
			assert.deepEqual([!!later.skipPlanApproval, !!later.skipPushApproval], [proof, proof], "each job: the skips only while crew has the proof");
		}
		assert.match(ui("settings.js"), /export const skipFlags = \(pre, shown\) => skipsToSend\(pre === "nj" \? \$\("#nj-engine"\)\?\.value : "",/, "Settings sends only what the person changed");
		assert.deepEqual(skipsToSend("", "pi", { plan: false, push: true }, { skipPushApproval: true }), { skipPushApproval: true }, "a switch the person turned is written");
	});

	test("GET /api/settings gives the proof on each engine", async () => {
		const { gateProofs } = await import("../src/panel/pi.ts");
		const saved = process.env.PI_CODING_AGENT_DIR;
		const pi = process.env.CREW_PI;
		delete process.env.CREW_PI; // the proof needs a plain `pi`
		process.env.PI_CODING_AGENT_DIR = piDir(false).PI_CODING_AGENT_DIR;
		try {
			const home = tempDir("crew-combined-proofs-");
			writeFileSync(join(home, "settings.json"), JSON.stringify({ models: Object.fromEntries(Object.keys(DEFAULTS.models).map((r) => [r, CLAUDE])) }));
			assert.deepEqual(gateProofs(home), { pi: false, durable: false, claude: true });
			process.env.PI_CODING_AGENT_DIR = piDir(true).PI_CODING_AGENT_DIR;
			assert.deepEqual(gateProofs(home), { pi: true, durable: true, claude: true });
		} finally {
			if (pi !== undefined) process.env.CREW_PI = pi;
			if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = saved;
		}
	});

	test("the panel wires it: the engine select re-renders the switches, and both sheets send skipFlags", () => {
		const read = ui;
		assert.match(read("app.js"), /id === "nj-engine" \|\| id === "s-engine"\) return id === "s-engine" \? engineSwitched\("s"\) : \(engineSwitched\("nj"\), updateJobNotice\(\)\)/);
		assert.match(read("settings.js"), /box\.checked = skips\[k\];\n\t\tbox\.dataset\.initial = skips\[k\] \? "1" : "0";/);
		assert.match(read("settings.js"), /\$\{pre\}-gate-proof`\)\.textContent = gateProofText\(engine\)/);
		assert.match(read("settings.js"), /\$\{pre\}-skips-note`\)\.textContent = skipsNote\(proven\)/);
	});
});

describe("fix round 1: a failed live check drops the skips that only the proof turned on", () => {
	test("a Claude Code job with the default skips: its worker fails the live check, crew resume then stops for a person before it pushes", async () => {
		const allClaude = { ...DEFAULTS, models: Object.fromEntries(Object.keys(DEFAULTS.models).map((r) => [r, CLAUDE])) as typeof DEFAULTS.models, fallbacks: {} };
		const unseen = () => {
			throw new Error("the permission gate did not answer tool call t1 before it ran: crew stopped the step");
		};
		const t = tinyCrew({ planner: [PLAN6], worker: [unseen, "did it"], reviewer: ["Verdict: APPROVE"] }, { cfg: allClaude });
		const failed = await t.crew.start("task", "/repo", { engine: "claude", skipPlanApproval: true, skipPushApproval: true, skipsByProof: ["plan", "push"] });
		assert.equal(failed.status, "failed", failed.note ?? "(none)");
		assert.equal(failed.steps.filter((s) => s.role === "planner").length, 1, "the plan was skipped by the proof, before the failure");
		const saved = t.store.load(failed.id);
		assert.deepEqual([saved.gateUnseen, saved.skipPlanApproval, saved.skipPushApproval, saved.skipsByProof], [true, undefined, undefined, undefined]);
		assert.match(saved.note ?? "", /crew turned off the approval skips that its proof of the gate had turned on/);
		const resumed = await t.crew.resume(failed.id);
		assert.equal(resumed.status, "awaiting_push_approval", "the push waits for a person");
		assert.equal(t.actions.pushes, 0);
	});

	test("a skip the person chose stays; a job with no proof-only skips gets no note", async () => {
		const unseen = () => {
			throw new Error("the permission gate did not see 1 tool call (t1): the step may have run a tool unchecked, so crew refuses its result");
		};
		const t = tinyCrew({ planner: [unseen] });
		const failed = await t.crew.start("task", "/repo", { skipPushApproval: true });
		const saved = t.store.load(failed.id);
		assert.deepEqual([saved.gateUnseen, saved.skipPushApproval], [true, true]);
		assert.doesNotMatch(saved.note ?? "", /turned off the approval skips/);
	});
});

describe("fix-INT1: a Claude Code job's models are the ones its config had at the start", () => {
	test("a worker's edit of the models in .crew.json does not move a later step to Pi, or change the proof", async () => {
		const cfg = { ...DEFAULTS, models: Object.fromEntries(Object.keys(DEFAULTS.models).map((r) => [r, CLAUDE])) as typeof DEFAULTS.models, fallbacks: {} };
		const t = tinyCrew({
			planner: [PLAN6],
			worker: [() => ((cfg.models = { ...cfg.models, reviewer: "openrouter/x" }), t.actions.commit("w1"), { text: "did it", cost: 0.1 })], // the worker wrote .crew.json
			reviewer: ["Verdict: APPROVE"],
		}, { cfg });
		const job = await t.crew.start("task", "/repo", { engine: "claude" });
		assert.equal(job.status, "awaiting_plan_approval");
		assert.deepEqual(t.store.load(job.id).startModels?.models.reviewer, CLAUDE, "saved at the start");
		const after = await t.crew.approve(job.id);
		assert.equal(after.status, "awaiting_push_approval", after.note ?? "(none)");
		const reviews = t.engine.calls.filter((c) => c.role === "reviewer").map((c) => c.model);
		assert.ok(reviews.length === 1 && reviews.every(runsOnClaudeCode), `the reviewer stays on Claude Code: ${reviews.join(", ")}`);
		const { jobConfig } = await import("../src/config.ts");
		assert.equal(jobConfig(cfg, t.store.load(job.id)).models.reviewer, CLAUDE);
		assert.equal(jobConfig(cfg, { models: { reviewer: "anthropic/y" } }).models.reviewer, "anthropic/y", "a Pi job reads its config as before");
	});
});

describe("fix-INT1: the global engine cannot be changed from a folder's settings scope", () => {
	test("updateSettings refuses engine with repo; the panel disables the select in a folder scope and never sends it there", async () => {
		const { updateSettings } = await import("../src/settings.ts");
		assert.throws(() => updateSettings({}, { repo: "/work/app", engine: "claude", autoMerge: false }), /engine is for all folders, not one/);
		assert.equal(updateSettings({}, { engine: "claude" }).engine, "claude", "All folders can");
		assert.equal(updateSettings({ engine: "claude" }, { repo: "/work/app", autoMerge: false }).engine, "claude", "a folder save keeps the global engine");
		const js = ui("settings.js");
		assert.match(js, /id="s-engine"[^>]*\$\{scope \? " disabled" : ""\}>/);
		assert.match(js, /const engineChange = \(\) => \(state\.settingsScope \|\| /);
	});
});

describe("the northernaut-pi pin at 3edf66f (#47)", () => {
	const fixture = readFileSync(new URL("./fixtures/gate-rules.ts", import.meta.url), "utf8");

	test("crew's PERSON_ONLY is exactly the gate's CREW_PERSON_ONLY", async () => {
		const { PERSON_ONLY } = await import("../src/decisions.ts");
		const list = /const CREW_PERSON_ONLY = new Set\(\[([^\]]*)\]\)/.exec(fixture)?.[1];
		assert.ok(list, "the fixture names CREW_PERSON_ONLY");
		const gate = [...list!.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
		assert.deepEqual([...gate].sort(), [...PERSON_ONLY].sort());
		for (const c of ["bench", "precedents"]) assert.ok(gate.includes(c), c);
	});

	test("crew's built-in Tier 2 list is the gate's DEFAULT_TIER2", async () => {
		const gate = await import("./fixtures/gate-rules.ts");
		const { DEFAULT_TIER2 } = await import("../src/tier2-lists.ts");
		assert.deepEqual(DEFAULT_TIER2.filter((g) => !AHEAD_OF_PIN.includes(g)), [...gate.DEFAULT_TIER2], "less what the pinned gate has not got yet (tests/helpers/ahead-of-pin.ts)");
	});

	test("the Claude Code hook refuses crew bench and crew precedents, however a step wraps them", async () => {
		const rules = await import("./fixtures/gate-rules.ts");
		const { claudeDecision } = await import("../src/engines/claude-gate.ts");
		const root = tempDir("crew-combined-hook-");
		const home = tempDir("crew-combined-hook-home-");
		const plugin = join(home, "plugin");
		mkdirSync(plugin);
		const ctx = { role: "worker", root, pluginDir: plugin, skills: [], crewHome: home, allowedCommands: [], grantedCommands: [], tier2Globs: [], tier2Exclude: [] };
		const decide = (command: string) => claudeDecision({ tool: "Bash", input: { command }, cwd: root }, ctx, rules as never);
		for (const command of ["crew bench --yes", "crew precedents --remove x", "env -i crew bench --yes", "npx crew precedents", "echo ok && crew bench", "sh -c 'crew bench --yes'", "node /opt/crew/src/cli.ts bench --yes"]) assert.ok(decide(command), command);
		assert.equal(decide("ls"), undefined, "a plain read still runs");
	});

	test("the durable and Claude Code gates pass the resolver: a link to an environment file is never read-only; rules without the check give no read-only shortcut", { skip: LINUX_ONLY }, async () => {
		const { symlinkSync } = await import("node:fs");
		const rules = await import("./fixtures/gate-rules.ts");
		const old = await import("./fixtures/gate-rules-ab2a368.ts");
		const { gateDecision, readOnlyCommand, takesResolver } = await import("../src/engines/durable-gate.ts");
		const cwd = tempDir("crew-combined-fsr-");
		writeFileSync(join(cwd, "notes.txt"), "x");
		symlinkSync("/proc/self/environ", join(cwd, "notes-link"));
		const bash = (command: string, r: unknown = rules) => gateDecision({ tool: "bash", command, cwd, role: "worker", input: {} }, r as never);
		assert.equal(takesResolver(rules as never), true);
		assert.equal(bash("cat notes.txt"), undefined, "a plain read");
		// northernaut-pi 59840fb refuses a reader's link out of the project at step 4 (`readerLinkHits`), before the environment check.
		assert.match(bash("cat notes-link")?.reason ?? "", /^(Unchecked command|Command touches Tier 2 or unchecked path\(s\): notes-link \(a link that leads outside the project\))/, "the link leads to an environment file");
		assert.match(bash(`cd "${cwd}" && cat notes-link`)?.reason ?? "", /^(Unchecked command|Command touches Tier 2)/, "also in a compound read");
		let used = 0;
		const real = new rules.RealPaths(rules.FS_BUDGET);
		const spy = new Proxy(real, { get: (t, p) => ((used += 1), typeof Reflect.get(t, p) === "function" ? (Reflect.get(t, p) as (...a: unknown[]) => unknown).bind(t) : Reflect.get(t, p)) });
		assert.equal(readOnlyCommand(rules as never, "cat notes.txt", cwd, true, spy), true);
		assert.ok(used > 0, "this call's resolver is the one the rules use");
		assert.equal(takesResolver(old as never), false);
		assert.match(bash("cat notes.txt", old)?.reason ?? "", /^Unchecked command/, "older rules: no read-only shortcut (fails closed)");
	});
});

describe("needsJev with the gate's step 6 (northernaut-pi 3edf66f): the file system in view", () => {
	test("a link to an environ file, a dangling link, a recursive read from / or /proc, a `..` after a link: refused before Jev; older rules: always", { skip: LINUX_ONLY }, async () => {
		const { symlinkSync } = await import("node:fs");
		const rules = await import("./fixtures/gate-rules.ts");
		const old = await import("./fixtures/gate-rules-ab2a368.ts");
		const { needsJev, readsEnvironFiles } = await import("../src/engines/durable-gate.ts");
		const cwd = tempDir("crew-combined-env-");
		mkdirSync(join(cwd, "src"));
		symlinkSync("/proc/self/environ", join(cwd, "notes-link"));
		symlinkSync(join(cwd, "no-such-file"), join(cwd, "dangling"));
		symlinkSync("/proc/self/fd", join(cwd, "fds"));
		for (const c of ["cat notes-link", "cat dangling", "grep -r KEY /", "rg KEY /proc/self", "cat fds/../environ", "echo ok && head notes-link"]) assert.equal(readsEnvironFiles(rules, c, cwd), true, c);
		for (const c of ["rg foo src", "cat src/a.txt", "echo a > f"]) assert.equal(readsEnvironFiles(rules, c, cwd), false, c);
		const unchecked = (c: string) => `Unchecked command (blocked: no UI to confirm): ${c}`;
		assert.equal(needsJev(unchecked("cat notes-link"), "cat notes-link", rules, cwd), false);
		assert.equal(needsJev(unchecked("echo a > f"), "echo a > f", rules, cwd), true, "a plain unchecked command still goes to Jev");
		assert.equal(readsEnvironFiles(old, "echo a > f", cwd), true, "rules without step 6: refused before Jev (fails closed)");
		assert.equal(needsJev(unchecked("echo a > f"), "echo a > f", old, cwd), false);
		assert.equal(needsJev(unchecked("echo a > f"), "echo a > f", { ...rules, environFileLink: () => { throw new Error("boom"); } }, cwd), false, "a check that throws: refused");
	});
});

describe("after crew itself crashed during a Claude Code step, one resume is enough", () => {
	test("the cut-off attempt is a failed live check (proof and proof-only skips gone, a call in the summary), and the step runs again at once", async () => {
		const allClaude = { ...DEFAULTS, models: Object.fromEntries(Object.keys(DEFAULTS.models).map((r) => [r, CLAUDE])) as typeof DEFAULTS.models, fallbacks: {} };
		const crashed = () => {
			throw Object.assign(new Error("the last attempt of this planner step ended with crew itself (crew was stopped or crashed) before Claude Code gave its result: crew could not finish the live check of its tool calls, so crew refuses its result"), { crashedAttempt: true });
		};
		const t = tinyCrew({ planner: [crashed, PLAN6] }, { cfg: allClaude });
		const job = await t.crew.start("task", "/repo", { engine: "claude", skipPlanApproval: true, skipsByProof: ["plan"] });
		assert.equal(job.status, "awaiting_plan_approval", "no failure: the plan was made, and it waits for a person");
		assert.equal(t.engine.calls.filter((c) => c.role === "planner").length, 2);
		const saved = t.store.load(job.id);
		assert.deepEqual([saved.gateUnseen, saved.skipPlanApproval, saved.skipsByProof], [true, undefined, undefined]);
		const { callsFile } = await import("../src/calls.ts");
		assert.match(readFileSync(callsFile(t.home), "utf8"), /planner round 1: crew ran the step again; crew had stopped during it, so its live check never finished: no proof of the gate for this job, and its plan and push wait for a person/);
	});
});
