/**
 * Crew's permission gate for one Claude Code tool call (#172, ADR 0021), for the PreToolUse hook in claude-gate-hook.ts. Claude Code's
 * tool names map to the gate's: `Bash` is `bash` with its command, `Edit`, `Write` and `NotebookEdit` are `edit`/`write` with their
 * path, `Read`, `Glob` and `Grep` get the crew-state check and must stay inside the project and crew's skills plugin, then the gate's
 * checks for Pi's `read`, `find` and `grep` tools (a home credential file, a token URL, a credential file a grep reaches), `Skill` may load
 * only crew's skills, and every other tool is refused. Then the same rules as the durable engine (`gateDecision`), with the lists read
 * from the environment exactly as the Pi gate reads them.
 *
 * A command the rules leave unchecked goes to Jev through the step's broker in crew's process (`withJev`, #205), as the Pi gate asks Jev.
 *
 * Imports only `node:` modules and ./durable-gate.ts: at a step's start crew copies this file, durable-gate.ts, the hook and the gate
 * rules into the step's folder in the crew home, and the hook runs from that copy (src/engines/claude.ts), so a worker on crew's own
 * repo cannot change what checks it.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { realpathSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { gateDecision, type GateInput, type GateRules, JEV_MAX_CHARS, JEV_THRESHOLD, jevDecision, jevProbability, type JevRules, MAX_ASK_CHARS, needsJev, readOnlyCommand } from "./durable-gate.ts";

/** What the hook reads from the step's environment (set by ClaudeEngine, never from crew's own shell). */
export interface ClaudeGateContext {
	role: string;
	/** The step's working folder (CREW_CLAUDE_ROOT): the project. */
	root: string;
	/** Crew's skills plugin for this step (CREW_CLAUDE_PLUGIN): readable, nothing else of the crew home is. */
	pluginDir: string;
	/** The skills the Skill tool may load (CREW_CLAUDE_SKILLS), as `crew-roles:<name>`: crew's role skills and the copies of your allowlisted ones (#195). */
	skills: string[];
	crewHome: string;
	allowedCommands: string[];
	grantedCommands: string[];
	tier2Globs: string[];
	tier2Exclude: string[];
}

/** The context from the hook's environment. Throws when a value it needs is missing, so the hook denies. */
export function contextFromEnv(env: NodeJS.ProcessEnv, rules: GateRules): ClaudeGateContext {
	const need = (name: string): string => {
		const v = env[name];
		if (!v) throw new Error(`${name} is not set`);
		return v;
	};
	const root = need("CREW_CLAUDE_ROOT");
	const pluginDir = need("CREW_CLAUDE_PLUGIN");
	if (!isAbsolute(root) || !isAbsolute(pluginDir)) throw new Error("CREW_CLAUDE_ROOT and CREW_CLAUDE_PLUGIN must be absolute paths");
	return {
		role: need("CREW_ROLE"), root, pluginDir, crewHome: need("CREW_HOME"),
		skills: rules.parseAllowedCommands(env.CREW_CLAUDE_SKILLS),
		// As the Pi gate parses them: bad JSON or a non-string item is an empty list.
		allowedCommands: rules.parseAllowedCommands(env.CREW_ALLOWED_COMMANDS),
		grantedCommands: rules.parseAllowedCommands(env.CREW_GRANTED_COMMANDS),
		tier2Globs: rules.parseTier2Globs(env.CREW_TIER2_GLOBS),
		tier2Exclude: rules.parseTier2Globs(env.CREW_TIER2_EXCLUDE),
	};
}

