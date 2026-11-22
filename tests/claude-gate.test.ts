import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { type ClaudeGateContext, claudeDecision, contextFromEnv, gateLogLine, inputDigest, startsAgent } from "../src/engines/claude-gate.ts";
import { MAX_ASK_CHARS } from "../src/engines/durable-gate.ts";
import { CREW_ALWAYS_TIER2 } from "../src/tier2-lists.ts";
import * as rules from "./fixtures/gate-rules.ts";
import { tempDir } from "./helpers/temp.ts";

/** #172: crew's gate for Claude Code tool calls, as a function and as the hook process Claude Code runs. */
const tmp = tempDir("crew-claude-gate-");
const home = join(tmp, "home");
const root = join(home, "worktrees", "j1");
const plugin = join(home, "claude-steps", "j1-worker-r1", "crew-roles-plugin");
mkdirSync(join(root, "src"), { recursive: true });
mkdirSync(join(plugin, "skills", "planner"), { recursive: true });
writeFileSync(join(root, "README.md"), "# demo\n");
writeFileSync(join(plugin, "skills", "planner", "SKILL.md"), "---\nname: planner\n---\n");
mkdirSync(join(home, "panel"), { recursive: true });
writeFileSync(join(home, "panel", "token"), "secret");
symlinkSync(join(home, "panel"), join(root, "panel-link"), "junction"); // a folder link Windows makes with no admin right; elsewhere a plain symlink

const ctx = (over: Partial<ClaudeGateContext> = {}): ClaudeGateContext => ({
	role: "worker", root, pluginDir: plugin, skills: ["crew-roles:planner"], crewHome: home,
	allowedCommands: [], grantedCommands: [], tier2Globs: [...CREW_ALWAYS_TIER2], tier2Exclude: [], ...over,
});
const decide = (tool: string, input: unknown, over: Partial<ClaudeGateContext> = {}, cwd: unknown = root) => claudeDecision({ tool, input, cwd }, ctx(over), rules);
const bash = (command: string, over: Partial<ClaudeGateContext> = {}) => decide("Bash", { command, description: "x" }, over);

