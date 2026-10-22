import { spawn } from "node:child_process";
import { SAFE_ARG, SAFE_PATH } from "./config.ts";
import type { Engine, StepRequest, StepResult } from "./types.ts";

/**
 * Runs one role step as a Pi process. Pi brings the user's logins, skills, house rules,
 * permission gate and router. Each step has its own saved Pi session (`--session-id`),
 * so a step that was cut off continues in the same conversation.
 *
 * - The prompt goes in on stdin, so no prompt text passes through any shell.
 * - CREW_ROLE is set, so the permission gate blocks every outbound command (push, PR, POST)
 *   inside the step: only the crew pushes, after a human approves.
 * - Every argument is checked against SAFE_ARG before it reaches cmd.exe on Windows.
 */
export class PiEngine implements Engine {
	private readonly command: string;
	private readonly timeoutMs: number;

	constructor(command = process.env.CREW_PI ?? (process.platform === "win32" ? "pi.cmd" : "pi"), timeoutMs = 45 * 60_000) {
		if (/["%!^&|<>]/.test(command)) throw new Error(`Unsafe CREW_PI path: ${command}`);
		this.command = command;
		this.timeoutMs = timeoutMs;
	}

	runStep(req: StepRequest): Promise<StepResult> {
		const args = ["--mode", "json", "--session-id", req.sessionId, "--model", req.model, "--tools", req.tools.join(","), "--print"];
		const bad = args.find((a) => !SAFE_ARG.test(a.replace(/,/g, "")));
		if (bad) return Promise.reject(new Error(`Refusing unsafe argument for pi: ${bad}`));
		if (req.skillsDir) {
			if (!SAFE_PATH.test(req.skillsDir)) return Promise.reject(new Error(`Refusing unsafe skills path: ${req.skillsDir}`));
			args.push("--no-skills", "--skill", req.skillsDir);
		}
		const isCmd = this.command.toLowerCase().endsWith(".cmd");
		// cmd /s /c strips one outer pair of quotes, so the inner quotes keep a path with spaces intact.
		// Every argument is quoted; validation above guarantees none contains a quote or % ! ^ characters.
		const line = [this.command, ...args].map((a) => `"${a}"`).join(" ");
		const [cmd, cmdArgs] = isCmd ? ["cmd.exe", ["/d", "/s", "/c", `"${line}"`]] : [this.command, args];
		return new Promise((resolve, reject) => {
			const child = spawn(cmd, cmdArgs, {
				cwd: req.cwd,
				windowsHide: true,
				windowsVerbatimArguments: isCmd,
				env: { ...process.env, CREW_ROLE: req.role },
			});
			let out = "";
			let err = "";
			const timer = setTimeout(() => {
				child.kill();
				reject(new Error(`${req.role} step timed out after ${this.timeoutMs / 60_000} min`));
			}, this.timeoutMs);
			child.stdout.on("data", (d) => (out += d));
			child.stderr.on("data", (d) => (err += d));
			child.on("error", (e) => {
				clearTimeout(timer);
				reject(e);
			});
			child.on("close", (code) => {
				clearTimeout(timer);
				try {
					const result = parsePiJson(out);
					if (code !== 0) return reject(new Error(`pi exited ${code}: ${(err || out).slice(-500)}`));
					resolve(result);
				} catch (e) {
					reject(e);
				}
			});
			child.stdin.end(req.prompt);
		});
	}
}

interface PiEvent {
	type?: string;
	message?: { role?: string; content?: unknown; stopReason?: string; errorMessage?: string; usage?: { cost?: { total?: number } } };
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.filter((b: { type?: string }) => b?.type === "text").map((b: { text?: string }) => b.text ?? "").join("");
}

/**
 * Final assistant text and total cost from Pi's JSON event stream.
 * Throws when the run did not finish cleanly: the final assistant message must exist,
 * have text, and end with stopReason "stop" (not error, aborted or length).
 */
export function parsePiJson(stream: string): StepResult {
	let cost = 0;
	let last: PiEvent["message"] | undefined;
	for (const line of stream.split(/\r?\n/)) {
		if (!line.startsWith("{")) continue;
		let ev: PiEvent;
		try {
			ev = JSON.parse(line);
		} catch {
			continue;
		}
		if (ev.type !== "message_end" || ev.message?.role !== "assistant") continue;
		cost += ev.message.usage?.cost?.total ?? 0;
		last = ev.message;
	}
	if (!last) throw new Error("pi produced no assistant message");
	if (last.stopReason !== "stop") {
		throw new Error(`pi run did not finish cleanly (stopReason ${last.stopReason ?? "missing"}${last.errorMessage ? `: ${last.errorMessage}` : ""})`);
	}
	const text = textOf(last.content);
	if (!text.trim()) throw new Error("pi's final message has no text");
	return { text, cost };
}
