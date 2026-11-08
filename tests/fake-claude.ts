import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A fake `claude` for the Claude Code engine's tests (#172), no real Claude Code needed. It writes its argv, env and stdin to
 * `<FAKE_CLAUDE_OUT>.json`, then replays the NDJSON in FAKE_CLAUDE_STREAM (by default tests/fixtures/claude-2.1.319-step.jsonl, hand-made
 * from the shapes of the phase 0 runs on 2.1.319). As Claude Code does, it runs the PreToolUse hook from the `--settings` file (exec form)
 * for each `tool_use` after it prints it, records each answer in `<FAKE_CLAUDE_OUT>.hooks.jsonl` and, with `--include-hook-events`,
 * prints the `hook_started` and `hook_response` events (the shape of 2.1.319's `system` hook events), before the tool's result.
 * - FAKE_CLAUDE_SKIP: a tool_use id whose hook it does not run (a call the gate never saw);
 * - FAKE_CLAUDE_NO_HOOK_EVENTS: it runs the hook but prints no hook events;
 * - FAKE_CLAUDE_HANG: after the init event it waits forever (a step that is killed); FAKE_CLAUDE_HANG_EARLY: before any output;
 * - FAKE_CLAUDE_BIG: it prints one line of this many bytes first;
 * - FAKE_CLAUDE_IN_USE: with --session-id it fails as 2.1.319 does for a session that exists ("Session ID ... is already in use");
 *   `late`: it first replays the stream (hooks too) but its result event, then fails so;
 * - FAKE_CLAUDE_EXIT: its exit code;
 * - FAKE_CLAUDE_INIT: JSON lists added to its init event (`plugins`, `skills`), which it otherwise fills as 2.1.319 does.
 * Every call's argv, env and stdin are also appended to `<FAKE_CLAUDE_OUT>.calls.jsonl`. `plugin`: the files of its `--plugin-dir` as it
 * started, by path inside it, with their text (crew deletes the folder when the step ends, #195).
 * `$CWD`, `$SESSION` and `$PLUGIN` in the stream become the step's folder, its `--session-id`/`--resume` value and its `--plugin-dir`.
 */
const SCRIPT = `
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { resolve } from "node:path";
// The input 2.1.319's hooks get: its zod coercions ("true"/"false", numeric strings), Edit's replace_all default, and the file paths
// rewritten (trim, ~, resolved against the folder) by backfillObservableInput. Its own table, so a field crew's table lacks fails.
const observable = (name, input) => {
	const out = { ...(name === "Edit" ? { replace_all: false } : {}), ...input };
	for (const k of { Edit: ["replace_all"], Bash: ["run_in_background", "dangerouslyDisableSandbox"], Grep: ["-i", "-n", "-o", "multiline"] }[name] ?? []) if (out[k] === "true" || out[k] === "false") out[k] = out[k] === "true";
	for (const k of { Bash: ["timeout"], Read: ["offset", "limit"], Grep: ["-A", "-B", "-C", "context", "head_limit", "offset"] }[name] ?? []) if (typeof out[k] === "string" && /^[-+]?\\d+(\\.\\d+)?$/.test(out[k].trim())) out[k] = Number(out[k]);
	for (const k of ["file_path", "notebook_path"]) if (typeof out[k] === "string") out[k] = resolve(process.cwd(), out[k].trim().replace(/^~(?=$|[\\\\/])/, homedir()));
	return out;
};
const args = process.argv.slice(2);
const out = process.env.FAKE_CLAUDE_OUT;
const value = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const files = (dir) => Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => {
	const p = d.parentPath + "/" + d.name;
	return [p.slice(dir.length + 1).replaceAll("\\\\", "/"), readFileSync(p, "utf8")];
}));
const call = JSON.stringify({ args, env: process.env, stdin: readFileSync(0, "utf8"), cwd: process.cwd(), plugin: value("--plugin-dir") ? files(value("--plugin-dir")) : {} });
writeFileSync(out + ".json", call);
appendFileSync(out + ".calls.jsonl", call + "\\n");
const late = process.env.FAKE_CLAUDE_IN_USE === "late" && value("--session-id");
if (process.env.FAKE_CLAUDE_IN_USE && process.env.FAKE_CLAUDE_IN_USE !== "late" && value("--session-id")) {
	process.stderr.write("Error: Session ID " + value("--session-id") + " is already in use.\\n");
	process.exit(1);
}
const hook = JSON.parse(readFileSync(value("--settings"), "utf8")).hooks.PreToolUse[0].hooks[0];
const esc = (s) => JSON.stringify(s).slice(1, -1);
if (process.env.FAKE_CLAUDE_HANG_EARLY) setInterval(() => undefined, 1000);
if (process.env.FAKE_CLAUDE_BIG) process.stdout.write("x".repeat(Number(process.env.FAKE_CLAUDE_BIG)) + "\\n");
const lines = readFileSync(process.env.FAKE_CLAUDE_STREAM, "utf8").replaceAll("$CWD", esc(process.cwd())).replaceAll("$SESSION", value("--session-id") ?? value("--resume")).replaceAll("$PLUGIN", esc(value("--plugin-dir"))).split("\\n").filter(Boolean);
const events = args.includes("--include-hook-events") && !process.env.FAKE_CLAUDE_NO_HOOK_EVENTS;
let hooks = 0;
for (const l of process.env.FAKE_CLAUDE_HANG_EARLY ? [] : lines) {
	const ev = JSON.parse(l);
	if (late && ev.type === "result") continue;
	if (ev.type === "system" && ev.subtype === "init") {
		// As 2.1.319 lists them with crew's settings: the plugin's skills and its built-in doctor, crew's plugin and two built-ins; FAKE_CLAUDE_INIT adds to it.
		const plugin = value("--plugin-dir");
		ev.skills = [...readdirSync(plugin + "/skills").map((n) => "crew-roles:" + n), "doctor"];
		ev.plugins = [{ name: "crew-roles", path: plugin, source: "crew-roles@inline", version: "1.0.0" }, ...["agents-md", "privacy"].map((n) => ({ name: "cc-plugin-" + n, path: "builtin", source: "cc-plugin-" + n + "@builtin" }))];
		const extra = JSON.parse(process.env.FAKE_CLAUDE_INIT ?? "{}");
		for (const k of Object.keys(extra)) ev[k] = [...ev[k], ...extra[k]];
		process.stdout.write(JSON.stringify(ev) + "\\n");
		if (process.env.FAKE_CLAUDE_HANG) { // "after the init event it waits forever", as documented above
			setInterval(() => undefined, 1000);
			break;
		}
		continue;
	}
	process.stdout.write(l + "\\n");
	for (const b of ev.type === "assistant" ? ev.message.content : []) {
		if (b.type !== "tool_use" || b.id === process.env.FAKE_CLAUDE_SKIP) continue;
		const r = spawnSync(hook.command, hook.args, { input: JSON.stringify({ session_id: "s", transcript_path: "/t", cwd: process.cwd(), permission_mode: "dontAsk", hook_event_name: "PreToolUse", tool_name: b.name, tool_input: observable(b.name, b.input), tool_use_id: b.id }), encoding: "utf8", env: process.env, timeout: hook.timeout * 1000 });
		appendFileSync(out + ".hooks.jsonl", JSON.stringify({ id: b.id, status: r.status, stdout: r.stdout, stderr: r.stderr }) + "\\n");
		const hook_id = "hook-" + ++hooks;
		const name = "PreToolUse:" + b.name;
		if (events) process.stdout.write(JSON.stringify({ type: "system", subtype: "hook_started", hook_id, hook_name: name, hook_event: "PreToolUse" }) + "\\n" + JSON.stringify({ type: "system", subtype: "hook_response", hook_id, hook_name: name, hook_event: "PreToolUse", output: r.stdout, stdout: r.stdout, stderr: r.stderr, exit_code: r.status, outcome: r.status === 0 ? "success" : "error" }) + "\\n");
	}
	if (ev.type === "system" && process.env.FAKE_CLAUDE_HANG) {
		setInterval(() => undefined, 1000);
		break;
	}
}
if (late) {
	process.stderr.write("Error: Session ID " + value("--session-id") + " is already in use.\\n");
	process.exitCode = 1;
} else if (!process.env.FAKE_CLAUDE_HANG) process.exitCode = Number(process.env.FAKE_CLAUDE_EXIT ?? 0);
`;

export const STEP_STREAM = join(import.meta.dirname, "fixtures", "claude-2.1.319-step.jsonl");

/** A folder with the fake `claude`, a northernaut-pi checkout (the gate fixture as its rules, two skills and `release`), and a project. */
/**
 * `claude`: on Windows a `claude.cmd` that runs the script with Node (so the engine's cmd.exe path and its quoting run too), elsewhere a
 * script with a #! line. `script`: the script itself, for a test that starts it with Node.
 */
export function fakeClaudeSetup(): { dir: string; claude: string; script: string; piRepo: string; project: string; home: string; out: string } {
	const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "crew-fake-claude-")));
	const script = join(dir, "claude.mjs");
	writeFileSync(script, SCRIPT);
	const claude = join(dir, process.platform === "win32" ? "claude.cmd" : "claude");
	writeFileSync(claude, process.platform === "win32" ? `@"${process.execPath}" "${script}" %*\r\n` : `#!${process.execPath}\n${SCRIPT}`, { mode: 0o755 });
	const piRepo = join(dir, "npi");
	mkdirSync(join(piRepo, "extensions", "lib"), { recursive: true });
	copyFileSync(join(import.meta.dirname, "fixtures", "gate-rules.ts"), join(piRepo, "extensions", "lib", "gate-rules.ts"));
	for (const s of ["planner", "reviewer", "release"]) {
		mkdirSync(join(piRepo, "skills", s), { recursive: true });
		writeFileSync(join(piRepo, "skills", s, "SKILL.md"), `---\nname: ${s}\ndescription: The ${s} skill.\n---\n\n# ${s}\n`);
	}
	const project = join(dir, "project");
	mkdirSync(project);
	writeFileSync(join(project, "README.md"), "# demo\n");
	const home = join(dir, "home");
	mkdirSync(join(home, "claude"), { recursive: true });
	writeFileSync(join(home, "claude", ".credentials.json"), "{}"); // a login, by its file
	return { dir, claude, script, piRepo, project, home, out: join(dir, "out") };
}