/** One line of the step's gate log (CREW_CLAUDE_GATE_LOG): the coverage check and the refusals read it. */
export interface GateLogLine {
	tool_use_id: string;
	tool: string;
	decision: "allow" | "deny";
	reason?: string;
	/** A Bash command, trimmed and cut to MAX_ASK_CHARS + 1; `tooLong`: measured before the cut. */
	command?: string;
	tooLong?: boolean;
	/** Jev's rating of a command it was asked about (`logRating`), or "unavailable" for no answer (#205, the #190 park-rate data). */
	jev?: number | "unavailable";
	/** The input the gate decided on (`inputDigest`): the collector checks that the stream's call is the same (#195). */
	input?: Record<string, string>;
}

/** JSON with sorted keys, so two inputs with the same content give the same text. */
const canonical = (v: unknown): string =>
	Array.isArray(v) ? `[${v.map(canonical).join(",")}]`
		: v !== null && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`
			: (JSON.stringify(v) ?? "null");

/**
 * The path keys a digest leaves out: Claude Code 2.1.319 rewrites `file_path` and `notebook_path` (trim, `~`, resolved, normalised)
 * before its hooks see them, and the gate decides on the resolved path that runs, whatever form the model wrote.
 */
const PATH_KEYS = ["file_path", "notebook_path", "path"];

/** A tool call's input as the SHA-256 of each top-level value but the path keys (`""`: an input that is not an object): small enough for every log line. */
export function inputDigest(input: unknown): Record<string, string> {
	const hash = (v: unknown) => createHash("sha256").update(canonical(v)).digest("hex");
	if (input === null || typeof input !== "object" || Array.isArray(input)) return { "": hash(input) };
	return Object.fromEntries(Object.entries(input).filter(([k]) => !PATH_KEYS.includes(k)).map(([k, v]) => [k, hash(v)]));
}

/**
 * The mark the hook puts at the end of its answer's reason, which Claude Code shows in the stream's `hook_response` event
 * (`--include-hook-events`): ClaudeEngine stops a step whose tool runs with no such answer for its id (#172).
 */
export const gateMark = (id: string): string => ` (crew gate: ${id})`;
/** The tool_use id a hook answer (its stdout) carries in its mark, or undefined. */
export function markedId(stdout: unknown): string | undefined {
	try {
		const reason = (JSON.parse(String(stdout)) as { hookSpecificOutput?: { permissionDecisionReason?: unknown } }).hookSpecificOutput?.permissionDecisionReason;
		return typeof reason === "string" ? / \(crew gate: ([^\s()]+)\)$/.exec(reason)?.[1] : undefined;
	} catch {
		return undefined; // not the hook's answer
	}
}

/** The log line for a decision. */
export function gateLogLine(id: string, tool: string, reason: string | undefined, input: unknown, jev?: number | "unavailable"): GateLogLine {
	const raw = tool === "Bash" ? (input as { command?: unknown } | undefined)?.command : undefined;
	const command = typeof raw === "string" ? raw.trim() : undefined;
	return {
		tool_use_id: id, tool, decision: reason === undefined ? "allow" : "deny", ...(reason !== undefined ? { reason } : {}),
		...(command !== undefined ? { command: command.slice(0, MAX_ASK_CHARS + 1), tooLong: command.length > MAX_ASK_CHARS } : {}),
		...(jev !== undefined ? { jev } : {}), input: inputDigest(input),
	};
}

/** The step's Jev broker, from CREW_JEV_CHANNEL and CREW_JEV_TOKEN (set by ClaudeEngine when Jev has a key), or undefined. */
export const jevChannelFromEnv = (env: NodeJS.ProcessEnv): { channel: string; token: string } | undefined => (env.CREW_JEV_CHANNEL ? { channel: env.CREW_JEV_CHANNEL, token: env.CREW_JEV_TOKEN ?? "" } : undefined);
/** How long the hook waits for the broker: a turn in its queue (4 Jev calls at a time) and Jev's own 5 s, inside Claude Code's 30 s hook limit. */
export const JEV_HOOK_TIMEOUT_MS = 12_000;
/** A rating to 3 decimals for the gate log, never rounded across JEV_THRESHOLD (0.2996 is 0.299, not 0.3). */
export const logRating = (p: number): number => (p < JEV_THRESHOLD ? Math.min(Math.round(p * 1000), Math.round(JEV_THRESHOLD * 1000) - 1) : Math.round(p * 1000)) / 1000;
/** The broker's MAC of one answer (#205): HMAC-SHA256 under the step's token of the request's nonce, the command and the answer. */
export const jevMac = (token: string, nonce: string, command: string, answer: string): string => createHmac("sha256", token).update(`${nonce}\n${command}\n${answer}`).digest("hex");

/**
 * Jev's rating of `command` from the step's broker (src/engines/jev-broker.ts), or undefined: no channel, a refusal, an error, a reply
 * that is no probability, a reply whose MAC (`jevMac` of this request's random nonce) is wrong or missing, as from a program that took
 * the channel's path, or no reply within `timeoutMs` (JEV_HOOK_TIMEOUT_MS). One command per connection, cut to JEV_MAX_CHARS as the Pi gate cuts it.
 */
export function askJevBroker(broker: { channel: string; token: string }, raw: string, timeoutMs = JEV_HOOK_TIMEOUT_MS): Promise<number | undefined> {
	const command = raw.slice(0, JEV_MAX_CHARS);
	const nonce = randomBytes(16).toString("hex");
	const signed = (answer: string, mac: unknown) => {
		const want = Buffer.from(jevMac(broker.token, nonce, command, answer));
		const got = Buffer.from(typeof mac === "string" ? mac : "");
		return got.length === want.length && timingSafeEqual(got, want);
	};
	return new Promise((done) => {
		let buf = "";
		const socket = connect(broker.channel);
		const end = (p: number | undefined) => {
			clearTimeout(timer);
			socket.destroy();
			done(p);
		};
		const timer = setTimeout(() => end(undefined), timeoutMs);
		socket.setEncoding("utf8");
		socket.on("error", () => end(undefined));
		socket.on("close", () => end(undefined));
		socket.on("connect", () => socket.write(`${JSON.stringify({ token: broker.token, nonce, command })}\n`));
		socket.on("data", (d) => {
			buf = (buf + d).slice(0, 4096);
			const nl = buf.indexOf("\n");
			if (nl < 0) return;
			try {
				const r = JSON.parse(buf.slice(0, nl)) as { probability?: unknown; mac?: unknown };
				const p = jevProbability(r.probability);
				end(p !== undefined && signed(String(p), r.mac) ? p : undefined);
			} catch {
				end(undefined);
			}
		});
	});
}

/**
 * The Pi gate's last rule for a Bash command `reason` refused as unchecked (`needsJev`): Jev's rating through the broker decides
 * (`jevDecision`), and `jev` is what the gate log records. Every other refusal, and every call with no broker, stays as it is. `rules`:
 * the step's gate rules, whose environment readers `needsJev` asks too, in `cwd`, the project folder the gate checked the call in.
 */
export async function withJev(tool: string, input: unknown, reason: string | undefined, broker: { channel: string; token: string } | undefined, rules: JevRules | undefined, cwd: string, timeoutMs?: number): Promise<{ reason: string | undefined; jev?: number | "unavailable" }> {
	const command = tool === "Bash" ? (input as { command?: unknown } | undefined)?.command : undefined;
	if (!broker || typeof command !== "string" || !needsJev(reason, command, rules, cwd)) return { reason };
	const p = await askJevBroker(broker, command, timeoutMs);
	return { reason: jevDecision(p, command), jev: p === undefined ? "unavailable" : logRating(p) };
}

/** File changes: the gate's tool name and the input field with the path. */
const FILE_TOOLS: Record<string, readonly [string, string]> = { Edit: ["edit", "file_path"], Write: ["write", "file_path"], NotebookEdit: ["edit", "notebook_path"] };
/** The Pi tool each reads as: Grep runs rg on hidden files too, as Pi's grep does; Glob lists names, as Pi's find does. */
const PI_READ_TOOLS: Record<string, string> = { Read: "read", Grep: "grep", Glob: "find" };
/**
 * Any `..` in a Glob pattern or a Grep glob, not only a whole segment: brace expansion and other glob syntax can build a `..` segment
 * from parts a segment test cannot see (`{..,src}/*`, `{src,..}/*`). A file name with `..` in it is refused too; that fails closed.
 */
