import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, type CrewConfig } from "../src/config.ts";
import { Crew } from "../src/flow.ts";
import { STEP_VARS } from "../src/step-guard.ts";
import { Store } from "../src/store.ts";
import type { Actions, Engine, StepRequest, StepResult } from "../src/types.ts";
import { FakeDocker } from "./fake-docker.ts";

/** A plan in the planner skill's template (#184, #231): crew reads it, so the plan-shape check asks the planner nothing more. */
export const PLAN6 = [
	"## Plan: t",
	"| # | Step | Files | Test | Tier | Done when |",
	"|---|------|-------|------|------|-----------|",
	"| 1 | test | tests/a.test.ts | a fails | 1 | a test fails first |",
	"| 2 | fix | src/a.ts | a passes | 1 | a test passes |",
	"",
	"Tier 2 steps: none",
	"Out of scope: none",
	"Verify: npm test",
].join("\n");

/** A small fake of git and GitHub for the budget and fallback tests: one branch, a worker commits, a push lands. */
export class TinyActions implements Actions {
	branch = "";
	sha = "base";
	history = ["base"];
	remote?: string;
	pushes = 0;
	async prepareBranch(_repo: string, branch: string) {
		this.branch = branch;
	}
	async prepareWorktree(_repo: string, branch: string) {
		this.branch = branch;
		return `/worktrees/${branch.replaceAll("/", "-")}`;
	}
	async removeWorktree() {}
	commit(sha: string) {
		this.history.push(sha);
		this.sha = sha;
	}
	async head() {
		return { branch: this.branch, sha: this.sha };
	}
	async isAncestor(_repo: string, older: string, newer: string) {
		return this.history.indexOf(older) >= 0 && this.history.indexOf(older) <= this.history.indexOf(newer);
	}
	async uncommitted() {
		return [];
	}
	async commitAll() {
		return false;
	}
	async changedFiles() {
		return ["src/a.ts"];
	}
	async remoteSha(_repo: string, branch: string) {
		return branch === this.branch ? this.remote : "m1";
	}
	async push(_repo: string, _branch: string, sha: string) {
		this.pushes++;
		this.remote = sha;
	}
	async findPr() {
		return undefined;
	}
	async createPr() {
		return "https://github.com/x/y/pull/1";
	}
	async findIssue(_repo?: string, _title?: string): Promise<string | undefined> {
		return undefined;
	}
	async createIssue() {
		return "https://github.com/x/y/issues/1";
	}
}

/** A reply, or a function of the request that answers or throws (a model error, a gate block). */
export type Reply = string | ((req: StepRequest) => StepResult | Promise<StepResult>);

/** Answers each role from a queue; a worker step commits. `cost`: what each plain reply spent. */
export class ScriptEngine implements Engine {
	calls: StepRequest[] = [];
	actions?: TinyActions;
	cost = 0.1;
	private readonly replies: Record<string, Reply[]>;
	constructor(replies: Record<string, Reply[]>) {
		this.replies = replies;
	}
	async runStep(req: StepRequest): Promise<StepResult> {
		this.calls.push(req);
		const next = this.replies[req.role]?.shift() ?? "";
		if (typeof next === "function") return next(req);
		if (req.role === "worker" && this.actions) this.actions.commit(`sha${this.calls.length}`);
		return { text: next, cost: this.cost };
	}
}

/** A crew with its own home (so its spend is only its own jobs), optional settings.json and config. */
export function tinyCrew(replies: Record<string, Reply[]>, o: { settings?: object; cfg?: CrewConfig; home?: string } = {}) {
	const home = o.home ?? mkdtempSync(join(tmpdir(), "crew-tiny-"));
	if (o.settings) writeFileSync(join(home, "settings.json"), JSON.stringify(o.settings));
	const engine = new ScriptEngine(replies);
	const actions = new TinyActions();
	engine.actions = actions;
	const store = new Store(home);
	return { home, store, engine, actions, crew: new Crew(store, engine, actions, () => o.cfg ?? DEFAULTS, undefined, new FakeDocker()) };
}

/** This process's environment as a person's shell has it: none of the variables that mark a crew step (src/step-guard.ts). */
export const personEnv = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(process.env).filter(([k]) => !STEP_VARS.includes(k)));
