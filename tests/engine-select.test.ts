import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { personEnv, PLAN6 } from "./fake-crew.ts";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterEach, describe, test } from "node:test";
import { PiEngine } from "../src/engine.ts";
import { createEngine, engineKind, jobEngine } from "../src/engines/select.ts";
import { Crew } from "../src/flow.ts";
import { Store } from "../src/store.ts";
import { FakeDocker } from "./fake-docker.ts";
import { ScriptEngine, TinyActions } from "./fake-crew.ts";
import { CI_DROP_ENV, parseCiArgs } from "../src/ci.ts";
import { partsFor } from "../src/cli.ts";
import { newJob } from "../src/flow-new-job.ts";
import { DEFAULTS } from "../src/config.ts";
import { assertSandboxEngine } from "../src/sandbox.ts";
import { checkClaudeSettings, checkSettings, readSettings, resolveRunOptions, saveSettings, updateSettings } from "../src/settings.ts";

const root = resolve(import.meta.dirname, "..");
const saved = process.env.CREW_ENGINE;
afterEach(() => {
	if (saved === undefined) delete process.env.CREW_ENGINE;
	else process.env.CREW_ENGINE = saved;
});

describe("createEngine", () => {
	test("default and CREW_ENGINE=pi give PiEngine", async () => {
		delete process.env.CREW_ENGINE;
		assert.ok((await createEngine({ ci: false })) instanceof PiEngine);
		process.env.CREW_ENGINE = "pi";
		assert.ok((await createEngine({ ci: true, dropEnv: ["X"] })) instanceof PiEngine);
	});

	test("unknown value throws", async () => {
		process.env.CREW_ENGINE = "nope";
		await assert.rejects(createEngine({ ci: false }), /unknown CREW_ENGINE: nope/);
	});

	test("durable with --ci throws", async () => {
		process.env.CREW_ENGINE = "durable";
		await assert.rejects(createEngine({ ci: true }), /CREW_ENGINE=durable is not allowed with --ci/);
	});

	test("a job's saved engine wins over CREW_ENGINE; one this crew does not know is refused; a job saved before follows CREW_ENGINE (#194)", async () => {
		process.env.CREW_ENGINE = "durable";
		assert.ok((await createEngine({ ci: false, job: { id: "j1", engine: "pi" } })) instanceof PiEngine, "approve or resume of a pi job stays on pi");
		process.env.CREW_ENGINE = "pi";
		await assert.rejects(createEngine({ ci: true, job: { id: "j1", engine: "durable" } }), /CREW_ENGINE=durable is not allowed with --ci/, "a durable job never moves to pi");
		await assert.rejects(createEngine({ ci: false, job: { id: "j1", engine: "warp" as never } }), /job j1 was started on engine "warp", which this crew cannot run/);
		assert.ok((await createEngine({ ci: false, job: { id: "j1" } })) instanceof PiEngine);
	});

	test("claude: a router, refused with --ci, with crew-plain, for crew improve and for a sandbox job (#172)", async () => {
		process.env.CREW_ENGINE = "claude";
		const e = await createEngine({ ci: false });
		assert.equal(e.constructor.name, "RouterEngine");
		assert.throws(() => assertSandboxEngine(e), /RouterEngine does not support the sandbox yet/, "a sandbox job fails before a container starts");
		await assert.rejects(createEngine({ ci: true }), /CREW_ENGINE=claude is not allowed with --ci/);
		await assert.rejects(createEngine({ ci: false, improve: true }), /crew improve does not run on CREW_ENGINE=claude/);
		const plain = process.env.CREW_PI_NO_EXTENSIONS;
		process.env.CREW_PI_NO_EXTENSIONS = "1";
		try {
			await assert.rejects(createEngine({ ci: false }), /does not run with crew-plain \(CREW_PI_NO_EXTENSIONS=1\)/);
		} finally {
			if (plain === undefined) delete process.env.CREW_PI_NO_EXTENSIONS;
			else process.env.CREW_PI_NO_EXTENSIONS = plain;
		}
		process.env.CREW_ENGINE = "pi";
		assert.equal((await createEngine({ ci: false, job: { id: "j1", engine: "claude" } })).constructor.name, "RouterEngine", "job.engine wins over CREW_ENGINE");
		process.env.CREW_ENGINE = "claude";
		assert.ok((await createEngine({ ci: false, job: { id: "j1", engine: "pi" } })) instanceof PiEngine, "and the other way round");
	});

	test("#195: settings.json engine, --engine flag, and precedence (job.engine > --engine > CREW_ENGINE > settings.json > pi)", async (t) => {
		const home = mkdtempSync(join(tmpdir(), "crew-eng-home-"));
		t.after(() => rmSync(home, { recursive: true, force: true }));
		delete process.env.CREW_ENGINE;
		saveSettings(home, updateSettings({}, { engine: "claude" }));
		assert.deepEqual(readSettings(home), { engine: "claude" });
		assert.equal((await createEngine({ ci: false, home })).constructor.name, "RouterEngine", "settings.json engine: claude");
		assert.ok((await createEngine({ ci: false, home, engine: "pi" })) instanceof PiEngine, "--engine pi beats settings.json");
		assert.ok((await createEngine({ ci: true, home })) instanceof PiEngine, "--ci ignores settings.json engine");
		assert.ok((await createEngine({ ci: false, improve: true, home })) instanceof PiEngine, "crew improve ignores settings.json engine");
		process.env.CREW_ENGINE = "pi";
		assert.ok((await createEngine({ ci: false, home })) instanceof PiEngine, "CREW_ENGINE beats settings.json");
		assert.equal((await createEngine({ ci: false, home, engine: "claude" })).constructor.name, "RouterEngine", "--engine claude beats CREW_ENGINE=pi");
		assert.ok((await createEngine({ ci: false, home, engine: "claude", job: { id: "j1", engine: "pi" } })) instanceof PiEngine, "job.engine beats --engine and settings.json");
		delete process.env.CREW_ENGINE;
		assert.equal(newJob("t", "/r", DEFAULTS, {}, home).engine, "claude", "newJob saves settings.json engine");
		assert.equal(newJob("t", "/r", DEFAULTS, { engine: "pi" }, home).engine, "pi", "newJob saves --engine override");
		assert.equal(newJob("t", "/r", DEFAULTS, { ci: {} }, home).engine, "pi", "CI job ignores settings.json engine");
		assert.equal(engineKind({}, "claude"), "claude");
		assert.ok((await createEngine({ ci: false, home, job: { id: "old" } })) instanceof PiEngine, "a job saved before #194 follows CREW_ENGINE, never settings.json");
		assert.throws(() => newJob("t", "/r", { ...DEFAULTS, sandbox: { image: "node:24", network: "none" } }, {}, home), /Claude Code engine does not support the sandbox/, "refused when the job is created");
		assert.equal(newJob("t", "/r", { ...DEFAULTS, sandbox: { image: "node:24", network: "none" } }, { engine: "pi" }, home).engine, "pi");
		saveSettings(home, updateSettings(readSettings(home), { engine: "pi" }));
		assert.deepEqual(readSettings(home), {}, "saving pi removes the key from settings.json");
	});

	test("#195: a job keeps its engine through a board or list run: a settings change moves no job, and a new job starts on the new engine", async (t) => {
		const home = mkdtempSync(join(tmpdir(), "crew-job-engine-"));
		t.after(() => rmSync(home, { recursive: true, force: true }));
		delete process.env.CREW_ENGINE;
		const replies = () => ({ planner: [PLAN6], worker: ["W"], reviewer: ["Verdict: APPROVE"] });
		const engines = { pi: new ScriptEngine(replies()), claude: new ScriptEngine(replies()) };
		const actions = new TinyActions();
		engines.pi.actions = engines.claude.actions = actions;
		const made: string[] = [];
		// One Crew for the whole run, as `crew board` and list runs have: each step gets its job's own engine.
		const crew = new Crew(new Store(home), async (job) => (made.push(`${job.task}:${job.engine}`), engines[job.engine === "claude" ? "claude" : "pi"]), actions, () => DEFAULTS, undefined, new FakeDocker());
		const old = await crew.start("old", "/repo");
		assert.equal(old.engine, "pi");
		writeFileSync(join(home, "settings.json"), JSON.stringify({ engine: "claude" })); // the person picks Claude Code in the panel mid-run
		const fresh = await crew.start("new", "/repo");
		assert.equal(fresh.engine, "claude");
		assert.deepEqual(engines.claude.calls.map((c) => c.role), ["planner"], "the new job from its first step");
		const done = await crew.approve(old.id); // as a resume or a list run's follow-up does
		assert.equal(done.engine, "pi");
		assert.deepEqual(engines.pi.calls.map((c) => c.role).slice(0, 2), ["planner", "worker"], `the old job stays on its engine (${done.status}: ${done.note ?? ""})`);
		assert.deepEqual(engines.claude.calls.map((c) => c.role), ["planner"], "and none of its steps ran on the new one");
		assert.ok(made.every((m) => m === "old:pi" || m === "new:claude"), made.join(", "));
		// The CLI's engine for such a Crew: from what the job saved, at each use.
		const engineOf = jobEngine(home, (job) => partsFor(job).dropEnv);
		assert.ok((await engineOf({ id: "a", engine: "pi" })) instanceof PiEngine, "settings say claude; the job says pi");
		assert.equal((await engineOf({ id: "b", engine: "claude" })).constructor.name, "RouterEngine");
		assert.ok((await engineOf({ id: "c" })) instanceof PiEngine, "a job with no saved engine: CREW_ENGINE (unset), not settings.json");
		assert.equal(engineOf({ id: "a", engine: "pi" }), engineOf({ id: "a", engine: "pi" }), "one engine per job for this Crew");
		// A CI job: --ci's rules and CI_DROP_ENV, as crewFor gives it (the field is private: read here only to see what the step gets).
		const ci = await engineOf({ id: "d", engine: "pi", ci: { tests: {}, tier2Globs: [] } });
		assert.deepEqual((ci as unknown as { dropEnv: string[] }).dropEnv, CI_DROP_ENV);
		assert.deepEqual(((await engineOf({ id: "e", engine: "pi" })) as unknown as { dropEnv: string[] }).dropEnv, [], "a local job drops nothing more");
		await assert.rejects(engineOf({ id: "f", engine: "claude", ci: { tests: {}, tier2Globs: [] } }), /not allowed with --ci/);
	});

	test("#195: checkSettings, checkClaudeSettings and resolveRunOptions for engine and claude.pluginDirs / claude.skillDirs", () => {
		const p1 = resolve("/opt/plugins/one");
		const s1 = resolve("/opt/skills/two");
		assert.deepEqual(checkSettings({ engine: "claude", claude: { pluginDirs: [`${p1}/`], skillDirs: [s1] } }), {
			engine: "claude",
			claude: { pluginDirs: [p1], skillDirs: [s1] },
		});
		assert.deepEqual(checkClaudeSettings({ pluginDirs: [], skillDirs: [] }), { pluginDirs: [], skillDirs: [] });
		for (const bad of [
			{ engine: "durable" },
			{ engine: 1 },
			{ claude: "x" },
			{ claude: { enabledPlugins: { x: true } } },
			{ claude: { pluginDirs: ["relative/path"] } },
			{ claude: { pluginDirs: [" /opt/plugins/one "] } },
			{ claude: { pluginDirs: ["/opt/a/../b"] } },
			{ claude: { skillDirs: ['/opt/"bad"'] } },
			{ claude: { pluginDirs: [p1, `${p1}/`] } },
		]) {
			assert.throws(() => checkSettings(bad), /(engine|claude)/, JSON.stringify(bad));
		}
		// #195: the allowlist names namespaced skills only; no folder is or holds ~/.claude.
		assert.deepEqual(checkClaudeSettings({ skills: ["my-plugin:helper", "user:solo"] }), { skills: ["my-plugin:helper", "user:solo"] });
		assert.throws(() => checkClaudeSettings({ skills: ["helper"] }), /claude\.skills: "helper" is a bare name, which a repo's own skill could take the place of: write <plugin>:helper .* or user:helper/);
		for (const [bad, why] of [[["a:b:c"], /must be <plugin>:<skill> or user:<skill>/], [["a.b:c"], /must be <plugin>:<skill>/], [[1], /must be <plugin>:<skill>/], [["crew-roles:planner"], /crew's own plugin/], [["user:x", "user:x"], /names user:x twice/], ["user:x", /must be a list/]] as const) {
			assert.throws(() => checkClaudeSettings({ skills: bad }), why, JSON.stringify(bad));
		}
		const someone = resolve("/home/someone");
		for (const d of [join(someone, ".claude"), `${join(someone, ".claude")}/`, someone, resolve("/")]) {
			assert.throws(() => checkClaudeSettings({ skillDirs: [d] }, process.platform, someone), /is or holds .*\.claude, where your Claude Code login is/, d);
			assert.throws(() => checkClaudeSettings({ pluginDirs: [d] }, process.platform, someone), /is or holds/, d);
		}
		assert.deepEqual(checkClaudeSettings({ skillDirs: [join(someone, ".claude", "skills")] }, process.platform, someone), { skillDirs: [join(someone, ".claude", "skills")] }, "a folder inside it is fine");
		assert.throws(() => checkSettings({ claude: { skillDirs: ["~/.claude"] } }), /must be a safe absolute local path/, "~ is not expanded");
		assert.throws(() => checkSettings({ claude: { skillDirs: [join(homedir(), ".claude")] } }), /is or holds/, "your own home by default (a path check only, nothing is read)");
		assert.equal(resolveRunOptions({ engine: "claude" }, {}, false).engine, undefined, "newJob reads settings.json itself, after CREW_ENGINE");
		assert.equal(resolveRunOptions({ engine: "claude" }, { engine: "pi" }, false).engine, "pi");
		assert.throws(() => resolveRunOptions({}, { engine: "claude" }, true), /does not run with crew-plain/);
		assert.throws(() => resolveRunOptions({ engine: "claude" }, {}, true), /does not run with crew-plain/);
		process.env.CREW_ENGINE = "pi";
		assert.doesNotThrow(() => resolveRunOptions({ engine: "claude" }, {}, true), "CREW_ENGINE=pi beats settings.json, as documented");
		process.env.CREW_ENGINE = "claude";
		assert.throws(() => resolveRunOptions({}, {}, true), /does not run with crew-plain/, "CREW_ENGINE=claude with crew-plain");
		delete process.env.CREW_ENGINE;
		assert.throws(() => parseCiArgs(["--ci", "task", "--engine", "claude"]), /--engine is for local jobs/);
	});

	test("durable loads the engine on demand", async (t) => {
		process.env.CREW_ENGINE = "durable";
		const e = await createEngine({ ci: false }).catch((err) => {
			if (process.env.CREW_E2E_REQUIRED === "1" || existsSync(join(root, "node_modules", "@earendil-works", "pi-durable"))) throw err;
			return undefined;
		});
		if (!e) return t.skip("Pi Durable packages not installed (npm ci)");
		assert.equal(e.constructor.name, "DurableEngine");
	});
});

/** True when TypeScript source loads an @earendil-works package at run time (type-only imports and comments do not count). */
function importsPiPackage(source: string): boolean {
	const code = source
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/(^|[^:"'`])\/\/.*$/gm, "$1")
		.split("\n")
		.filter((l) => !/^\s*(import|export)\s+type\b/.test(l))
		.join("\n");
	return /\b(from|import)\s*\(?\s*["'`]@earendil-works\//.test(code) || /\brequire\s*\(\s*["'`]@earendil-works\//.test(code);
}

describe("dependency fence", () => {
	test("the fence matcher sees every import form and ignores types and comments", () => {
		for (const s of [`import { x } from "@earendil-works/pi-ai";`, `import x from '@earendil-works/pi-ai';`, "const m = await import(`@earendil-works/pi-ai`);", `import "@earendil-works/pi-durable";`, `export { y } from "@earendil-works/pi-ai";`, `const r = require("@earendil-works/pi-ai");`]) {
			assert.ok(importsPiPackage(s), s);
		}
		for (const s of [`import type { Models } from "@earendil-works/pi-ai";`, `// import "@earendil-works/pi-ai";`, `/* import x from "@earendil-works/pi-ai"; */`, `const note = "see @earendil-works/pi-ai docs";`]) {
			assert.ok(!importsPiPackage(s), s);
		}
	});

	test("only src/engines/durable.ts imports @earendil-works packages, and src/engines/jev.ts on first use (#205)", () => {
		const files = (readdirSync(join(root, "src"), { recursive: true }) as string[]).filter((f) => f.endsWith(".ts"));
		const allowed = ["engines/durable.ts", "engines/jev.ts"];
		const bad = files.filter((f) => !allowed.includes(f.split(sep).join("/"))).filter((f) => importsPiPackage(readFileSync(join(root, "src", f), "utf8")));
		assert.deepEqual(bad, []);
		// jev.ts loads with the Claude Code engine and the panel: pi-ai only through import(), when a step first asks Jev.
		assert.doesNotMatch(readFileSync(join(root, "src", "engines", "jev.ts"), "utf8").replace(/^\s*import\s+type\b.*$/gm, ""), /\bfrom\s*["'`]@earendil-works\//);
	});

	test("CLI starts without node_modules; a bad CREW_ENGINE fails only commands that need the engine", (t) => {
		const tmp = mkdtempSync(join(tmpdir(), "crew-nomod-"));
		const home = mkdtempSync(join(tmpdir(), "crew-home-"));
		t.after(() => {
			rmSync(tmp, { recursive: true, force: true });
			rmSync(home, { recursive: true, force: true });
		});
		cpSync(join(root, "src"), join(tmp, "src"), { recursive: true });
		cpSync(join(root, "package.json"), join(tmp, "package.json"));
		const cli = (engine: string, ...args: string[]) =>
			spawnSync(process.execPath, [join(tmp, "src", "cli.ts"), ...args], { cwd: tmp, env: { ...personEnv(), CREW_HOME: home, CREW_ENGINE: engine }, encoding: "utf8" });
		const ok = cli("", "status");
		assert.equal(ok.status, 0, ok.stderr);
		const status = cli("bogus", "status");
		assert.equal(status.status, 0, status.stderr);
		const run = cli("bogus", "run", "x", "--repo", tmp);
		assert.notEqual(run.status, 0);
		assert.match(run.stderr, /unknown CREW_ENGINE: bogus/);
		// #194: resume takes the job's saved engine, not CREW_ENGINE.
		mkdirSync(join(home, "jobs"), { recursive: true });
		const job = { id: "j202611070000abcd", task: "t", repo: tmp, branch: "crew/x", status: "failed", resumeFrom: "planning", round: 1, steps: [], costTotal: 0, costCap: 5, createdAt: "", updatedAt: "", engine: "warp" };
		writeFileSync(join(home, "jobs", `${job.id}.json`), JSON.stringify(job));
		const resume = cli("pi", "resume", job.id);
		assert.notEqual(resume.status, 0);
		assert.match(resume.stderr, /job j202611070000abcd was started on engine "warp", which this crew cannot run/);
	});
});
