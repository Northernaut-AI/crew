import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { beforeGrantsFor, secretReaderFor } from "../src/decisions.ts";
import { pathToFileURL } from "node:url";
import { DurableEngine } from "../src/engines/durable.ts";
import { markEnvReaders, parkNote } from "../src/flow-asks.ts";
import { parkedConfirm, parkedWhy } from "../src/panel/ui/asks.js";
import type { Job, PendingCommand, Step } from "../src/types.ts";
import { fakePiRepo } from "./fake-job.ts";

/** Item (b) of the 59840fb pin: an environment reader the gate refuses before any grant is no ask a person can grant. */
const tmp = mkdtempSync(join(tmpdir(), "crew-env-reader-park-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const root = join(tmp, "repo");
mkdirSync(root, { recursive: true });
writeFileSync(join(root, "README.md"), "# demo\n");

describe("secretReaderFor: a warning only when loaded rules say so (Windows run at 9ba3f50)", () => {
	/** A checkout whose rules are the ab2a368 fixture: none of what the layers need. */
	const oldRepo = () => {
		const dir = mkdtempSync(join(tmp, "old-pi-"));
		mkdirSync(join(dir, "extensions", "lib"), { recursive: true });
		copyFileSync(join(import.meta.dirname, "fixtures", "gate-rules-ab2a368.ts"), join(dir, "extensions", "lib", "gate-rules.ts"));
		return dir;
	};

	test("no rules, older rules or rules that throw mark nothing; current rules mark a reader only", async () => {
		for (const repo of [join(tmp, "no-pi"), oldRepo()]) {
			const reads = await secretReaderFor(root, repo);
			for (const c of ["npm test", "bun run lint", "node -p process.env"]) assert.equal(reads(c), false, `${repo}: ${c}`);
		}
		const current = await secretReaderFor(root, fakePiRepo());
		assert.equal(current("npm test"), false);
		assert.equal(current("bun run lint"), false);
		assert.equal(current("node -p process.env"), true);
		const throwing = mkdtempSync(join(tmp, "throwing-pi-"));
		mkdirSync(join(throwing, "extensions", "lib"), { recursive: true });
		const fixture = JSON.stringify(pathToFileURL(join(import.meta.dirname, "fixtures", "gate-rules.ts")).href);
		writeFileSync(join(throwing, "extensions", "lib", "gate-rules.ts"), `export * from ${fixture};\nexport function readsEnvironment() { throw new Error("boom"); }\n`);
		assert.equal((await secretReaderFor(root, throwing))("npm test"), false, "an error marks nothing");
	});

	test("in a park with older rules: no command is marked, and the Approve offer stays", () => {
		const step = { role: "worker", round: 1, asks: [{ command: "npm test", reason: "Unchecked command (Jev unavailable)" }] } as Step;
		markEnvReaders(step, () => false, () => false);
		assert.equal(step.asks?.[0].secrets, undefined);
		assert.match(parkNote({ id: "j1", status: "needs_human", round: 1, steps: [] } as unknown as Job, step.asks!.map((a) => ({ ...a, role: "worker" as const, round: 1 }))), /Approve allows exactly this command/);
	});
});

describe("beforeGrantsFor", () => {
	test("the gate's step 5 with the rules Pi runs; no rules: nothing marked", async () => {
		const pi = fakePiRepo();
		const before = await beforeGrantsFor(root, pi);
		assert.equal(before("printenv"), true);
		assert.equal(before("env CI=1 npm test"), false);
		assert.equal((await beforeGrantsFor(root, join(tmp, "no-pi")))("printenv"), false, "no rules: nothing marked, a grant is offered as before");
	});
});

describe("item (b): an environment reader gets no Approve offer", () => {
	const job = { id: "j1", status: "needs_human", round: 1, steps: [] } as unknown as Job;

	test("markEnvReaders moves the reader out of the grantable asks", () => {
		const step = { role: "worker", round: 1, asks: [{ command: "printenv", reason: "Unchecked command" }, { command: "npm run lint", reason: "Unchecked command" }] } as Step;
		markEnvReaders(step, (c) => c === "printenv");
		assert.deepEqual(step.asks?.map((a) => a.command), ["npm run lint"]);
		assert.deepEqual(step.ungrantable, [{ command: "printenv", reason: "Unchecked command", why: "environment reader" }]);
	});

	test("markEnvReaders marks other readers may print secrets; the panel says so", () => {
		const step = { role: "worker", round: 1, asks: [{ command: "bash -c env", reason: "Unchecked command" }, { command: "npm test", reason: "Unchecked command" }] } as Step;
		markEnvReaders(step, () => false, (c) => c === "bash -c env");
		assert.deepEqual(step.asks?.map((a) => a.secrets), [true, undefined]);
		const parked = { ...job, pendingCommands: step.asks!.map((a) => ({ ...a, role: "worker" as const, round: 1 })) };
		const why = parkedWhy(parked)!;
		assert.deepEqual(why.commands[0], { command: "bash -c env", note: "Unchecked command; may print secrets: it reads the environment" });
		assert.ok(why.todo.some((t: string) => /may print secrets reads the environment: Approve lets it print/.test(t)));
		assert.ok(parkedConfirm("approve", parked)!.list.some((l: string) => /may print secrets/.test(l)));
	});

	test("the park note and the panel: reject, or by hand, with the reason; no 'Approve allows'", () => {
		const pending: PendingCommand[] = [{ command: "printenv", reason: "Unchecked command", why: "environment reader", role: "worker", round: 1 }];
		const note = parkNote(job, pending);
		assert.doesNotMatch(note, /Approve allows/);
		assert.match(note, /The gate refuses a command that reads the environment before any grant, so approve cannot allow it: reject to deny it, or do that part by hand/);
		assert.doesNotMatch(note, /run it yourself/);
		const parked = { ...job, pendingCommands: pending };
		const why = parkedWhy(parked)!;
		assert.ok(!why.todo.some((t: string) => /Approve allows/.test(t)), JSON.stringify(why.todo));
		assert.ok(why.todo.some((t: string) => /reads the environment: the gate refuses it before any grant, so Approve cannot allow it\. Reject to deny it, or do that part by hand/.test(t)));
		assert.match(parkedConfirm("approve", parked)!.body, /the gate refuses a command that reads the environment before any grant/);
		const mixed = parkNote(job, [...pending, { command: "npm run lint", reason: "Unchecked command", role: "worker", round: 1 }]);
		assert.match(mixed, /Approve allows exactly this command[\s\S]*npm run lint|npm run lint[\s\S]*Approve allows exactly this command/, "a grantable one keeps its offer");
	});

	test("in a durable step: the reader is refused, and the step's asks hold it as ungrantable", async () => {
		const piRepo = fakePiRepo();
		mkdirSync(join(piRepo, "skills", "planner"), { recursive: true });
		copyFileSync(join(import.meta.dirname, "fixtures", "gate-rules.ts"), join(piRepo, "extensions", "lib", "gate-rules.ts"));
		const models = createModels();
		const f = fauxProvider({ provider: "fauxa", models: [{ id: "m1" }] });
		f.setResponses([fauxAssistantMessage(fauxToolCall("bash", { command: "printenv" }), { stopReason: "toolUse" }), fauxAssistantMessage("done")]);
		models.setProvider(f.provider);
		const home = mkdtempSync(join(tmp, "home-"));
		const result = await new DurableEngine({ home, models, piRepo, jev: async () => ({ unavailable: "none in this test" }) }).runStep({ role: "worker", sessionId: "j1-worker-r1", model: "fauxa/m1", tools: ["bash"], prompt: "p", cwd: root, resume: false, grantedCommands: ["printenv"] });
		assert.deepEqual(result.blocked, ["printenv"], "a grant does not let it through");
		const step = { role: "worker", round: 1, ...(result.asks ? { asks: result.asks } : {}) } as Step;
		markEnvReaders(step, await beforeGrantsFor(root, piRepo));
		assert.equal(step.asks, undefined);
		assert.equal(step.ungrantable?.[0]?.why, "environment reader");
	});
});
