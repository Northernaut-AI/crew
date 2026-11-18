import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { piRepoDir, sandboxSetBy } from "../config.ts";
import { stepEnv } from "../engine.ts";
import { gateRulesRepo } from "../gate-proof.ts";
// shortcut: chord is a transitive dependency of pi-durable 1.5.2, resolved through npm hoisting; declare it exactly once pi-durable stops hoisting it or crew imports more of it.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai/models";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import {
	AssistantEntry, type Conversation, createRegistry, defineDoc, defineExtension, Harness, hook, LiveDoc, section, ToolTask, UsageDoc,
} from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { CodingTools } from "@earendil-works/pi-durable/tools";
import { LIST_PI_ONLY } from "../engine-types.ts";
import type { Engine, StepRequest, StepResult } from "../types.ts";
import { gateVerdict, jevDecision, loadGateRules, loggedDecision, needsJev, Refusals } from "./durable-gate.ts";
import { appendGateLine, prepareGateLog } from "../gate-log.ts";
import { askJev, type JevAccess, jevAccess, withJevNote } from "./jev.ts";
import { houseRulesBlock } from "../house-rules.ts";
import { withoutSecrets } from "./secrets.ts";

const ctx = BACKGROUND_CONTEXT;

/** A step's command environment: what a Pi step gets (`stepEnv`), with no secret (`withoutSecrets`, #206). */
export const durableStepEnv = (req: StepRequest, base: NodeJS.ProcessEnv): Record<string, string> => withoutSecrets(stepEnv(req, base, []));

/** Pi Durable's local environment, with every command run in `stepEnvironment` alone: never crew's process environment (Pi Durable's default). */
class StepExecutionEnv extends NodeExecutionEnv {
	private readonly stepEnvironment: Record<string, string>;
	constructor(cwd: string, env: Record<string, string>) {
		super({ cwd });
		this.stepEnvironment = env;
	}

	override exec(...[command, options, context]: Parameters<NodeExecutionEnv["exec"]>): ReturnType<NodeExecutionEnv["exec"]> {
		return super.exec(command, { ...options, env: { ...this.stepEnvironment, ...options?.env }, inheritEnv: false }, context);
	}
}

/** Which conversation each crew session (`<job>-<role>-r<round>`) runs in, inside its job's database. */
const Sessions = defineDoc<{ ids: Record<string, number> }>({
	kind: "crew.sessions", version: 1, scope: "session", initial: () => ({ ids: {} }), checkpointWhen: () => false,
});

/**
 * Experimental engine on Pi Durable 1.5.2 (opt-in: CREW_ENGINE=durable, local jobs only).
 *
 * - One SQLite file per job, `<home>/durable/<job>.sqlite`: Pi Durable has no cross-process locking, and
 *   `crew board` runs jobs in parallel. One conversation per step session. Each step opens and closes the file.
 * - Every tool call is committed before it runs. `resume: true` reopens the file and continues an unfinished run;
 *   a tool it cut off is not run again: the model gets an `interrupted` error result.
 * - Tools: Pi Durable's `read`, `write`, `edit` and `bash`, as far as `req.tools` names them (no grep/find/ls, no MCP).
 * - The northernaut-pi permission gate runs as a `beforeTool` hook (src/engines/durable-gate.ts), with the rules
 *   loaded from `<piRepo>/extensions/lib/gate-rules.ts` (ab2a368 or later). A command the rules leave unchecked goes to Jev in
 *   crew's process, as in the Pi gate (src/engines/jev.ts, #205); with no Jev key it is refused.
 * - Models from the environment's API keys only (ANTHROPIC_API_KEY, OPENAI_API_KEY, ...); no Pi logins. The harness's model calls
 *   run in crew's process with them; a step's commands get the Pi step's environment with no key or token (`durableStepEnv`).
 */
export class DurableEngine implements Engine {
	readonly sandbox = false;
	private readonly home: string;
	private readonly models?: Models;
	private readonly piRepo: string;
	/** `piRepo` when given (tests); else each step reads the gate rules Pi runs (`gateRulesRepo`, #221). */
	private readonly rulesRepo?: string;
	private readonly timeoutMs: number;
	private readonly open = new Set<Harness>();
	private readonly jevAccess: () => Promise<JevAccess>;

	/** `jev`: Jev for a step, by default `jevAccess(process.env)`. */
	constructor(opts: { home?: string; models?: Models; piRepo?: string; timeoutMs?: number; jev?: () => Promise<JevAccess> } = {}) {
		this.home = opts.home ?? process.env.CREW_HOME ?? join(homedir(), ".crew");
		this.models = opts.models;
		this.piRepo = opts.piRepo ?? piRepoDir();
		this.rulesRepo = opts.piRepo;
		this.timeoutMs = opts.timeoutMs ?? 45 * 60_000;
		this.jevAccess = opts.jev ?? (() => jevAccess(process.env));
	}

