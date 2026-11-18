import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { checkModelSetting, type CrewConfig, DEFAULTS, layerModels, loadConfig, validateConfig, withJobModels } from "../src/config.ts";
import { parsePiJson, type StepError } from "../src/engine.ts";
import { Crew } from "../src/flow.ts";
import { FALLBACK_PATTERNS, fallbackNotes, fallbackReason } from "../src/flow-fallback.ts";
import { askToStop } from "../src/job-lock.ts";
import { RESUME_PROMPT } from "../src/prompts.ts";
import { checkSettings, updateSettings } from "../src/settings.ts";
import { Store } from "../src/store.ts";
import type { StepRequest } from "../src/types.ts";
import { collectModels, fallbackNotes as uiFallbackNotes, modelRows } from "../src/panel/ui/models.js";
import { FakeDocker } from "./fake-docker.ts";
import { type Reply, tinyCrew, PLAN6 } from "./fake-crew.ts";
import { tempDir } from "./helpers/temp.ts";

/** What PiEngine throws when Pi ends a run on a provider error: stopReason "error" and the provider's errorMessage (#117). */
const modelError = (message: string, cost = 0): StepError => Object.assign(new Error(`pi run did not finish cleanly (stopReason error: ${message})`), { stopReason: "error", modelError: message, ...(cost ? { cost } : {}) });
const throws = (e: Error): Reply => () => {
	throw e;
};
/** A worker reply that commits, as a real worker round does. */
const works = (m: ReturnType<typeof tinyCrew>, text = "W"): Reply => () => (m.actions.commit(`w${m.engine.calls.length}`), { text, cost: 0.1 });
const withFallbacks = (fallbacks: CrewConfig["fallbacks"]): CrewConfig => validateConfig({ ...DEFAULTS, fallbacks });

describe("which errors fall back (#117): one pattern list, a test per pattern", () => {
	const cases: [string, string][] = [
		["quota", "429 You exceeded your current quota, please check your plan and billing details."],
		["quota", "RESOURCE_EXHAUSTED: generate_content requests per day"],
		["credit or billing", '400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."}}'],
		["rate limit", '429 {"type":"error","error":{"type":"rate_limit_error","message":"Number of request tokens has exceeded your per-minute rate limit"}}'],
		["model not found", '404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-nope-9"}}'],
		["model not found", "The model `gpt-9-sol` does not exist or you do not have access to it."],
		["auth", '401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"},"request_id":"req_011CgnFchatyxyNGdGmxtTN5"}'],
		["auth", '403 {"type":"error","error":{"type":"permission_error","message":"Your API key does not have permission to use the specified resource."}}'],
		["auth", '{"error":{"code":401,"message":"User not found.","status":"x"}}'],
		["auth", '{"error":{"code": 403,"message":"Request had insufficient authentication scopes.","status":"PERMISSION_DENIED"}}'],
		["auth", "Request had invalid authentication credentials: UNAUTHENTICATED"],
		["auth", "Provider returned error 401"],
		["auth", "Request failed with status code 403"],
		["rate limit", '{"error":{"code":429,"message":"Slow down"}}'],
		["rate limit", "Provider returned error 429"],
	];
	for (const [why, message] of cases) test(`${why}: ${message.slice(0, 50)}`, () => assert.equal(fallbackReason(modelError(message)), why));

	test("every pattern has a case above", () => {
		assert.deepEqual([...new Set(cases.map(([why]) => why))].sort(), FALLBACK_PATTERNS.map(([why]) => why).sort());
	});

	test("never: an error crew cannot classify, a stop that is not an error, a gate block, a timeout, a cancel, a crash", () => {
		assert.equal(fallbackReason(modelError('529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}')), undefined);
		assert.equal(fallbackReason(modelError("500 internal server error")), undefined);
		assert.equal(fallbackReason(Object.assign(new Error("x"), { stopReason: "aborted", modelError: "429 rate limit" })), undefined, "only stopReason error");
		assert.equal(fallbackReason(Object.assign(new Error("x"), { stopReason: "length" })), undefined);
		assert.equal(fallbackReason(new Error("crew worker may not send work outside (blocked: 429 rate limit)")), undefined, "a gate block is no provider error");
		assert.equal(fallbackReason(new Error("worker step timed out after 45 min")), undefined);
		assert.equal(fallbackReason(new Error("job j1 was rejected")), undefined);
		assert.equal(fallbackReason(new Error("pi exited 1: No API key found for anthropic.")), undefined, "Pi's own exit, not its stopReason");
		assert.equal(fallbackReason(undefined), undefined);
		assert.equal(fallbackReason(modelError('400 {"type":"error","error":{"type":"invalid_request_error","message":"messages.401: tool_use ids were found without tool_result blocks"}}')), undefined, "a status code only at the start");
		assert.equal(fallbackReason(modelError("400 messages.429.content: text too long")), undefined);
		assert.equal(fallbackReason(modelError('400 {"error":{"code":400,"message":"messages.403.content.0: unknown field"}}')), undefined, "code 400, and a message index");
		assert.equal(fallbackReason(modelError("400 tool_use id toolu_401 is unknown; error 4010 in block 3")), undefined, "no status after error or status");
		assert.equal(fallbackReason(modelError("400 invalid request: see https://docs.example.com/authentication for the request format")), undefined, "a word in a URL is no auth error");
	});

	test("Pi's own stream: the error carries stopReason and errorMessage, so the classifier reads Pi's words", () => {
		const line = JSON.stringify({ type: "message_end", message: { role: "assistant", content: [], stopReason: "error", errorMessage: '401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}', usage: { cost: { total: 0 } } } });
		assert.throws(() => parsePiJson(`${line}\n`), (e: StepError) => {
			assert.equal(e.stopReason, "error");
			assert.match(e.modelError ?? "", /authentication_error/);
			assert.equal(fallbackReason(e), "auth");
			return true;
		});
	});
});

