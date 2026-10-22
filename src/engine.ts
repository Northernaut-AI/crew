import { spawn } from "node:child_process";
import type { Engine, StepRequest, StepResult } from "./types.ts";

/**
 * Runs one role step as a Pi process. Pi brings the user's logins, skills, house rules,
 * permission gate and router. Each step has its own saved Pi session (`--session-id`),
 * so a step that was cut off continues in the same conversation.
 *
 * The prompt goes in on stdin, so no prompt text passes through shell quoting.
 */
export class PiEngine implements Engine {
	private readonly command: string;
	private readonly timeoutMs: number;

	constructor(command = process.env.CREW_PI ?? (process.platform === "win32" ? "pi.cmd" : "pi"), timeoutMs = 45 * 60_000) {
		this.command = command;
		this.timeoutMs = timeoutMs;
	}

	runStep(req: StepRequest): Promise<StepResult> {
		const args = ["--mode", "json", "--session-id", req.sessionId, "--model", req.model, "--tools", req.tools.join(","), "--print"];
		return new Promise((resolve, reject) => {
			// pi is a .cmd shim on Windows: run it through cmd.exe explicitly (args contain no spaces or quotes).
			const [cmd, cmdArgs] = this.command.endsWith(".cmd") ? ["cmd.exe", ["/d", "/s", "/c", this.command, ...args]] : [this.command, args];
			const child = spawn(cmd, cmdArgs, { cwd: req.cwd, windowsHide: true });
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
				const result = parsePiJson(out);
				if (code !== 0 && !result.text) return reject(new Error(`pi exited ${code}: ${err.slice(-500) || out.slice(-500)}`));
				resolve(result);
			});
			child.stdin.end(req.prompt);
		});
	}
}

/** Final assistant text and total cost from Pi's JSON event stream. */
export function parsePiJson(stream: string): StepResult {
	let text = "";
	let cost = 0;
	for (const line of stream.split(/\r?\n/)) {
		if (!line.startsWith("{")) continue;
		let ev: { type?: string; message?: { role?: string; content?: unknown; usage?: { cost?: { total?: number } } } };
		try {
			ev = JSON.parse(line);
		} catch {
			continue;
		}
		if (ev.type !== "message_end" || ev.message?.role !== "assistant") continue;
		cost += ev.message.usage?.cost?.total ?? 0;
		const content = ev.message.content;
		const t =
			typeof content === "string"
				? content
				: Array.isArray(content)
					? content.filter((b: { type?: string }) => b?.type === "text").map((b: { text?: string }) => b.text ?? "").join("")
					: "";
		if (t.trim()) text = t;
	}
	return { text, cost };
}