const DOTDOT = /\.\./;
/**
 * Whether a glob's brace groups are past what crew can check: allowed only when not nested, closed, and every alternative is non-empty,
 * has no `/` or `\`, and does not start with `.`, `~` or a drive (`src/*.{ts,js}` and `{src,tests}/**` pass). Anything else in braces
 * could build a `..` or a path outside the project from parts (`.{.,}/*`, `{.,a}{.,b}/*`, `{/etc,src}/*`), so it is refused.
 */
function badBraces(glob: string): boolean {
	let open = -1;
	for (let i = 0; i < glob.length; i++) {
		if (glob[i] === "{") {
			if (open >= 0) return true;
			open = i;
		} else if (glob[i] === "}" && open >= 0) {
			if (glob.slice(open + 1, i).split(",").some((a) => !a || /[\\/]/.test(a) || /^([.~]|[A-Za-z]:)/.test(a))) return true;
			open = -1;
		}
	}
	return open >= 0;
}
const GLOB_CHARS = /[*?[{]/;

/** Agents a step must never start (#172): one would run with crew's Claude Code login and none of this gate. */
const AGENTS = new Set(["claude", "pi"]);
/** The program names an agent can have, with and without a Windows program extension. */
const AGENT_NAMES = [...AGENTS].flatMap((a) => [a, ...["exe", "cmd", "bat", "ps1"].map((x) => `${a}.${x}`)]);
/** A glob word as bash matches a name: `*`, `?` and `[...]` (`[!...]` too). A glob that does not compile counts as a match: fail closed. */
function globMatches(glob: string, name: string): boolean {
	try {
		const re = glob.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".").replace(/\[!/g, "[^");
		return new RegExp(`^${re}$`, "i").test(name);
	} catch {
		return true;
	}
}

/**
 * Whether one token is `claude` or `pi`, as a path's last part too, with or without a Windows program extension, or a glob that matches
 * one (`cl*de`). A token is a glob only with `*`, `?`, or a `[` with a `]` after it; a lone `[` (`[ -f x ]`) is compared as it is.
 */
const isAgent = (token: string) => {
	const name = basename(token);
	if (/[*?]|\[.*\]/.test(name)) return AGENT_NAMES.some((a) => globMatches(name, a));
	return AGENTS.has(name.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, ""));
};

/** The refusal's words for a command that names an agent itself. */
const NAMES_AGENT = "names a nested agent (claude or pi)";
/**
 * Why a shell command may start a nested agent, or undefined: it names `claude` or `pi` as a word, or Claude Code's package (`NAMES_AGENT`),
 * or it uses syntax crew cannot check for one (`uncheckable`). The words are the shell's (`shellWords`: `cl''aude` is `claude`), each
 * split again at shell syntax (a quoted `sh -c "claude -p"`, `$(...)`, `x=pi`), and each token read as it is and split again where a
 * program's name can follow (`!claude` in a git alias or `vim -c ':!claude'`, `+!claude` for less, `,` `@` `=`), each with backslashes
 * dropped, as the shell drops them (`c\laude`), and as path separators (`C:\tools\claude.exe`). Any position counts, which is wider
 * than "as a command name" on purpose (`cd pi && npm test` is refused too): it fails closed. A line continuation (`cla\` and a
 * newline, then `ude`) is joined first, as the shell joins it, and a glob word counts when it matches an agent's name (`./bin/cl*de`).
 * A plainly read-only command (`grep -rn claude src`) is not refused: it cannot start anything; with `root`, also a read-only compound
 * one (`cd "<root>" && cat pi`), as the gate reads it for the Bash tool.
 */
export function startsAgent(raw: string, rules: Pick<GateRules, "isReadOnly" | "shellWords" | "RealPaths" | "FS_BUDGET">, root?: string): string | undefined {
	const command = raw.replace(/\\\r?\n/g, "");
	if (root === undefined ? rules.isReadOnly(command) : readOnlyCommand(rules, command, root, true)) return undefined;
	if (/@anthropic-ai[\\/]+claude-code/i.test(command.replace(/['"]/g, ""))) return NAMES_AGENT;
	const words = rules.shellWords(command);
	const syntax = uncheckable(command, words);
	if (syntax) return `uses ${syntax}, which crew cannot check for a nested agent`;
	const tokens = words.flatMap((w) => w.split(/[\s;&|<>()`'"$={}]+/)).flatMap((t) => [t, ...t.split(/[!:+,@=]+/)]);
	return tokens.some((t) => isAgent(t.replace(/\\/g, "")) || isAgent(t.replace(/\\/g, "/"))) ? NAMES_AGENT : undefined;
}

/**
 * The shell syntax in a command that can spell a program's name in ways the word checks cannot follow (#172), or undefined: crew fails
 * closed on it instead of chasing spellings. A backtick or an extglob opener (`@(` `*(` `+(` `?(` `!(`) anywhere; an expansion (`$name`,
 * `${`, `$(`, `$'...'`), which can join a name from parts; in a word, a brace group (`{c,}laude`, `cl{a,}ude`) or a bracket
 * expression the glob match does not read (`[^`, `[[`, `[]`, and an inner `[:class:]`, `[.sym.]` or `[=eq=]` after other members:
 * `cl[x[:alpha:]]ude`). `[...slug]` (a Next.js route folder) is an ordinary class.
 */
function uncheckable(command: string, words: string[]): string | undefined {
	if (command.includes("`")) return "a backtick";
	if (/[@*+?!]\(/.test(command)) return "an extglob";
	if (/\$[\w{('"]/.test(command)) return "a $ expansion";
	if (words.some((w) => /\{[^}]*\}|\{[^}]*,/.test(w))) return "a brace group";
	if (words.some((w) => /\[[\^\[\]]|\[[^\]]*\[[:=.]/.test(w))) return "a bracket expression";
	return undefined;
}

/** `p` through its symlinks: the real path of the deepest folder that exists, with the rest as given. */
function realOf(p: string): string {
	const rest: string[] = [];
	let cur = p;
	for (;;) {
		try {
			return join(realpathSync.native(cur), ...rest.reverse());
		} catch {
			const up = dirname(cur);
			if (up === cur) return p;
			rest.push(basename(cur));
			cur = up;
		}
	}
}

/** `child` is `parent` or inside it (path.relative compares as the platform does: on Windows in any case). */
const isUnder = (child: string, parent: string) => {
	const rel = relative(parent, child);
	return rel === "" || !(rel === ".." || /^\.\.[\\/]/.test(rel) || isAbsolute(rel));
};

/** Where a read path lies: the project, crew's skills plugin, or neither. `~` is your home folder; `~user` cannot be checked. */
function placeOf(raw: string, ctx: ClaudeGateContext): "root" | "plugin" | undefined {
	if (/^~[^\\/]/.test(raw)) return undefined;
	const abs = resolve(ctx.root, raw.startsWith("~") ? join(homedir(), raw.slice(1)) : raw);
	const real = realOf(abs);
	if (isUnder(abs, ctx.root) && isUnder(real, realOf(ctx.root))) return "root";
	if (isUnder(abs, ctx.pluginDir) && isUnder(real, realOf(ctx.pluginDir))) return "plugin";
	return undefined;
}

/** The folders a Read, Glob or Grep call reads, or why it cannot be checked. */
function readPaths(tool: string, input: Record<string, unknown>, ctx: ClaudeGateContext): string[] | string {
	const at = tool === "Read" ? input.file_path : (input.path ?? ctx.root);
	if (typeof at !== "string" || !at) return `${tool} call with no path`;
	if (tool !== "Glob") {
		if (tool === "Grep" && input.glob !== undefined && typeof input.glob !== "string") return `a Grep glob that is not a string cannot be checked: ${JSON.stringify(input.glob)}`;
		if (tool === "Grep" && typeof input.glob === "string" && (DOTDOT.test(input.glob) || badBraces(input.glob))) return `a Grep glob with .. or a brace group crew cannot check is refused: ${input.glob}`;
		return [at];
	}
	const pattern = input.pattern;
	if (typeof pattern !== "string" || !pattern) return "Glob call with no pattern";
	if (DOTDOT.test(pattern) || badBraces(pattern)) return `a Glob pattern with .. or a brace group crew cannot check is refused: ${pattern}`;
	if (pattern.startsWith("~")) return `a Glob pattern from ~ cannot be checked: ${pattern}`;
	if (!isAbsolute(pattern)) return [at];
	// An absolute pattern is its own folder: the part before its first wildcard.
	const segs = pattern.split(/[\\/]/);
	const first = segs.findIndex((s) => GLOB_CHARS.test(s));
	return [at, (first < 0 ? segs : segs.slice(0, first)).join("/") || "/"];
}

/**
 * A Grep `glob` as grep filters on base names, none with no positive part. Claude Code gives rg each part (split at spaces, and at commas
 * in a part with no braces) as a `--glob`; once one is positive, rg reads exactly the files whose last matching glob is positive, ignored
 * ones too. The gate's walk applies `--include`/`--exclude` by that rule; `--include=/` first leaves out files no glob names. Fails closed:
 * a glob with a `/` counts by its last segment when positive, never when negative; a part fnmatch may read otherwise than rg (a `\`, an
 * empty segment, an odd class) counts as `*` when positive and is dropped when negative, as is any negative class (`*` in it is a wildcard).
 */
function grepFilters(glob: string): string[] {
	const expand = (g: string): string[] => { const m = /\{([^{}]*)\}/.exec(g); return m ? m[1].split(",").flatMap((a) => expand(g.slice(0, m.index) + a + g.slice(m.index + m[0].length))) : [g]; }; // flat groups only: badBraces refused the rest
	const out: string[] = [];
	for (const part of glob.split(/\s+/).filter(Boolean).flatMap((g) => (g.includes("{") && g.includes("}") ? [g] : g.split(",").filter(Boolean)))) {
		const neg = part.startsWith("!");
		const body = (neg ? part.slice(1) : part).replace(/^(\*\*\/)+/, "");
		const seg = body.slice(body.lastIndexOf("/") + 1).replace(/\[\^/g, "[!"); // fnmatch reads `[!x]` as rg reads `[^x]`
		const sure = seg !== "" && !body.includes("\\") && !seg.replace(/\[!?[^\][\\][^\][\\]*\]/g, "").includes("[");
		if (!neg) out.push(...(sure ? expand(seg) : ["*"]).map((g) => `--include=${g}`));
		else if (sure && !body.includes("/") && !seg.includes("[")) out.push(...expand(seg).map((g) => `--exclude=${g}`));
	}
	return out.some((f) => f.startsWith("--include=")) ? ["--include=/", ...out] : [];
}

/**
 * Why crew refuses this Claude Code tool call, or undefined to allow it. `cwd` is the hook's: a step whose working folder moved is
 * refused, since every rule resolves paths from the project root (ClaudeEngine sets CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR, so a
 * `cd` in one command does not carry to the next). Fails closed: an error in the rules refuses.
 */
export function claudeDecision(call: { tool: string; input: unknown; cwd: unknown }, ctx: ClaudeGateContext, rules: GateRules): string | undefined {
	const { tool } = call;
	const input = call.input && typeof call.input === "object" && !Array.isArray(call.input) ? (call.input as Record<string, unknown>) : undefined;
	if (!input) return `${tool} call has no input to check`;
	if (typeof call.cwd !== "string" || realOf(resolve(call.cwd)) !== realOf(resolve(ctx.root))) return `the step's working folder is ${String(call.cwd)}, not ${ctx.root}: crew checks tool calls only from the project folder`;
	const base: Omit<GateInput, "tool"> = {
		cwd: ctx.root, role: ctx.role, allowedCommands: ctx.allowedCommands, grantedCommands: ctx.grantedCommands,
		tier2Globs: ctx.tier2Globs, tier2Exclude: ctx.tier2Exclude, input, crewHome: ctx.crewHome,
	};
	if (tool === "Bash") {
		if (typeof input.command !== "string") return "Bash call with no command";
		const agent = startsAgent(input.command, rules, ctx.root);
		if (agent) return `crew ${ctx.role} may not run a command that ${agent}: an agent would run with no crew gate: ${input.command}`;
		return gateDecision({ ...base, tool: "bash", command: input.command }, rules)?.reason;
	}
	const file = FILE_TOOLS[tool];
	if (file) {
		const path = input[file[1]];
		return gateDecision({ ...base, tool: file[0], ...(typeof path === "string" ? { path } : {}) }, rules)?.reason;
	}
	if (Object.hasOwn(PI_READ_TOOLS, tool)) {
		const paths = readPaths(tool, input, ctx);
		if (typeof paths === "string") return paths;
		const places = paths.map((p) => placeOf(p, ctx));
		const out = paths.find((_, i) => !places[i]);
		if (out !== undefined) return `crew ${ctx.role} may read only inside the project (${ctx.root}) and crew's skills: ${tool}: ${out}`;
		if (places.every((p) => p === "plugin")) return undefined; // crew's own copy of the skills: none of crew's state is there
		if (places.includes("plugin")) return `${tool} call reads the project and crew's skills at once: ${paths.join(", ")}`;
		// Pi's read, grep and find checks for each folder (#53, #55); a Grep with a positive glob as Pi's find, then grep's other checks and crew's walk.
		// With none, no `glob`: rg gets no positive one, but the rules (89befc8) would read the whole string as one and walk only what it names.
		const filters = tool === "Grep" && typeof input.glob === "string" ? grepFilters(input.glob) : [];
		const fsr = new rules.RealPaths(rules.FS_BUDGET);
		for (const path of paths) {
			const reason = gateDecision({ ...base, tool: filters.length ? "find" : PI_READ_TOOLS[tool], input: { ...input, path, ...(filters.length ? {} : { glob: undefined }) } }, rules, fsr)?.reason;
			if (reason) return reason;
		}
		if (!filters.length) return undefined;
		try { // Pi's find has only the home rule (#55): grep's other checks, `crew` false to leave out only its walk; then the call's one walk. A throw refuses
			const other = rules.toolReadsCredential!(ctx.root, "grep", { ...input, path: paths[0] }, fsr, false); // gateDecision refused rules without it
			const hit = other ?? rules.recursiveCredentialRead!(ctx.root, ["grep", "-r", ...filters, "-e", String(input.pattern ?? ""), "--", paths[0]], fsr);
			return hit === undefined ? undefined : `Credential file (blocked: no UI to confirm): ${hit}${other ? "" : " (a Grep glob reads ignored files too)"}`;
		} catch (e) {
			return `Path could not be checked (${e instanceof Error ? e.message : String(e)}) (blocked: no UI to confirm): Grep`;
		}
	}
	if (tool === "Skill") return typeof input.skill === "string" && ctx.skills.includes(input.skill) ? undefined : `crew ${ctx.role} may load only crew's skills (${ctx.skills.join(", ") || "none"}): ${String(input.skill)}`;
	return `tool not allowed in a crew step: ${tool}`;
}