describe("the fallback setting (#117)", () => {
	test("a role is a name or exactly { model, fallback }: two safe names, not the same model", () => {
		assert.doesNotThrow(() => checkModelSetting("worker", { model: "anthropic/a", fallback: "zai/b:high" }, "models"));
		for (const bad of [{ model: "a/b" }, { model: "a/b", fallback: "c/d", extra: 1 }, { model: "a/b", fallback: 5 }, ["a/b"], null, 7]) {
			assert.throws(() => checkModelSetting("worker", bad, "models"), /worker must be a model name, or \{ "model": \.\.\., "fallback": \.\.\. \}/, JSON.stringify(bad));
		}
		for (const fallback of ["-rf", "a b", "x;y", ""]) assert.throws(() => checkModelSetting("worker", { model: "a/b", fallback }, "models"), /invalid model name for worker/, fallback);
		assert.throws(() => checkModelSetting("worker", { model: "a/b:high", fallback: "a/b:low" }, "models"), /the fallback for worker is its own model/, "a level alone cannot help");
	});

	test("refused at save time: the same model as its own fallback or a bad name; same vendor or model across roles is allowed (#170)", () => {
		assert.throws(() => updateSettings({}, { models: { worker: { model: "zai/glm-5.3", fallback: "zai/glm-5.3" } } }), /its own model/);
		assert.throws(() => checkSettings({ models: { worker: { model: "zai/glm-5.3", fallback: "--model" } } }), /invalid model name/);
		const ok = updateSettings({}, { models: { worker: { model: "anthropic/claude-sonnet-5-5", fallback: "openai/gpt-6-sol" }, reviewer: { model: "anthropic/claude-sonnet-5-5", fallback: "anthropic/claude-opus-5-5" } } });
		assert.deepEqual(ok.models, { worker: { model: "anthropic/claude-sonnet-5-5", fallback: "openai/gpt-6-sol" }, reviewer: { model: "anthropic/claude-sonnet-5-5", fallback: "anthropic/claude-opus-5-5" } });
		const folder = updateSettings({}, { repo: "/r", models: { worker: { model: "zai/glm-5.3", fallback: "openai/gpt-6.1" }, reviewer: "openai/gpt-6.1" } });
		assert.deepEqual(folder.repos?.[resolve("/r")]?.models, { worker: { model: "zai/glm-5.3", fallback: "openai/gpt-6.1" }, reviewer: "openai/gpt-6.1" });
	});

	test("layers: a later layer that names a role replaces its model and fallback; one job's --model drops it", () => {
		const { models, fallbacks } = layerModels(DEFAULTS.models, [{ worker: { model: "anthropic/a", fallback: "zai/b" }, planner: { model: "anthropic/p", fallback: "zai/p" } }, { planner: "anthropic/q" }], "s");
		assert.deepEqual([models.worker, models.planner, fallbacks], ["anthropic/a", "anthropic/q", { worker: "zai/b" }]);
		const cfg = validateConfig({ ...DEFAULTS, models, fallbacks });
		assert.deepEqual(withJobModels(cfg, { worker: "anthropic/c" }).fallbacks, {});
		assert.deepEqual(withJobModels(cfg, { planner: "anthropic/c" }).fallbacks, { worker: "zai/b" });
	});

	test(".crew.json can set one, checked the same way; CREW_MODELS (CI) has none", () => {
		const repo = tempDir("crew-fb-");
		writeFileSync(join(repo, ".crew.json"), JSON.stringify({ models: { worker: { model: "anthropic/claude-sonnet-5-5", fallback: "zai/glm-5.3" } } }));
		assert.deepEqual(loadConfig(repo).fallbacks, { worker: "zai/glm-5.3" });
		assert.deepEqual(loadConfig(repo, { ...DEFAULTS.models }).fallbacks, {});
		writeFileSync(join(repo, ".crew.json"), JSON.stringify({ models: { worker: { model: "anthropic/x", fallback: "a b" } } }));
		assert.throws(() => loadConfig(repo), /\.crew\.json: invalid model name for worker/);
	});
});