	async runStep(req: StepRequest): Promise<StepResult> {
		if (req.commandRules) throw new Error("command rows need the Pi engine: DurableEngine's gate cannot read your commandRows, outsideRows or turnedOff (CREW_COMMAND_RULES); use the default engine, or remove them");
		if (req.sandbox) throw new Error(`DurableEngine does not support the sandbox yet; ${sandboxSetBy(req.sandbox.from)}, or use the default engine`);
		const slash = req.model.indexOf("/");
		const model = { provider: req.model.slice(0, slash), modelId: req.model.slice(slash + 1) };
		const models = this.models ?? builtinModels();
		if (slash <= 0 || !models.getModel(model.provider, model.modelId)) throw new Error(`unknown model ${req.model}`);
		if (!(await models.getAuth(model.provider))) throw new Error(`no API key for ${model.provider}`);
		const rules = await loadGateRules(join(this.rulesRepo ?? gateRulesRepo(), "extensions", "lib", "gate-rules.ts")); // the gate Pi runs (#221)
		const jev = await this.jevAccess();
		const unavailable = "unavailable" in jev ? jev.unavailable : undefined;

		let toolCalls = 0;
		const refusals = new Refusals();
		// The job's gate log (#311): crew's own gate writes a line for each shell command. One line that could not be written, and the step's counts are unknown.
		let logged = req.gateLog !== undefined && prepareGateLog(req.gateLog);
		const counted = <T extends object>(v: T): T => Object.assign(v, logged ? { gateLog: true as const } : {}, req.listRules ? { gateNote: LIST_PI_ONLY } : {});
		const Crew = defineExtension({
			name: "crew",
			sections: [
				section("agents_md", () => (req.noContext ? undefined : readIf(join(req.cwd, "AGENTS.md")))), // never for the judge (#208)
				section("house_rules", () => (req.noContext ? undefined : houseRulesBlock(req.houseRules))), // after the repo's rules, never for the judge (#272)
				section("skills", () => skillsList(req.skillsDir ?? join(this.piRepo, "skills"))),
			],
			hooks: [
				hook(ToolTask, {
					beforeTool: async (call) => {
						toolCalls++;
						const args = call.arguments as { command?: unknown; path?: unknown; file_path?: unknown };
						const command = typeof args.command === "string" ? args.command : undefined;
						const path = typeof args.path === "string" ? args.path : typeof args.file_path === "string" ? args.file_path : undefined;
						const verdict = gateVerdict({ tool: call.name, command, path, cwd: req.cwd, role: req.role, allowedCommands: req.allowedCommands, grantedCommands: req.grantedCommands, tier2Globs: req.tier2Globs, tier2Exclude: req.tier2Exclude, tier2Off: !!req.tier2Off, input: call.arguments, crewHome: this.home }, rules);
						// The Pi gate's last rule, after every other (#205): Jev rates a command the rules leave unchecked.
						const asked = "classify" in jev && needsJev(verdict.reason, command ?? "", rules, req.cwd);
						const reason = asked ? jevDecision(await askJev(jev.classify, command ?? ""), command ?? "") : verdict.reason;
						const said = loggedDecision(verdict, asked, reason);
						if ((call.name === "bash" || call.name === "powershell") && !(req.gateLog && appendGateLine(req.gateLog, { tool: call.name, ...said, command: command ?? "" }))) logged = false;
						if (!reason) return undefined;
						refusals.add(call.name, reason, command?.trim(), false, undefined, { rule: said.rule }); // the rule of crew's own decision, never read from text that ends with the command (#311)
						return { block: reason };
					},
				}),
			],
		});
		const registry = createRegistry();
		registry.install(CodingTools);
		registry.install(Crew);

		const commandEnv = durableStepEnv(req, process.env);
		const jobId = req.sessionId.split("-")[0];
		if (!/^\w+$/.test(jobId)) throw new Error(`refusing session id ${req.sessionId}`);
		mkdirSync(join(this.home, "durable"), { recursive: true });
		const storage = await openNodeSqliteStorage(join(this.home, "durable", `${jobId}.sqlite`));
		const harness = await Harness.open(storage, { models, registry, env: ({ cwd }) => new StepExecutionEnv(cwd ?? req.cwd, commandEnv) }, ctx);
		this.open.add(harness);
		let timer: NodeJS.Timeout | undefined;
		try {
			const agent = { model, cwd: req.cwd, tools: CodingTools.tools!.filter((t) => req.tools.includes(t.name)) };
			const known = (await harness.snapshot(Sessions, ctx))?.ids[req.sessionId];
			let conv: Conversation;
			if (known === undefined) {
				conv = await harness.createConversation({
					ownership: { kind: "ownerless" }, agent,
					init: async (tx, id) => {
						(await tx.doc(Sessions)).ids[req.sessionId] = id;
					},
				}, ctx);
			} else {
				conv = (await harness.conversation(known as Conversation["id"], ctx))!;
				await conv.configure(agent, ctx);
			}
			// On resume crew has counted none of this session's spend (the cut-off attempt never returned), so count it all; a follow-up
			// says what crew counted (`countedUsd`, #231), also when it resumes a cut-off follow-up. A count above the session's spend is no refund.
			const costBefore = req.resume ? (req.countedUsd ?? 0) : await cost(harness, conv);

			// Resume: wait for the input a crash or close left unanswered; a run that already answered is not repeated.
			const pending = (await harness.inspect(ctx)).submissions.find((s) => s.conversationId === conv.id);
			if (!pending && req.resume && !req.followUp) {
				const answer = await lastAnswer(conv);
				if (answer) return counted({ text: answer, cost: await cost(harness, conv), toolCalls, ...refusals.result() });
			}
			const submission = pending ? (await harness.submission(pending.id, ctx))! : await conv.submit({ type: "input", content: req.prompt }, ctx);
			harness.resume();
			const limit = req.timeoutMs ?? this.timeoutMs;
			const waiting = submission.wait(ctx);
			waiting.catch(() => undefined); // after a timeout the close below rejects it; nobody waits any more
			const settled = await Promise.race([
				waiting,
				new Promise<never>((_, reject) => {
					timer = setTimeout(() => reject(new Error(`${req.role} step timed out after ${Math.round(limit / 60_000)} min`)), limit);
				}),
			]);
			if (settled.status !== "done" || settled.type !== "input") {
				const detail = typeof settled.detail === "string" ? settled.detail : (await harness.snapshot(LiveDoc, conv.id, ctx))?.runFailure?.detail;
				throw new Error(`durable run did not finish cleanly (${settled.status === "unanswered" ? settled.reason : settled.status}${detail ? `: ${detail}` : ""})`);
			}
			const entry = (await conv.entries({ minEntryId: settled.answer, maxEntryId: settled.answer }, 1, undefined, ctx)).items[0];
			const message = entry && AssistantEntry.is(entry) ? entry.model?.[0] : undefined;
			if (!message || message.role !== "assistant" || message.stopReason !== "stop") {
				throw new Error(`durable run did not finish cleanly (stopReason ${message && "stopReason" in message ? message.stopReason : "missing"})`);
			}
			const text = textOf(message.content);
			if (!text.trim()) throw new Error("durable run's final message has no text");
			return counted(withJevNote({ text, cost: Math.max(0, (await cost(harness, conv)) - costBefore), toolCalls, ...refusals.result() }, "durable engine", unavailable));
		} catch (e) {
			throw e instanceof Error ? counted(e) : e; // a failed step's commands are in the log too
		} finally {
			clearTimeout(timer);
			this.open.delete(harness);
			await harness.close(ctx);
		}
	}