describe("claudeDecision: the tool map (#172)", () => {
	test("Bash goes to the gate as bash with its command", () => {
		assert.equal(bash("ls"), undefined, "read-only");
		assert.match(bash("git push origin crew/x") ?? "", /^crew worker may not send work outside/, "outbound");
		assert.match(bash("rm -rf src") ?? "", /^Dangerous command \(blocked: no UI to confirm\)/, "dangerous");
		assert.match(bash("npm test > package.json", { allowedCommands: ["npm test"] }) ?? "", /^Command touches Tier 2/, "Tier 2, even when allowed");
		assert.match(bash(`cat ${join(home, "panel", "token")}`) ?? "", /may not read or change crew's own state/, "crew state");
		assert.match(bash("echo a > f") ?? "", /^Unchecked command \(blocked: no UI to confirm\): echo a > f$/, "no Jev: unchecked is refused");
		assert.equal(bash("npm test", { allowedCommands: ["npm test"] }), undefined, "an allowed command");
	});

	test("Claude Code's `cd \"<project>\" &&` prefix: a read-only compound command runs, a `cd` elsewhere is no read, a quoted writing option is Tier 2 (northernaut-pi bfd6f12)", () => {
		const cd = `cd "${root.replaceAll("\\", "/")}" &&`; // as Claude Code writes it on Windows too: forward slashes
		assert.equal(bash(`${cd} ls && cat package.json`), undefined, "no Tier 2 refusal for a read");
		assert.equal(bash(`${cd} cat pi`), undefined, "a read-only compound command starts no agent");
		assert.equal(startsAgent(`${cd} cat pi`, rules), "names a nested agent (claude or pi)", "with no root: the single-command reading, as before");
		assert.equal(startsAgent(`${cd} cat pi`, rules, root), undefined);
		assert.match(bash(`${cd} pi --print x`) ?? "", /names a nested agent/, "not read-only: the agent check runs");
		assert.equal(bash("cd sub && git status"), "Unchecked command (blocked: no UI to confirm): cd sub && git status");
		assert.match(bash("git diff '--output=package.json'") ?? "", /^Command touches Tier 2 or unchecked path\(s\): package\.json /);
	});

	test("a grant allows only the exact command", () => {
		const granted = { grantedCommands: ["npm run build"] };
		assert.equal(bash("npm run build", granted), undefined);
		assert.equal(bash("  npm run build ", granted), undefined, "trimmed, as the gate compares it");
		assert.match(bash("npm run build --watch", granted) ?? "", /^Unchecked command/);
	});

	test("a Bash command that starts claude or pi is refused, also when granted; a read-only one that names them is not", () => {
		for (const c of ["claude -p hi", "cd src && pi --print x", "/opt/claude-code/bin/claude --resume x", "npx @anthropic-ai/claude-code -p x", "npx '@anthropic-ai/claude-code' -p x", "$(which claude) -p x", "env FOO=1 pi.cmd -p", "node -e \"spawn('claude')\"", "cl''aude -p hi", 'c""laude -p hi', "c\\laude -p hi", "'claude' -p hi", "C:\\tools\\claude.exe -p hi", "sh -c 'p\\i --print'", "cd pi && npm test", "cla\\\nude -p hi", "cla\\\r\nude -p hi", "./node_modules/.bin/cl*de -p hi", "/usr/bin/p? --print", "./cl[a]ude -p hi", "C:\\bin\\claude.e*e -p", "./[!x]i -p",
			"{c,}laude -p hi", "cl{a,}ude -p hi", "{claude,x} -p hi", "cl``aude -p hi", "cl`true`aude -p hi", "cl[^x]ude -p hi", "cl[[:alpha:]]ude -p hi", "cl@(a)ude -p hi",
			"x=cla; y=ude; $x$y -p hi", "$'cl\\x61ude' -p hi", "${A:-claude} -p", "$(printf claude) -p", "cl+(a)ude -p", "cl[]a]ude -p", "cl[[x]]ude -p", "cl[x[:alpha:]]ude -p", "cl[x[.a.]]ude -p", "cl[x[=a=]]ude -p",
			"git -c alias.x='!claude' x", "vim -c ':!claude'", "ex -c '!claude'", "less +!claude x"]) {
			assert.match(bash(c, { grantedCommands: [c] }) ?? "", /may not run a command that (names a nested agent \(claude or pi\): an agent would run with no crew gate|uses .*, which crew cannot check for a nested agent: (crew could not check it for an agent|an agent would run with no crew gate))/, `${c}: refused, also when granted`);
		}
		// The refusal names its reason.
		for (const [c, why] of [["claude -p hi", "names a nested agent (claude or pi)"], ["$x -p", "uses a $ expansion, which crew cannot check for a nested agent"], ["{c,}laude -p", "uses a brace group, which crew cannot check for a nested agent"], ["cl`true`aude", "uses a backtick, which crew cannot check for a nested agent"], ["cl@(a)ude", "uses an extglob, which crew cannot check for a nested agent"], ["cl[^x]ude", "uses a bracket expression, which crew cannot check for a nested agent"]]) {
			assert.equal(startsAgent(c, rules), why, c);
			// #337: the tail says what crew saw: an agent word ("an agent would run"), or only syntax it cannot check.
			const tail = c === "$x -p" ? "crew could not check it for an agent, so it refuses it" : c === "claude -p hi" ? "an agent would run with no crew gate" : undefined;
			if (tail) assert.equal(bash(c, { grantedCommands: [c] }), `crew worker may not run a command that ${why}: ${tail}: ${c}`);
			else assert.match(bash(c, { grantedCommands: [c] }) ?? "", new RegExp(`^crew worker may not run a command that ${why.replace(/[$()]/g, "\\$&")}: `));
		}
		for (const c of ["grep -rn claude src", "ls", "cat README.md"]) assert.equal(bash(c), undefined, c);
		assert.ok(!startsAgent("npm test -- --grep pipeline", rules), "a word that only contains pi is no agent");
		assert.ok(!startsAgent("npm run build -- src/*.ts", rules), "a glob that matches no agent's name is none");
		for (const c of ["ls src/*.ts", 'npm test -- --grep "a b"', "test -f x", "node --test tests/a.test.ts", "git commit -m 'fix [the] thing'", "[ -f x ] && echo y", "npm test -- --grep '[unclosed'", "node scripts/check.js app/[...slug]/page.tsx", "git -c core.pager=less log -1"]) {
			assert.ok(!startsAgent(c, rules), c);
			assert.equal(bash(c, { grantedCommands: [c] }), undefined, `${c}: granted, it runs`);
		}
	});

	test("Edit, Write and NotebookEdit go to the gate as edit/write with their path", () => {
		assert.equal(decide("Edit", { file_path: join(root, "src", "a.ts"), old_string: "a", new_string: "b" }), undefined);
		assert.equal(decide("Write", { file_path: "src/b.ts", content: "x" }), undefined);
		assert.match(decide("Write", { file_path: join(root, ".github", "workflows", "ci.yml"), content: "x" }) ?? "", /^Tier 2 file \(blocked: no UI to confirm\): \.github\/workflows\/ci\.yml/);
		assert.match(decide("NotebookEdit", { notebook_path: join(root, "package.json"), new_source: "x" }) ?? "", /^Tier 2 file .*package\.json/);
		assert.match(decide("Edit", { file_path: join(tmp, "elsewhere.ts"), old_string: "a", new_string: "b" }) ?? "", /outside the project/);
		assert.match(decide("Write", { content: "x" }) ?? "", /^File change with no path/);
	});

	test("an Edit of .claude/settings.json is refused (#193)", () => {
		assert.match(decide("Edit", { file_path: join(root, ".claude", "settings.json"), old_string: "a", new_string: "b" }) ?? "", /^Tier 2 file .*\.claude\/settings\.json/);
		assert.match(decide("Write", { file_path: join(root, "CLAUDE.md"), content: "x" }) ?? "", /^Tier 2 file .*CLAUDE\.md/);
	});

	test("Read, Glob and Grep stay inside the project and crew's skills; your skill folders are not readable, only their copies (#195)", () => {
		const yours = join(tmp, "allowlisted-plugin");
		mkdirSync(join(yours, "skills", "helper"), { recursive: true });
		writeFileSync(join(yours, "skills", "helper", "SKILL.md"), "---\nname: helper\n---\n");
		assert.equal(decide("Read", { file_path: join(root, "README.md") }), undefined);
		assert.equal(decide("Glob", { pattern: "**/*.ts" }), undefined, "no path: the project");
		assert.equal(decide("Glob", { pattern: `${root}/src/**/*.ts` }), undefined, "an absolute pattern inside the project");
		assert.equal(decide("Grep", { pattern: "demo", path: root, glob: "*.md" }), undefined);
		assert.equal(decide("Read", { file_path: join(plugin, "skills", "planner", "SKILL.md") }), undefined, "crew's own copy of the skills");
		assert.equal(decide("Glob", { pattern: "**/SKILL.md", path: plugin }), undefined);
		assert.match(decide("Read", { file_path: join(yours, "skills", "helper", "SKILL.md") }) ?? "", /may read only inside the project/, "the source of an allowlisted skill: refused");
		assert.match(decide("Glob", { pattern: "**/SKILL.md", path: join(homedir(), ".claude") }) ?? "", /may read only inside the project/, "~/.claude: refused");
		assert.match(decide("Read", { file_path: join(homedir(), ".claude", "skills", "x", "SKILL.md") }) ?? "", /may read only inside the project/, "~/.claude/skills: refused");
	});

	test("a project root reached through a link (a junction, an 8.3 name, macOS /var): reads through harmless in-project links run, a link to a token config is still refused (#255)", { skip: process.platform === "win32" ? "a plain Windows account cannot create file links" : false }, () => {
		const proj = join(tmp, "real-proj");
		mkdirSync(join(proj, "nested", ".git"), { recursive: true });
		writeFileSync(join(proj, "ok.ts"), "export {};\n");
		writeFileSync(join(proj, "nested", ".git", "config"), '[remote "origin"]\n\turl = https://x-access-token:ghp_notarealtoken0000@github.com/o/r.git\n');
		symlinkSync(join(proj, "ok.ts"), join(proj, "okl"));
		symlinkSync(join(home, "panel"), join(proj, "panel-link"), "junction");
		symlinkSync(join(proj, "nested", ".git", "config"), join(proj, "tokl"));
		const linked = join(tmp, "via-link");
		symlinkSync(proj, linked, "junction");
		const at = (tool: string, input: Record<string, unknown>) => claudeDecision({ tool, input, cwd: linked }, ctx({ root: linked }), rules);
		assert.equal(at("Read", { file_path: join(linked, "okl") }), undefined, "Read of a link to a normal file");
		assert.equal(at("Grep", { pattern: "export", path: join(linked, "okl") }), undefined, "Grep of it");
		assert.equal(at("Read", { file_path: "okl" }), undefined, "a relative path from the linked root");
		assert.equal(at("Read", { file_path: join(linked, "ok.ts") }), undefined, "no link inside the project");
		for (const tool of ["Read", "Grep"]) assert.match(at(tool, tool === "Read" ? { file_path: join(linked, "tokl") } : { pattern: "x", path: join(linked, "tokl") }) ?? "", /Credential file|token/i, `${tool}: a link to a git config with a token URL`);
		assert.match(at("Read", { file_path: join(linked, "panel-link", "token") }) ?? "", /may read only inside the project/, "a link out of the project");
		const out = join(tmp, "outside-proj");
		mkdirSync(out, { recursive: true });
		writeFileSync(join(out, "f.txt"), "x");
		symlinkSync(join(out, "f.txt"), join(proj, "outl"));
		assert.match(at("Read", { file_path: join(linked, "outl") }) ?? "", /may read only inside the project/, "a link to a file outside the real root");
	});

	test("a Read of ~/.claude/.credentials.json, of ../../panel/token and of the rest of the crew home is refused", () => {
		assert.match(decide("Read", { file_path: "~/.claude/.credentials.json" }) ?? "", /may read only inside the project/);
		assert.match(decide("Read", { file_path: join(homedir(), ".claude", ".credentials.json") }) ?? "", /may read only inside the project/);
		assert.match(decide("Read", { file_path: "../../panel/token" }) ?? "", /may read only inside the project/);
		assert.match(decide("Read", { file_path: join(home, "settings.json") }) ?? "", /may read only inside the project/);
		assert.match(decide("Read", { file_path: join(root, "panel-link", "token") }) ?? "", /may read only inside the project/, "a symlink out of the project");
		assert.match(decide("Read", { file_path: "~root/x" }) ?? "", /may read only inside the project/, "~user cannot be checked");
		assert.match(decide("Grep", { pattern: "secret", path: join(home, "panel") }) ?? "", /may read only inside the project/);
		assert.match(decide("Glob", { pattern: "../../panel/*" }) ?? "", /Glob pattern with \.\. or a brace group/);
		assert.match(decide("Glob", { pattern: `${home}/panel/*` }) ?? "", /may read only inside the project/);
		assert.match(decide("Glob", { pattern: "~/.ssh/*" }) ?? "", /Glob pattern from ~ cannot be checked/);
		assert.match(decide("Grep", { pattern: "x", glob: "../*" }) ?? "", /Grep glob with \.\. or a brace group crew cannot check is refused/);
		for (const pattern of ["{..,src}/*", "{src,..}/*", "src/{x,../..}/*", "a..b/*"]) {
			assert.match(decide("Glob", { pattern }) ?? "", /Glob pattern with \.\. or a brace group/, pattern);
			assert.match(decide("Grep", { pattern: "x", glob: pattern }) ?? "", /Grep glob with \.\. or a brace group/, pattern);
		}
		for (const pattern of ["{/etc,src}/*", "{src,~/.ssh}/*", "src/{x,/etc/passwd}", "{a,C:\\Users}/x", ".{.,}/*", "{.,}./*", "{.,a}{.,b}/*", "src/.{.,}/.{.,}/panel/*", "{a,{b,c}}/*", "{a,}/*", "{a,b/*", "{~,x}/.ssh/*"]) {
			assert.match(decide("Glob", { pattern }) ?? "", /brace group crew cannot check is refused/, pattern);
			assert.match(decide("Grep", { pattern: "x", glob: pattern }) ?? "", /brace group crew cannot check is refused/, pattern);
		}
		for (const pattern of ["src/**/*.{ts,js}", "{src,tests}/**", "src/*.{ts,js}"]) {
			assert.equal(decide("Glob", { pattern }), undefined, `${pattern}: an ordinary brace group`);
			// A Grep `**` can name node_modules or .git, which the gate's walk never enters (review I1 of #243): refused for that, not its braces.
			if (pattern.endsWith("/**")) assert.match(decide("Grep", { pattern: "x", glob: pattern }) ?? "", /^a Grep glob that can name node_modules or \.git/, pattern);
			else assert.equal(decide("Grep", { pattern: "x", glob: pattern }), undefined, pattern);
		}
		assert.match(decide("Read", {}) ?? "", /Read call with no path/);
		assert.match(decide("Read", { file_path: join(root, "README.md"), note: `${home}/panel/token` }) ?? "", /may not read or change crew's own state/, "crew state named anywhere in the input");
	});

	test("Skill loads only crew's skills, by their full name", () => {
		assert.equal(decide("Skill", { skill: "crew-roles:planner" }), undefined);
		for (const s of ["planner", "crew-roles:release", "update-config", undefined]) assert.match(decide("Skill", { skill: s }) ?? "", /may load only crew's skills \(crew-roles:planner\)/, String(s));
	});

	test("every other tool name is refused", () => {
		for (const t of ["Agent", "Task", "WebFetch", "WebSearch", "Config", "PowerShell", "TodoWrite", "mcp__x__y", "mcp__arc__get_component", "Unknown"]) {
			assert.equal(decide(t, {}), `tool not allowed in a crew step: ${t}`, t);
		}
	});

	test("no input object, or a working folder that moved, is refused", () => {
		assert.match(decide("Read", "x") ?? "", /has no input to check/);
		assert.match(decide("Bash", { command: "ls" }, {}, join(root, "src")) ?? "", /working folder is .*src, not .*: crew checks tool calls only from the project folder/);
		assert.match(decide("Bash", { command: "ls" }, {}, null) ?? "", /working folder/, "none given");
	});

	test("contextFromEnv reads the lists as the Pi gate does, and throws when a value is missing", () => {
		const env = { CREW_ROLE: "worker", CREW_HOME: home, CREW_CLAUDE_ROOT: root, CREW_CLAUDE_PLUGIN: plugin, CREW_CLAUDE_SKILLS: '["crew-roles:planner"]', CREW_ALLOWED_COMMANDS: '["npm test"]', CREW_GRANTED_COMMANDS: "not json", CREW_TIER2_GLOBS: '[" web/** "]' };
		assert.deepEqual(contextFromEnv(env, rules), { role: "worker", root, pluginDir: plugin, crewHome: home, skills: ["crew-roles:planner"], allowedCommands: ["npm test"], grantedCommands: [], tier2Globs: ["web/**"], tier2Exclude: [] });
		for (const k of ["CREW_ROLE", "CREW_HOME", "CREW_CLAUDE_ROOT", "CREW_CLAUDE_PLUGIN"]) assert.throws(() => contextFromEnv({ ...env, [k]: "" }, rules), new RegExp(`${k} is not set`));
		assert.throws(() => contextFromEnv({ ...env, CREW_CLAUDE_ROOT: "rel" }, rules), /must be absolute/);
	});

	test("a log line keeps a Bash command as the gate compares it, cut to MAX_ASK_CHARS + 1", () => {
		assert.deepEqual(gateLogLine("t1", "Bash", undefined, { command: " ls " }), { tool_use_id: "t1", tool: "Bash", decision: "allow", command: "ls", tooLong: false, input: inputDigest({ command: " ls " }) });
		const long = gateLogLine("t2", "Bash", "no", { command: "x".repeat(MAX_ASK_CHARS + 5) });
		assert.equal(long.command?.length, MAX_ASK_CHARS + 1);
		assert.equal(long.tooLong, true);
		assert.deepEqual(gateLogLine("t3", "Read", "no", { file_path: "/x" }), { tool_use_id: "t3", tool: "Read", decision: "deny", reason: "no", input: inputDigest({ file_path: "/x" }) });
		// The input as the gate saw it, per key, whatever the order of nested keys (#195).
		assert.deepEqual(inputDigest({ a: { x: 1, y: [2, { p: 1, q: 2 }] } }), inputDigest({ a: { y: [2, { q: 2, p: 1 }], x: 1 } }));
		assert.notDeepEqual(inputDigest({ command: "ls" }), inputDigest({ command: "ls -a" }));
		assert.deepEqual(Object.keys(inputDigest("text")), [""], "an input that is not an object");
	});
});

/** The snapshot as ClaudeEngine copies it: the hook, its imports and the gate rules, in a folder outside the repo. */
function snapshot(withRules = true): string {
	const dir = tempDir("crew-gate-snap-");
	for (const f of ["claude-gate-hook.ts", "claude-gate.ts", "claude-read.ts", "durable-gate.ts", "env-readers.ts", "gate-probes.ts", "refusals.ts"]) copyFileSync(join(import.meta.dirname, "..", "src", "engines", f), join(dir, f));
	if (withRules) copyFileSync(join(import.meta.dirname, "fixtures", "gate-rules.ts"), join(dir, "gate-rules.ts"));
	writeFileSync(join(dir, "package.json"), '{ "type": "module" }\n');
	return dir;
}

describe("the hook as a process (#172)", () => {
	const log = join(tmp, "gate-log.jsonl");
	const env = { ...process.env, CREW_ROLE: "worker", CREW_HOME: home, CREW_CLAUDE_ROOT: root, CREW_CLAUDE_PLUGIN: plugin, CREW_CLAUDE_SKILLS: '["crew-roles:planner"]', CREW_CLAUDE_GATE_LOG: log };
	const run = (hook: string, stdin: string, over: NodeJS.ProcessEnv = {}) => {
		const r = spawnSync(process.execPath, [hook], { input: stdin, encoding: "utf8", env: { ...env, ...over }, cwd: tmp });
		const out = r.stdout.trim() ? (JSON.parse(r.stdout) as { hookSpecificOutput: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string } }).hookSpecificOutput : undefined;
		return { status: r.status, out, stderr: r.stderr };
	};
	const call = (tool: string, input: unknown, id: string) => JSON.stringify({ session_id: "s", transcript_path: "/t", cwd: root, permission_mode: "dontAsk", hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: id });
	const snap = snapshot();
	const hook = join(snap, "claude-gate-hook.ts");

	test("an allow exits 0 with the allow; a deny exits 2 with the deny and its reason; one log line per call", () => {
		rmSync(log, { force: true });
		const ok = run(hook, call("Read", { file_path: join(root, "README.md") }, "toolu_1"));
		assert.equal(ok.status, 0, ok.stderr);
		assert.deepEqual({ ...ok.out, permissionDecisionReason: "" }, { hookEventName: "PreToolUse", permissionDecision: "allow", permissionDecisionReason: "" });
		const no = run(hook, call("Bash", { command: "git push origin main" }, "toolu_2"));
		assert.equal(no.status, 2);
		assert.equal(no.out?.permissionDecision, "deny");
		assert.match(no.out?.permissionDecisionReason ?? "", /^crew worker may not send work outside/);
		assert.match(no.stderr, /may not send work outside/, "the reason on stderr too: Claude Code reads it there for exit 2");
		const agent = run(hook, call("Agent", { prompt: "x" }, "toolu_3"));
		assert.equal(agent.status, 2);
		const lines = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
		assert.deepEqual(lines.map((l) => [l.tool_use_id, l.tool, l.decision]), [["toolu_1", "Read", "allow"], ["toolu_2", "Bash", "deny"], ["toolu_3", "Agent", "deny"]]);
		assert.equal(lines[1].command, "git push origin main");
	});

	test("bad stdin, missing rules, a missing env value or no log: a deny with exit 2", () => {
		for (const bad of ["", "not json", "[]", JSON.stringify({ tool_name: "Read" })]) {
			const r = run(hook, bad);
			assert.equal(r.status, 2, bad);
			assert.equal(r.out?.permissionDecision, "deny", bad);
			assert.match(r.out?.permissionDecisionReason ?? "", /could not check this tool call, so it is refused/, bad);
		}
		const noRules = snapshot(false);
		const missing = run(join(noRules, "claude-gate-hook.ts"), call("Read", { file_path: join(root, "README.md") }, "toolu_4"));
		assert.equal(missing.status, 2);
		assert.match(missing.out?.permissionDecisionReason ?? "", /gate rules .*gate-rules\.ts not found/);
		const inSrc = run(join(import.meta.dirname, "..", "src", "engines", "claude-gate-hook.ts"), call("Read", { file_path: join(root, "README.md") }, "toolu_5"));
		assert.equal(inSrc.status, 2, "the hook in src/ has no rules next to it: only the snapshot runs");
		assert.equal(run(hook, call("Read", { file_path: join(root, "README.md") }, "toolu_6"), { CREW_ROLE: "" }).status, 2);
		const noLog = run(hook, call("Read", { file_path: join(root, "README.md") }, "toolu_7"), { CREW_CLAUDE_GATE_LOG: "" });
		assert.equal(noLog.status, 2);
		assert.match(noLog.out?.permissionDecisionReason ?? "", /CREW_CLAUDE_GATE_LOG is not set/);
		const unwritable = run(hook, call("Read", { file_path: join(root, "README.md") }, "toolu_8"), { CREW_CLAUDE_GATE_LOG: join(tmp, "no-such-folder", "log") });
		assert.equal(unwritable.status, 2, "an allow that cannot be logged is a deny");
	});
});

/** True when TypeScript source loads anything at run time but `node:*` and relative files (type-only imports and comments do not count). */
const runtimeImports = (source: string): string[] =>
	[...source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1").split(/\r?\n/).filter((l) => !/^\s*(import|export)\s+type\b/.test(l)).join("\n").matchAll(/\b(?:from|import)\s*\(?\s*["'`]([^"'`]+)["'`]/g)].map((m) => m[1]);