describe("a step on its fallback (#117)", () => {
	test("credit error, then the fallback runs the step once, in a new session with the whole prompt; the job goes on, both attempts cost", async () => {
		const m = tinyCrew({ planner: [PLAN6], reviewer: ["Verdict: APPROVE"] }, { cfg: withFallbacks({ worker: "zai/glm-5.3" }) });
		(m.engine as unknown as { replies: Record<string, Reply[]> }).replies.worker = [throws(modelError("400 Your credit balance is too low to access the Anthropic API.", 0.05)), works(m)];
		const job = await m.crew.approve((await m.crew.start("t", "/repo")).id);
		assert.equal(job.status, "awaiting_push_approval", job.note ?? "(none)");
		const workers = m.engine.calls.filter((c) => c.role === "worker");
		assert.deepEqual(workers.map((c) => c.model), ["anthropic/claude-sonnet-5-5", "zai/glm-5.3"]);
		assert.notEqual(workers[1].sessionId, workers[0].sessionId);
		assert.equal(workers[1].prompt, workers[0].prompt, "the whole prompt, not the resume text");
		assert.notEqual(workers[1].prompt, RESUME_PROMPT);
		assert.equal(workers[1].resume, false);
		const step = job.steps.find((s) => s.role === "worker")!;
		assert.equal(step.model, "zai/glm-5.3", "the model actually used");
		assert.deepEqual(step.fallbackFrom, { model: "anthropic/claude-sonnet-5-5", reason: "credit or billing: 400 Your credit balance is too low to access the Anthropic API." });
		assert.ok(Math.abs(step.cost - 0.15) < 1e-9, "both attempts count");
		assert.ok(Math.abs(job.costTotal - 0.35) < 1e-9);
		assert.deepEqual(fallbackNotes(job), ["worker round 1: used fallback zai/glm-5.3 because anthropic/claude-sonnet-5-5 could not run (credit or billing: 400 Your credit balance is too low to access the Anthropic API.)"]);
		assert.deepEqual(uiFallbackNotes(job), fallbackNotes(job), "the page shows the same lines");
	});

	test("the note hides secrets in the provider's text and keeps one short line", async () => {
		const m = tinyCrew({ planner: [PLAN6] }, { cfg: withFallbacks({ planner: "zai/glm-5.3" }) });
		(m.engine as unknown as { replies: Record<string, Reply[]> }).replies.planner = [throws(modelError(`401 invalid x-api-key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789\n${"x".repeat(400)}`)), "P"];
		const job = await m.crew.start("t", "/repo");
		const reason = job.steps[0].fallbackFrom!.reason;
		assert.doesNotMatch(reason, /abcdefghijklmnop|\n/);
		assert.ok(reason.length <= "auth: ".length + 200);
	});

	test("a gate block, a timeout or an unknown error does not fall back: the job fails as before", async () => {
		for (const e of [new Error("crew worker may not send work outside the project (blocked)"), new Error("worker step timed out after 45 min"), modelError("500 internal server error")]) {
			const m = tinyCrew({ planner: [PLAN6] }, { cfg: withFallbacks({ worker: "zai/glm-5.3" }) });
			(m.engine as unknown as { replies: Record<string, Reply[]> }).replies.worker = [throws(e), works(m)];
			const job = await m.crew.approve((await m.crew.start("t", "/repo")).id);
			assert.equal(job.status, "failed", e.message);
			assert.equal(job.note, e.message);
			assert.equal(m.engine.calls.filter((c) => c.role === "worker").length, 1, e.message);
		}
	});

	test("no fallback set: the job fails with the model's error, as before", async () => {
		const m = tinyCrew({ planner: [throws(modelError("429 rate_limit_error"))] });
		const job = await m.crew.start("t", "/repo");
		assert.equal(job.status, "failed");
		assert.match(job.note ?? "", /429 rate_limit_error/);
		assert.equal(m.engine.calls.length, 1);
	});

	test("both fail: one clear error that names both models, and both costs count", async () => {
		const m = tinyCrew({ planner: [PLAN6] }, { cfg: withFallbacks({ worker: "zai/glm-5.3" }) });
		(m.engine as unknown as { replies: Record<string, Reply[]> }).replies.worker = [throws(modelError("400 Your credit balance is too low", 0.02)), throws(modelError("429 rate_limit_error", 0.03))];
		const job = await m.crew.approve((await m.crew.start("t", "/repo")).id);
		assert.equal(job.status, "failed");
		assert.equal(job.note, "worker: both models failed. anthropic/claude-sonnet-5-5: credit or billing: 400 Your credit balance is too low. Its fallback zai/glm-5.3: 429 rate_limit_error");
		assert.ok(Math.abs(job.costTotal - 0.15) < 1e-9, "planner 0.1 + 0.02 + 0.03");
		assert.equal(job.resumeFrom, "working");
		const step = job.steps.find((x) => x.role === "worker")!;
		assert.deepEqual([step.model, step.fallbackFrom, step.sessionId], ["anthropic/claude-sonnet-5-5", undefined, `${job.id}-worker-r1`], "back on its own model and session");
		assert.deepEqual(step.fallbackFailed, [{ model: "zai/glm-5.3", error: job.note }], "the history stays on the step");
		assert.deepEqual(fallbackNotes(job), [`worker round 1: fallback zai/glm-5.3 failed too (${job.note})`]);
		assert.deepEqual(uiFallbackNotes(job), fallbackNotes(job));
		(m.engine as unknown as { replies: Record<string, Reply[]> }).replies.worker = [throws(modelError("400 Your credit balance is too low")), works(m)];
		const again = await m.crew.resume(job.id);
		const workers = m.engine.calls.filter((c) => c.role === "worker").slice(-2);
		assert.deepEqual(workers.map((c) => [c.model, c.sessionId, c.resume]), [["anthropic/claude-sonnet-5-5", `${job.id}-worker-r1`, true], ["zai/glm-5.3", `${job.id}-worker-r1-fallback2`, false]], "a resume starts from the main model, then falls back in a new session");
		assert.equal(again.steps.find((x) => x.role === "worker")?.model, "zai/glm-5.3");
		assert.notEqual(again.status, "failed", again.note ?? "(none)");
	});

	test("the fallback fails for another reason: it says the fallback failed, not that both could not run", async () => {
		const m = tinyCrew({ planner: [PLAN6] }, { cfg: withFallbacks({ worker: "zai/glm-5.3" }) });
		(m.engine as unknown as { replies: Record<string, Reply[]> }).replies.worker = [throws(modelError("400 Your credit balance is too low")), throws(new Error("worker step timed out after 45 min"))];
		const job = await m.crew.approve((await m.crew.start("t", "/repo")).id);
		assert.equal(job.note, "worker: anthropic/claude-sonnet-5-5 cannot run (credit or billing: 400 Your credit balance is too low), and its fallback zai/glm-5.3 failed: worker step timed out after 45 min");
	});

	test("a crash in the middle of the fallback attempt: the resume goes on with the fallback, in its session", async () => {
		const m = tinyCrew({ planner: [PLAN6] }, { cfg: withFallbacks({ worker: "zai/glm-5.3" }) });
		const job = await m.crew.start("t", "/repo");
		// What a crash leaves: the worker step saved as running on its fallback.
		job.steps.push({ role: "worker", round: 1, sessionId: `${job.id}-worker-r1-fallback`, model: "zai/glm-5.3", status: "running", startedAt: new Date().toISOString(), cost: 0, headBefore: "base", fallbackFrom: { model: "anthropic/claude-sonnet-5-5", reason: "quota: 429 quota" } });
		m.store.save({ ...job, status: "working" });
		(m.engine as unknown as { replies: Record<string, Reply[]> }).replies.worker = [works(m)];
		await m.crew.resume(job.id);
		const last = m.engine.calls.filter((c) => c.role === "worker").at(-1)!;
		assert.deepEqual([last.model, last.sessionId, last.resume, last.prompt], ["zai/glm-5.3", `${job.id}-worker-r1-fallback`, true, RESUME_PROMPT]);
		assert.match(last.startPrompt ?? "", /You are the WORKER in crew job/, "the whole prompt too, for an engine with no session to resume (#172)");
		assert.ok(m.engine.calls.filter((c) => !c.resume).every((c) => c.startPrompt === undefined), "only on a resume");
	});

	test("worker and reviewer can share a vendor or be the same model, including on a fallback (#170)", async () => {
		const cfg = validateConfig({ ...DEFAULTS, models: { ...DEFAULTS.models, worker: "anthropic/claude-sonnet-5-5", reviewer: "openai/gpt-6-sol" }, fallbacks: { reviewer: "anthropic/claude-sonnet-5-5" } });
		const m = tinyCrew({ planner: [PLAN6] }, { cfg });
		const crew = new Crew(m.store, m.engine, m.actions, () => cfg, undefined, new FakeDocker());
		(m.engine as unknown as { replies: Record<string, Reply[]> }).replies.worker = [works(m)];
		(m.engine as unknown as { replies: Record<string, Reply[]> }).replies.reviewer = [throws(modelError("400 Your credit balance is too low")), "Verdict: APPROVE"];
		const job = await crew.approve((await crew.start("t", "/repo")).id);
		assert.equal(job.status, "awaiting_push_approval", job.note ?? "(none)");
		assert.deepEqual(m.engine.calls.filter((c) => c.role === "reviewer").map((c) => c.model), ["openai/gpt-6-sol", "anthropic/claude-sonnet-5-5"]);
	});

	test("over the job's cap after the first attempt: no fallback, the step fails with the cap, and a resume stops it as over budget", async () => {
		const m = tinyCrew({ planner: [PLAN6] }, { cfg: withFallbacks({ worker: "zai/glm-5.3" }) });
		(m.engine as unknown as { replies: Record<string, Reply[]> }).replies.worker = [throws(modelError("429 rate_limit_error", 0.5))];
		const job = await m.crew.approve((await m.crew.start("t", "/repo", { costCap: 0.3 })).id);
		assert.equal(job.status, "failed");
		assert.match(job.note ?? "", /crew does not run its fallback zai\/glm-5\.3: cost \$0\.60 > cap \$0\.3/);
		assert.equal((await m.crew.resume(job.id)).status, "over_budget");
	});

	test("a cancel during the step: no fallback", async () => {
		const m = tinyCrew({ planner: [PLAN6] }, { cfg: withFallbacks({ worker: "zai/glm-5.3" }) });
		(m.engine as unknown as { replies: Record<string, Reply[]> }).replies.worker = [(req: StepRequest) => {
			askToStop(m.store.dir, req.sessionId.split("-")[0]);
			throw modelError("429 rate_limit_error");
		}];
		await m.crew.approve((await m.crew.start("t", "/repo")).id);
		assert.equal(m.engine.calls.filter((c) => c.role === "worker").length, 1);
		assert.ok(new Store(m.home).list()[0].steps.every((s) => !s.fallbackFrom));
	});
});

