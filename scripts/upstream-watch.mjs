// Watches the Pi packages and the Claude Code crew depends on (docs/upstream-watch.md).
//   node scripts/upstream-watch.mjs check                 -> JSON: our pins, npm's latest, which are newer
//   node scripts/upstream-watch.mjs title <check.json>     -> the issue title for those versions
//   node scripts/upstream-watch.mjs pin                    -> the northernaut-pi commit CI checks out
//   node scripts/upstream-watch.mjs report <check.json> <pass|fail|nogate> [<changelog dir>] [<northernaut-pi test output>]
//                                                         -> JSON: issue title, body, and whether to leave it open
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * The packages we pin, where each pin lives (`ci`: an `<name>@x.y.z` install line in `.github/workflows/ci.yml`, else `package.json`),
 * the CHANGELOG file the watch downloads (`file`), the words in it that touch our code, and where each repo pins it (`pins`, #212).
 */
export const PACKAGES = [
	{
		name: "@earendil-works/pi-coding-agent",
		pins: { crew: "`.github/workflows/ci.yml` and `release.yml` (`pi-coding-agent@`)", "northernaut-pi": "`package.json` peer range (`~x.y.0`), `.github/workflows/ci.yml` and `release.yml` (`pi-coding-agent@`)", "fix-runner": "`.github/workflows/fix.yml` (`PI_VERSION`)" },
		ci: true,
		file: "coding-agent", // earendil-works/pi packages/coding-agent/CHANGELOG.md
		// crew reads `pi --mode json` events; northernaut-pi's gate and sandbox-bash use the extension API.
		watch: /--mode json|json mode|tool_execution|--session-id|registerTool|tool_call|createBashTool|BashOperations|ExtensionAPI|ctx\.cwd|faux|codemode|models\.classify|PI_OFFLINE|PI_CODING_AGENT_DIR|PI_SKIP_VERSION_CHECK|PI_TELEMETRY|usage\.cost|security|vulnerab|advisor|denial of service|sandbox/i,
	},
	{
		name: "@earendil-works/pi-durable",
		pins: { crew: "`package.json` and `package-lock.json` (`pi-durable`)" },
		file: "durable",
		// src/engines/durable.ts and durable-gate.ts.
		watch: /Harness\.open|beforeTool|SqliteStorage|sqlite|checkpoint|interrupted|crash|registry\.install|CodingTools|NodeExecutionEnv|BACKGROUND_CONTEXT|pi\.usage|security|vulnerab|advisor/i,
	},
	{
		name: "@earendil-works/pi-ai",
		pins: { crew: "`package.json` and `package-lock.json` (`pi-ai`)", "northernaut-pi": "`package.json` peer range (`~x.y.0`) and `.github/workflows/ci.yml` (`pi-ai@`)" },
		file: "ai",
		// DurableEngine's models and auth; the faux provider in tests.
		watch: /builtinModels|providers\/all|getAuth|getModel|API_KEY|createFauxCore|fauxAssistantMessage|fauxToolCall|security|vulnerab|advisor/i,
	},
	{
		name: "@anthropic-ai/claude-code",
		pins: { crew: "`.github/workflows/ci.yml` (`claude-code@`), the version `tests/claude-engine.test.ts` and ADR 0021 name; the flag contract test ran on the new one above" },
		ci: true,
		file: "claude-code", // anthropics/claude-code CHANGELOG.md
		// The Claude Code engine (#172): the flags claudeArgs passes, its settings, the PreToolUse hook and the stream crew reads.
		watch: /--max-budget-usd|--restricted|--include-hook-events|--exclude-dynamic-system-prompt-sections|--permission-mode|dontAsk|--permission-prompts|--strict-mcp-config|--mcp-config|--tools\b|--settings|--plugin-dir|--append-system-prompt|--session-id|--resume|--effort|--no-chrome|stream-json|--verbose|PreToolUse|hook|onFailure|disableSkillShellExecution|disableBundledSkills|CLAUDE_CONFIG_DIR|CLAUDE_CODE_DISABLE|ANTHROPIC_API_KEY|managed settings|security|vulnerab|advisor|sandbox/i,
	},
];

/** Our pins: Pi's CLI and Claude Code from CI's install lines (#202), the libraries from package.json. */
export function ourPins(ciYaml, packageJson) {
	const deps = JSON.parse(packageJson).dependencies ?? {};
	/** @type {Record<string, string>} */
	const pins = {};
	for (const p of PACKAGES) {
		const pin = p.ci ? ciYaml.match(new RegExp(`${p.name.replace("/", "\\/")}@(\\d+\\.\\d+\\.\\d+)`))?.[1] : deps[p.name];
		if (p.ci && !pin) throw new Error(`no ${p.name.split("/")[1]}@<version> in .github/workflows/ci.yml`);
		if (!/^\d+\.\d+\.\d+$/.test(pin ?? "")) throw new Error(`${p.name} is not pinned exactly in package.json`);
		pins[p.name] = pin;
	}
	return pins;
}

/**
 * The northernaut-pi commit CI checks out for the real-gate test (#173); the watch and the release check out the same one (#174). Only a
 * `ref:` of that same step counts: the search stops at the next `- ` step line, so a step with no ref fails instead of taking another's.
 */
export function gatePin(ciYaml) {
	const ref = ciYaml.match(/repository:\s*Northernaut-AI\/northernaut-pi\s*\r?\n(?:[ \t]+(?!-\s)\S.*\r?\n)*?[ \t]+ref:\s*([0-9a-f]{40})\s*$/m)?.[1];
	if (!ref) throw new Error("no northernaut-pi checkout with a full-SHA ref in .github/workflows/ci.yml");
	return ref;
}

/** The summary counts of a `node --test` run (`# pass 12`), or undefined when the output has none (the run did not finish). */
export function testCounts(output) {
	const counts = Object.fromEntries([...output.matchAll(/^# (tests|pass|fail|cancelled|skipped|todo) (\d+)$/gm)].map((m) => [m[1], Number(m[2])]));
	return counts.tests === undefined ? undefined : counts;
}

/** The gate's tests passed: they ran, and none failed or was cancelled. */
const gatePassed = (c) => !!c && c.tests > 0 && !c.fail && !c.cancelled;

function gateLine(c) {
	if (!c) return "**northernaut-pi's tests did not run or did not finish on the new versions** (no token, a failed checkout or install, or a crash); see the workflow run.";
	const n = `${c.tests} tests: ${c.pass ?? 0} pass, ${c.fail ?? 0} fail, ${c.cancelled ?? 0} cancelled, ${c.skipped ?? 0} skipped`;
	return gatePassed(c) ? `northernaut-pi's tests (the pinned gate) pass on the new versions (${n}).` : `**northernaut-pi's tests (the pinned gate) fail on the new versions** (${n}); the failing tests are in the workflow run.`;
}

const parts = (v) => v.split(".").map(Number);
/** Whether `a` is a newer x.y.z release than `b` (pre-releases are never offered by npm's `latest`). */
export function newer(a, b) {
	const [x, y] = [parts(a), parts(b)];
	for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
	return false;
}

/**
 * The bullets of every `## [x.y.z]` section after `from` up to and including `to`, with their version and heading.
 * A bullet's wrapped lines stay with it.
 */
export function entriesBetween(changelog, from, to) {
	const out = [];
	let version;
	let heading = "";
	for (const line of changelog.split(/\r?\n/)) {
		const v = line.match(/^## \[?(\d+\.\d+\.\d+)(?:\]|\s|$)/); // `## [1.6.0] - date` (Pi), `## 2.1.319` (Claude Code)
		if (v) {
			version = newer(v[1], from) && !newer(v[1], to) ? v[1] : undefined;
			heading = "";
			continue;
		}
		if (line.startsWith("## [")) version = undefined; // [Unreleased]
		if (!version) continue;
		const h = line.match(/^###\s+(.+)/);
		if (h) heading = h[1].trim();
		else if (/^- /.test(line)) out.push({ version, heading, text: line.slice(2).trim() });
		else if (/^\s+\S/.test(line) && out.length && out.at(-1).version === version) out.at(-1).text += ` ${line.trim()}`;
	}
	return out;
}

/** Entries that need a person: every breaking change or security fix, plus anything matching the package's words. */
export function relevant(entries, watch) {
	return entries.filter((e) => /breaking|security/i.test(e.heading) || watch.test(e.text));
}

/**
 * The issue for one run. crew's or northernaut-pi's tests failing (or not run): open, pins stay. Tests passing with relevant
 * entries: open, adopt. Nothing relevant and both passing: closed at once, so the version is recorded and never asked about again.
 */
export const issueTitle = (updates) => `Upstream: ${updates.map((u) => `${u.name.replace(/^@[^/]+\//, "")} ${u.latest}`).join(", ")}`;

/**
 * `tests`: crew's tests on the new versions, or `nogate` when the pin step or the northernaut-pi checkout failed, so crew's real-gate tests
 * had no gate and their result says nothing about the new versions. `gate`: the counts of northernaut-pi's own tests (`testCounts`);
 * undefined when they did not run.
 */
export function report(updates, tests, changelogs, gate) {
	const title = issueTitle(updates);
	const lines = [];
	let found = 0;
	for (const u of updates) {
		const pkg = PACKAGES.find((p) => p.name === u.name);
		const hits = changelogs[u.name] ? relevant(entriesBetween(changelogs[u.name], u.ours, u.latest), pkg.watch) : undefined;
		lines.push(`### ${u.name}: ${u.ours} -> ${u.latest}`, "");
		if (!hits) lines.push("- CHANGELOG not found upstream; read it by hand.", "");
		else if (!hits.length) lines.push("- Nothing in the CHANGELOG touches what crew or northernaut-pi use.", "");
		else {
			found += hits.length;
			// Upstream text: a zero-width space after @ so credited authors are not pinged from our issue.
			for (const h of hits) lines.push(`- **${h.version}${h.heading ? `, ${h.heading}` : ""}:** ${h.text.slice(0, 600).replace(/@(?=[\w-])/g, "@\u200b")}`);
			lines.push("");
		}
		if (!hits) found += 1;
	}
	const pass = tests === "pass";
	const gateOk = gatePassed(gate);
	// Only the repos that pin a package that moved, and only those pins (#212): a Claude Code update is crew's alone.
	const moved = updates.map((u) => PACKAGES.find((p) => p.name === u.name)?.pins ?? {});
	const repos = ["crew", "northernaut-pi", "fix-runner"].filter((r) => moved.some((p) => p[r]));
	const named = repos.length > 1 ? `${repos.slice(0, -1).join(", ")} and ${repos.at(-1)}` : repos[0];
	const verdict = tests === "nogate"
		? "**The pinned northernaut-pi could not be checked out** (the pin step or the checkout failed: no `NORTHERNAUT_PI_TOKEN`, or no full-SHA pin in `.github/workflows/ci.yml`), so the real-gate tests could not run and crew's result says nothing about the new versions. Fix that and run the watch again."
		: !pass
		? "**crew's install or tests fail on the new versions.** Our pins stay where they are; nothing breaks until we choose to move. The failing tests are in the workflow run."
		: found
			? `**crew's tests pass on the new versions**, and the entries below touch our code. Decide which we want; adopting means bumping the pins in ${named} (list below), testing on the PC and pushing.`
			: !gateOk
				? "**crew's tests pass and nothing in the CHANGELOG touches our code**, but northernaut-pi's tests did not pass (below). Open until a person checks the gate on the new versions."
				: "**crew's tests pass and nothing in the CHANGELOG touches our code.** Closed: no need to adopt now; the next adoption picks this version up.";
	const body = [
		verdict,
		"",
		gateLine(gate),
		"",
		...lines,
		"### Where the pins live",
		"",
		...repos.map((r) => `- ${r}: ${moved.flatMap((p) => (p[r] ? [p[r]] : [])).join("; ")}`),
	].join("\n");
	return { title, body, open: !pass || !gateOk || found > 0 };
}

function latest(name) {
	return execFileSync("npm", ["view", name, "version"], { encoding: "utf8" }).trim();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const [cmd, a, b, dir] = process.argv.slice(2);
	const root = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
	try {
		if (cmd === "check") {
			const pins = ourPins(readFileSync(root(".github/workflows/ci.yml"), "utf8"), readFileSync(root("package.json"), "utf8"));
			const updates = PACKAGES.map((p) => ({ name: p.name, ours: pins[p.name], latest: latest(p.name) })).filter((u) => newer(u.latest, u.ours));
			console.log(JSON.stringify({ updates }));
		} else if (cmd === "pin") {
			console.log(gatePin(readFileSync(root(".github/workflows/ci.yml"), "utf8")));
		} else if (cmd === "title" && a) {
			console.log(issueTitle(JSON.parse(readFileSync(a, "utf8")).updates));
		} else if (cmd === "report" && a && (b === "pass" || b === "fail" || b === "nogate")) {
			const { updates } = JSON.parse(readFileSync(a, "utf8"));
			const gateOut = process.argv[6];
			// No output file: the gate's tests did not run, and the report says so.
			const gate = gateOut && existsSync(gateOut) ? testCounts(readFileSync(gateOut, "utf8")) : undefined;
			const changelogs = {};
			for (const p of PACKAGES) {
				try {
					changelogs[p.name] = readFileSync(`${dir}/${p.file}.md`, "utf8");
				} catch {}
			}
			console.log(JSON.stringify(report(updates, b, changelogs, gate)));
		} else {
			console.error("usage: node scripts/upstream-watch.mjs check | pin | title <check.json> | report <check.json> <pass|fail|nogate> [<changelog dir>] [<northernaut-pi test output>]");
			process.exit(2);
		}
	} catch (e) {
		console.error(e.message);
		process.exit(1);
	}
}
