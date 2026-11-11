import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { appendChat } from "../src/chat-store.ts";
import { buildCommand, PanelRunner } from "../src/panel/runner.ts";
import { startPanel } from "../src/panel/server.ts";
import { refusedInStep } from "../src/step-guard.ts";
import { chatMessages, threadMessages } from "../src/panel/ui/thread.js";
import { tempDir } from "./helpers/temp.ts";

const ID = "j202611101200ab12";
const repo = process.platform === "win32" ? "C:\\work\\app" : "/work/app";
const ui = (f: string) => readFileSync(join(import.meta.dirname, "..", "src", "panel", "ui", f), "utf8");
const started: { close: () => Promise<void> }[] = [];

async function boot() {
	const home = tempDir("chat-panel-");
	for (const d of ["jobs", "improve", "panel/runs"]) mkdirSync(join(home, d), { recursive: true });
	const cli = join(home, "fake.js");
	writeFileSync(cli, "console.log('ok');");
	const p = await startPanel({ home, port: 0, piDir: join(home, "pi"), cli, piRepo: join(home, "nopi"), exec: async () => ({ code: 1, out: "" }), browseRoot: home });
	started.push(p);
	return { home, base: `http://127.0.0.1:${(p.server.address() as AddressInfo).port}`, token: p.token };
}