describe("the models screen's fallback picker (#117)", () => {
	test("a second model and reasoning per role, labelled, with the role's fallback filled in", () => {
		const html = modelRows("s", ["worker"], { worker: { model: "anthropic/a:high", fallback: "zai/b:low" } }, {}, {}, true);
		assert.match(html, /<label for="s-workerfb-model" class="col-label"><span class="sr">worker <\/span>Fallback model<\/label>/);
		assert.match(html, /id="s-workerfb-model" class="field" value="zai\/b" placeholder="None" aria-describedby="s-workerfb-sum"/);
		assert.match(html, /<label for="s-workerfb-level" class="col-label"><span class="sr">worker <\/span>Fallback reasoning<\/label>/);
		assert.match(html, /<option value="low" selected>low<\/option>/);
		assert.match(html, /id="s-worker-model" class="field" value="anthropic\/a"/);
		const menu = modelRows("s", ["worker"], { worker: { model: "anthropic/a:high", fallback: "zai/b:low" } }, { worker: "anthropic/d" }, {}, true, ["anthropic/c", "zai/e"]);
		assert.match(menu, /<select id="s-worker-model" class="field" [^>]*><option value="">Default: anthropic\/d<\/option><optgroup label="anthropic"><option value="anthropic\/a" selected>anthropic\/a<\/option><option value="anthropic\/c">anthropic\/c<\/option><\/optgroup><optgroup label="zai"><option value="zai\/e">zai\/e<\/option><\/optgroup><\/select>/, "with Pi's list: a menu by provider, the saved model in it");
		assert.match(menu, /<select id="s-workerfb-model" class="field" aria-describedby="s-workerfb-sum"><option value="">None<\/option><optgroup label="zai"><option value="zai\/b" selected>/);
		assert.doesNotMatch(modelRows("nj", ["worker"], {}, {}, {}), /fb-model/, "New job has none: one job's model has no fallback");
		assert.match(modelRows("s", ["worker"], { worker: { model: "x/y", fallback: '"><script>' } }, {}, {}, true), /value="&quot;&gt;&lt;script&gt;"/, "escaped");
	});

	test("the save sends { model, fallback }; a fallback with no model, or a level with no fallback, is an error", () => {
		assert.deepEqual(collectModels({ worker: { id: "anthropic/a", level: "high", fbId: "zai/b", fbLevel: "low" }, planner: { id: "anthropic/p", level: "" } }).models, { worker: { model: "anthropic/a:high", fallback: "zai/b:low" }, planner: "anthropic/p" });
		assert.match(collectModels({ worker: { id: "", level: "", fbId: "zai/b", fbLevel: "" } }).error ?? "", /Choose a model for the worker first: a fallback belongs to its main model/);
		assert.match(collectModels({ worker: { id: "a/b", level: "", fbId: "", fbLevel: "high" } }).error ?? "", /Choose a fallback model for the worker/);
	});
});