	/** Stops every running step (their work stays pending in the job's database for a later resume). */
	async close(): Promise<void> {
		await Promise.all([...this.open].map((h) => h.close(ctx)));
	}
}

/** Spend of the conversation so far, from its `pi.usage` document. */
async function cost(harness: Harness, conv: Conversation): Promise<number> {
	const usage = await harness.snapshot(UsageDoc, conv.id, ctx);
	return [...Object.values(usage?.models ?? {}), ...Object.values(usage?.tools ?? {})].reduce((sum, u) => sum + (u.cost?.total ?? 0), 0);
}

/** Text of the newest entry when it is a clean final answer. */
async function lastAnswer(conv: Conversation): Promise<string | undefined> {
	const entry = (await conv.entries({}, 1, undefined, ctx)).items[0];
	const message = entry && AssistantEntry.is(entry) ? entry.model?.[0] : undefined;
	if (message?.role !== "assistant" || message.stopReason !== "stop") return undefined;
	return textOf(message.content).trim() ? textOf(message.content) : undefined;
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.filter((b: { type?: string }) => b?.type === "text").map((b: { text?: string }) => b.text ?? "").join("");
}

function readIf(file: string): string | undefined {
	return existsSync(file) ? readFileSync(file, "utf8") : undefined;
}

/** One line per skill: `- name: description (path to SKILL.md)`, from each `<dir>/<skill>/SKILL.md` front matter. */
function skillsList(dir: string): string | undefined {
	if (!existsSync(dir)) return undefined;
	const lines = readdirSync(dir, { withFileTypes: true })
		.filter((d) => d.isDirectory() && existsSync(join(dir, d.name, "SKILL.md")))
		.map((d) => {
			const file = join(dir, d.name, "SKILL.md");
			const head = readFileSync(file, "utf8").match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "";
			const field = (k: string) => head.match(new RegExp(`^${k}:\\s*(.+)$`, "m"))?.[1].trim();
			return `- ${field("name") ?? d.name}: ${field("description") ?? ""} (${file})`;
		});
	return lines.length ? `Skills: read a skill's SKILL.md before you use it.\n${lines.join("\n")}` : undefined;
}