describe("the chat action and API (#265)", () => {
	after(async () => {
		for (const s of started) await s.close();
	});

	test("chat starts `crew chat` with the question after --, for a job or a folder, never both and never without the gate", () => {
		assert.deepEqual(buildCommand({ action: "chat", profile: "crew", jobId: ID, message: "why?" }).args, ["chat", ID, "--", "why?"]);
		assert.deepEqual(buildCommand({ action: "chat", profile: "crew", repo, message: "--help me" }).args, ["chat", "--repo", repo, "--", "--help me"]);
		const bad = (r: Record<string, unknown>) => assert.throws(() => buildCommand({ action: "chat", profile: "crew", ...r } as never));
		bad({ message: "q" });
		bad({ jobId: ID, repo, message: "q" });
		bad({ jobId: ID });
		bad({ jobId: ID, message: "  " });
		bad({ jobId: ID, message: "x".repeat(2001) });
		bad({ jobId: "j1; rm -rf /", message: "q" });
		assert.throws(() => buildCommand({ action: "chat", profile: "crew-plain", jobId: ID, message: "q" }), /permission gate/);
		assert.throws(() => buildCommand({ action: "approve", profile: "crew", jobId: ID, message: "q" } as never), /message is only allowed for chat/);
	});

	test("a step cannot start a chat: crew chat is for a person", () => {
		assert.match(refusedInStep("chat", [ID, "--", "q"], { CREW_ROLE: "worker" }, { stepAncestor: () => undefined }) ?? "", /crew chat is for a person/);
		assert.equal(refusedInStep("chat", [ID, "--", "q"], {}, { stepAncestor: () => undefined }), undefined);
	});

	test("GET /api/chat needs the token and a local absolute path, and returns the folder's messages", async () => {
		const { home, base, token } = await boot();
		appendChat(home, "/work/app", { from: "person", text: "q <b>" });
		appendChat(home, "/work/app", { from: "crew", text: "a", cost: 0.01 });
		assert.equal((await fetch(`${base}/api/chat?repo=/work/app`)).status, 401);
		const ok = await fetch(`${base}/api/chat?repo=${encodeURIComponent("/work/app")}`, { headers: { "x-panel-token": token } });
		assert.equal(ok.status, 200);
		assert.deepEqual(((await ok.json()) as { messages: { text: string }[] }).messages.map((m) => m.text), ["q <b>", "a"]);
		for (const repoArg of ["", "relative/path", "/a/../b"]) assert.equal((await fetch(`${base}/api/chat?repo=${encodeURIComponent(repoArg)}`, { headers: { "x-panel-token": token } })).status, 400, repoArg);
		assert.equal((await fetch(`${base}/api/chat?repo=/work/app`, { method: "POST", headers: { "x-panel-token": token } })).status === 200, false);
	});

	test("POST /api/actions chat needs the token too", async () => {
		const { base } = await boot();
		const r = await fetch(`${base}/api/actions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "chat", profile: "crew", repo, message: "q" }) });
		assert.ok([401, 403].includes(r.status), String(r.status));
	});
});

describe("one chat at a time in the whole panel (I2)", () => {
	test("a second chat is refused while one runs, for another folder and for a job, and starts when the first ends", async () => {
		const home = tempDir("chat-one-");
		const cli = join(home, "slow.js");
		writeFileSync(cli, "setTimeout(() => {}, 700);");
		const runner = new PanelRunner(home, { cli });
		const a = runner.start({ action: "chat", profile: "crew", repo, message: "one" });
		const other = process.platform === "win32" ? "C:\\work\\other" : "/work/other";
		assert.throws(() => runner.start({ action: "chat", profile: "crew", repo: other, message: "two" }), /a chat is already answering, try again when it ends/);
		assert.throws(() => runner.start({ action: "chat", profile: "crew", jobId: ID, message: "three" }), /a chat is already answering/);
		const end = Date.now() + 5000;
		while (runner.get(a.id)?.exitCode === undefined && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
		const b = runner.start({ action: "chat", profile: "crew", repo: other, message: "two" });
		assert.ok(b.id);
		while (runner.get(b.id)?.exitCode === undefined && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
	});
});

describe("the chat in the page: messages, escaping, Do this", () => {
	test("chatMessages: person and crew in order with cost, a pending row only while an answer is on its way", () => {
		const events = [{ time: "2026-11-10T10:00:00Z", kind: "stop", cause: "plan" }, { time: "2026-11-10T10:01:00Z", kind: "chat", from: "person", text: "q?" }, { time: "2026-11-10T10:02:00Z", kind: "chat", from: "crew", text: "a.", cost: 0.02, model: "m" }];
		const m = chatMessages(events);
		assert.deepEqual(m.map((x: { type: string }) => x.type), ["chat-person", "chat-crew"]);
		assert.equal(m[1].cost, 0.02);
		assert.equal(chatMessages(events, true).length, 2, "answered: no pending row");
		assert.equal(chatMessages(events.slice(0, 2), true).at(-1).type, "chat-pending");
		assert.equal(chatMessages(events.slice(0, 2), false).length, 1);
		assert.deepEqual(chatMessages(undefined), []);
	});

	test("on a finished job the chat shows after the result card; on a waiting job it stays before the card", () => {
		const chat = [{ time: "2026-11-10T11:00:00Z", kind: "chat", from: "person", text: "q?" }, { time: "2026-11-10T11:01:00Z", kind: "chat", from: "crew", text: "a.", cost: 0.01 }];
		const base = { id: ID, task: "Fix it", repo, branch: "crew/x", round: 1, steps: [], costTotal: 1, costCap: 5, createdAt: "2026-11-10T10:00:00Z", updatedAt: "2026-11-10T10:30:00Z", events: chat };
		const types = (status: string) => threadMessages({ ...base, status }).map((m: { type: string }) => m.type);
		assert.deepEqual(types("done"), ["task", "result", "chat-person", "chat-crew"]);
		assert.deepEqual(types("awaiting_plan_approval"), ["task", "chat-person", "chat-crew", "decision"]);
	});

	test("every chat text goes through esc or agentMarkdown, and never into an attribute", () => {
		const src = ui("chat.js");
		assert.match(src, /chat-text">\$\{esc\(m\.text\)\}/, "the person's text is escaped");
		assert.match(src, /agentMarkdown\(m\.text\)/, "the answer is rendered by the escaping markdown");
		assert.doesNotMatch(src, /data-text=|data-chat-text=/, "no answer text in an attribute");
		assert.doesNotMatch(src.replace(/\$\{esc\([^}]*\)\}/g, "").replace(/\$\{agentMarkdown\([^}]*\)\}/g, ""), /\$\{m\.text\}/, "no raw message text in markup");
	});

	test("Do this only fills the New job box: its handler calls no action", () => {
		const src = ui("chat.js");
		const handler = src.slice(src.indexOf("if (t.dataset.chatDo !== undefined)"), src.indexOf("if (t.dataset.chatSend === undefined)"));
		assert.ok(handler.length > 50);
		assert.doesNotMatch(handler, /perform\(|api\(|fetch\(/);
		assert.match(handler, /#nj-task/);
		assert.match(handler, /slice\(0, 4000\)/, "a task holds at most 4000 characters");
	});

	test("the only action the chat page posts is chat", () => {
		const src = ui("chat.js");
		assert.deepEqual([...src.matchAll(/action: "(\w+)"/g)].map((m) => m[1]), ["chat"]);
	});
});