describe("fence: the Claude Code engine's files (#172)", () => {
	const dir = join(import.meta.dirname, "..", "src", "engines");
	const files = readdirSync(dir).filter((f) => /^claude.*\.ts$/.test(f));

	test("the matcher sees value imports and skips type-only ones", () => {
		assert.deepEqual(runtimeImports('import { a } from "x";\nimport type { B } from "y";\n// import "z";\nconst m = await import("w");'), ["x", "w"]);
	});

	test("src/engines/claude*.ts import no package: only node:* and crew's own files", () => {
		assert.ok(files.includes("claude-gate.ts") && files.includes("claude-gate-hook.ts"), files.join(", "));
		const bad = files.flatMap((f) => runtimeImports(readFileSync(join(dir, f), "utf8")).filter((m) => !m.startsWith("node:") && !m.startsWith(".")).map((m) => `${f}: ${m}`));
		assert.deepEqual(bad, []);
	});

	test("the snapshot (the hook and what it imports) loads only node:* and files of the snapshot, at run time", () => {
		const snap = ["claude-gate-hook.ts", "claude-gate.ts", "claude-read.ts", "durable-gate.ts", "env-readers.ts", "gate-probes.ts", "refusals.ts"];
		const bad = snap.flatMap((f) => runtimeImports(readFileSync(join(dir, f), "utf8")).filter((m) => !m.startsWith("node:") && !snap.includes(m.replace(/^\.\//, ""))).map((m) => `${f}: ${m}`));
		assert.deepEqual(bad, [], `ClaudeEngine copies ${snap.join(", ")} and the gate rules: any other import breaks the copy`);
	});
});
