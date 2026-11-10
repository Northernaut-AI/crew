import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { envReaderFor, layersRulesProblem, precedentsFor, readsEnvAny, recordDecisions } from "../src/decisions.ts";
import { checkHealth } from "../src/panel/health.ts";
import { pathToFileURL } from "node:url";
import { judgeRefusal } from "../src/flow-judge.ts";
import { gateRulesRepo } from "../src/gate-proof.ts";
import type { Job } from "../src/types.ts";
import { fakePiRepo, fixtureEnv, makeJob } from "./fake-job.ts";
import * as fixtureRules from "./fixtures/gate-rules.ts";

describe("#217: the judge and the precedents ask the gate's environment readers too", () => {
	const piRepoWithExtraReader = () => fakePiRepo("ls config");

	test("an environment reader only the gate knows is never granted by the judge nor replayed as a precedent", async () => {
		const env = await envReaderFor(mkdtempSync(join(tmpdir(), "crew-cwd-")), piRepoWithExtraReader());
		assert.equal(env("ls config"), true);
		assert.equal(env("npm test"), false);
		assert.equal(readsEnvAny("ls config", fixtureRules, "/r"), false, "the fixture's own readers do not know it");
		const job = { id: "j1", repo: "/r", task: "t", steps: [], repoCommands: ["ls config"] } as unknown as Job;
		assert.equal(judgeRefusal(job, { command: "ls config", reason: "Unchecked command" }, mkdtempSync(join(tmpdir(), "crew-h-")), fixtureEnv), undefined, "without the gate's extra reader the judge could grant it");
		assert.match(judgeRefusal(job, { command: "ls config", reason: "Unchecked command" }, mkdtempSync(join(tmpdir(), "crew-h-")), env) ?? "", /reads the environment/);
		const home = mkdtempSync(join(tmpdir(), "crew-prec-"));
		recordDecisions(home, { id: "j0", repo: "/r" }, ["ls config", "npm test"], "granted", "person");
		assert.deepEqual(precedentsFor(home, { repo: "/r" }, fixtureEnv).granted.sort(), ["ls config", "npm test"], "without it, the precedent would replay");
		assert.deepEqual(precedentsFor(home, { repo: "/r" }, env).granted, ["npm test"]);
	});

	test("in a job: the judge may not grant it, and the worker's step gets no precedent for it (CREW_PI_REPO's rules)", async (t) => {
		const was = process.env.CREW_PI_REPO;
		process.env.CREW_PI_REPO = piRepoWithExtraReader();
		t.after(() => (was === undefined ? delete process.env.CREW_PI_REPO : (process.env.CREW_PI_REPO = was)));
		const m = makeJob({ rounds: [{ edit: true, asks: [{ command: "ls config", reason: "Jev: possibly destructive (10%)", jev: 0.1 }] }], start: { skipPlanApproval: true } });
		recordDecisions(m.home, { id: "j0", repo: "/repo" }, ["ls config", "npm test"], "granted", "person");
		const job = await m.run();
		assert.equal(job.status, "needs_human");
		assert.deepEqual(job.steps.find((s) => s.role === "worker")?.precedents, ["npm test"]);
		assert.match(job.answers?.find((a) => a.kind === "judge")?.text ?? "", /may not grant: ls config: it reads the environment/);
	});

	test("a normal install, no CREW_PI_REPO: crew reads the rules of the gate package Pi installed, so the judge and the precedents work", async (t) => {
		const was = { repo: process.env.CREW_PI_REPO, pi: process.env.PI_CODING_AGENT_DIR };
		const pi = mkdtempSync(join(tmpdir(), "crew-pi-home-"));
		writeFileSync(join(pi, "settings.json"), JSON.stringify({ packages: ["git:github.com/Northernaut-AI/northernaut-pi"] }));
		fakePiRepo("ls config", join(pi, "git", "github.com", "Northernaut-AI", "northernaut-pi"));
		delete process.env.CREW_PI_REPO;
		process.env.PI_CODING_AGENT_DIR = pi;
		t.after(() => {
			for (const [k, v] of [["CREW_PI_REPO", was.repo], ["PI_CODING_AGENT_DIR", was.pi]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
		});
		assert.equal(gateRulesRepo(), resolve(pi, "git", "github.com", "Northernaut-AI", "northernaut-pi"));
		const env = await envReaderFor(mkdtempSync(join(tmpdir(), "crew-cwd-")));
		assert.equal(env("npm test"), false, "rules loaded: not every command is a reader");
		assert.equal(env("ls config"), true, "the installed package's own reader");
		const job = { id: "j1", repo: "/r", task: "t", steps: [], repoCommands: ["npm run lint"] } as unknown as Job;
		assert.equal(judgeRefusal(job, { command: "npm run lint", reason: "Unchecked command" }, mkdtempSync(join(tmpdir(), "crew-h-")), env), undefined, "the judge may grant");
		const m = makeJob({ rounds: [{ edit: true, asks: [{ command: "ls config", reason: "Jev: possibly destructive (10%)", jev: 0.1 }] }], start: { skipPlanApproval: true } });
		recordDecisions(m.home, { id: "j0", repo: "/repo" }, ["npm test", "ls config"], "granted", "person");
		const parked = await m.run();
		assert.deepEqual(parked.steps.find((s) => s.role === "worker")?.precedents, ["npm test"], "the precedent replays; the installed reader keeps ls config out");
		process.env.PI_CODING_AGENT_DIR = join(pi, "nowhere");
		assert.notEqual(gateRulesRepo(), resolve(pi, "git", "github.com", "Northernaut-AI", "northernaut-pi"), "no install there: ~/dev/northernaut-pi last");
	});

	test("the fake checkout imports the fixture by a file URL: a bare Windows path is no import specifier", async () => {
		const { readFileSync } = await import("node:fs");
		const { pathToFileURL } = await import("node:url");
		assert.match(readFileSync(join(fakePiRepo(), "extensions", "lib", "gate-rules.ts"), "utf8"), /^export \* from "file:\/\/\//);
		assert.equal(new URL("C:\\Users\\F K\\gate-rules.ts").protocol, "c:", "what a bare win32 path would be read as");
		assert.equal(pathToFileURL("C:\\Users\\F K\\gate-rules.ts", { windows: true }).href, "file:///C:/Users/F%20K/gate-rules.ts", "what the fake writes on Windows");
	});

	test("the on-disk check (readsEnvironFiles): a link to an environment file is a reader; with no rules that load, every command is one", { skip: process.platform === "linux" ? false : "Linux only: it links to /proc/self/environ" }, async () => {
		const cwd = mkdtempSync(join(tmpdir(), "crew-cwd-"));
		symlinkSync("/proc/self/environ", join(cwd, "notes.txt"));
		const env = await envReaderFor(cwd, piRepoWithExtraReader());
		assert.equal(env("cat notes.txt"), true);
		assert.equal(readsEnvAny("cat notes.txt", fixtureRules, cwd), true);
		const none = await envReaderFor(cwd, join(tmpdir(), "no-such-pi"));
		for (const c of ["cat notes.txt", "npm test", "git status"]) assert.equal(none(c), true, `no rules: every command counts as a reader, so nothing is granted or replayed (${c})`);
	});
});

describe("review N2: rules too old for the layers are reported, not silent", () => {
	/** A checkout whose gate rules are the ab2a368 fixture: the gate contract, none of what the layers need. */
	function oldPiRepo(): string {
		const dir = mkdtempSync(join(tmpdir(), "crew-old-pi-"));
		mkdirSync(join(dir, "extensions", "lib"), { recursive: true });
		writeFileSync(join(dir, "extensions", "lib", "gate-rules.ts"), `export * from ${JSON.stringify(pathToFileURL(resolve(import.meta.dirname, "fixtures", "gate-rules-ab2a368.ts")).href)};\n`);
		return dir;
	}

	test("layersRulesProblem: none for 3d637f0 rules; plain words for older or missing ones", async () => {
		assert.equal(await layersRulesProblem(fakePiRepo()), undefined);
		const old = oldPiRepo();
		assert.match((await layersRulesProblem(old)) ?? "", new RegExp(`^your northernaut-pi \\(${old.replaceAll("\\", "\\\\")}\\) is older than crew needs \\(3d637f0: no .*printsEnvironment.*\\); crew asks you for every command it cannot check and refuses every read, grep, find and ls tool call \\(Read, Grep and Glob on Claude Code\\); update it with \`pi update\``));
		assert.match((await layersRulesProblem(join(tmpdir(), "no-such-pi"))) ?? "", /^crew found no northernaut-pi gate rules at .*; crew asks you for every command it cannot check/);
		const env = await envReaderFor(mkdtempSync(join(tmpdir(), "crew-cwd-")), old);
		assert.equal(env("npm test"), true, "the behaviour stays fail-closed");
	});

	test("the panel's System health check says so", async () => {
		const home = mkdtempSync(join(tmpdir(), "crew-health-"));
		const exec = async () => ({ code: 0, out: "pi 1.4.0", err: "" });
		const checks = await checkHealth({ home, piDir: join(home, "pi"), exec, env: { CREW_PI: "pi" }, piRepo: join(home, "no-pi"), layersRepo: oldPiRepo() });
		const layers = checks.find((c) => c.id === "layers");
		assert.equal(layers?.status, "warn");
		assert.match(layers?.detail ?? "", /older than crew needs/);
		const fresh = await checkHealth({ home, piDir: join(home, "pi"), exec, env: { CREW_PI: "pi" }, piRepo: join(home, "no-pi"), layersRepo: fakePiRepo() });
		assert.equal(fresh.find((c) => c.id === "layers")?.status, "ok");
	});
});
