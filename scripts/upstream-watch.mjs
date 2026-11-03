// Watches the Pi packages crew depends on (docs/upstream-watch.md).
//   node scripts/upstream-watch.mjs check                 -> JSON: our pins, npm's latest, which are newer
//   node scripts/upstream-watch.mjs title <check.json>     -> the issue title for those versions
//   node scripts/upstream-watch.mjs report <check.json> <pass|fail> [<changelog dir>]
//                                                         -> JSON: issue title, body, and whether to leave it open
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The packages we pin, where each pin lives, and the words in their CHANGELOG that touch our code. */
export const PACKAGES = [
	{
		name: "@earendil-works/pi-coding-agent",
		changelog: "packages/coding-agent/CHANGELOG.md",
		// crew reads `pi --mode json` events; northernaut-pi's gate and sandbox-bash use the extension API.
		watch: /--mode json|json mode|tool_execution|--session-id|registerTool|tool_call|createBashTool|BashOperations|ExtensionAPI|ctx\.cwd|faux|codemode|models\.classify|PI_OFFLINE|PI_CODING_AGENT_DIR|PI_SKIP_VERSION_CHECK|PI_TELEMETRY|usage\.cost|security|vulnerab|advisor|denial of service|sandbox/i,
	},
	{
		name: "@earendil-works/pi-durable",
		changelog: "packages/durable/CHANGELOG.md",
		// src/engines/durable.ts and durable-gate.ts.
		watch: /Harness\.open|beforeTool|SqliteStorage|sqlite|checkpoint|interrupted|crash|registry\.install|CodingTools|NodeExecutionEnv|BACKGROUND_CONTEXT|pi\.usage|security|vulnerab|advisor/i,
	},
	{
		name: "@earendil-works/pi-ai",
		changelog: "packages/ai/CHANGELOG.md",
		// DurableEngine's models and auth; the faux provider in tests.
		watch: /builtinModels|providers\/all|getAuth|getModel|API_KEY|createFauxCore|fauxAssistantMessage|fauxToolCall|security|vulnerab|advisor/i,
	},
];

/** Our pins: Pi's CLI from CI's install line, the libraries from package.json. */
export function ourPins(ciYaml, packageJson) {
	const cli = ciYaml.match(/@earendil-works\/pi-coding-agent@(\d+\.\d+\.\d+)/)?.[1];
	if (!cli) throw new Error("no pi-coding-agent@<version> in .github/workflows/ci.yml");
	const deps = JSON.parse(packageJson).dependencies ?? {};
	const pins = { "@earendil-works/pi-coding-agent": cli };
	for (const p of PACKAGES.slice(1)) {
		if (!/^\d+\.\d+\.\d+$/.test(deps[p.name] ?? "")) throw new Error(`${p.name} is not pinned exactly in package.json`);
		pins[p.name] = deps[p.name];
	}
	return pins;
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
		const v = line.match(/^## \[(\d+\.\d+\.\d+)\]/);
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
 * The issue for one run. Tests failing: open, pins stay. Tests passing with relevant entries: open, adopt.
 * Nothing relevant and tests passing: closed at once, so the version is recorded and never asked about again.
 */
export const issueTitle = (updates) => `Upstream: ${updates.map((u) => `${u.name.replace("@earendil-works/", "")} ${u.latest}`).join(", ")}`;

export function report(updates, tests, changelogs) {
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
			for (const h of hits) lines.push(`- **${h.version}, ${h.heading}:** ${h.text.slice(0, 600).replace(/@(?=[\w-])/g, "@\u200b")}`);
			lines.push("");
		}
		if (!hits) found += 1;
	}
	const pass = tests === "pass";
	const verdict = !pass
		? "**crew's install or tests fail on the new versions.** Our pins stay where they are; nothing breaks until we choose to move. The failing tests are in the workflow run."
		: found
			? "**crew's tests pass on the new versions**, and the entries below touch our code. Decide which we want; adopting means bumping the pins in crew, northernaut-pi and fix-runner (list below), testing on the PC and pushing through Sphinx."
			: "**crew's tests pass and nothing in the CHANGELOG touches our code.** Closed: no need to adopt now; the next adoption picks this version up.";
	const body = [
		verdict,
		"",
		...lines,
		"### Where the pins live",
		"",
		"- crew: `.github/workflows/ci.yml` and `release.yml` (`pi-coding-agent@`), `package.json` and `package-lock.json` (`pi-durable`, `pi-ai`)",
		"- northernaut-pi: `package.json` peer ranges (`~x.y.0`), `.github/workflows/ci.yml` and `release.yml`",
		"- fix-runner: `.github/workflows/fix.yml` (`PI_VERSION`)",
		"",
		"northernaut-pi's tests are not run here (private repo, no read token); run them on the PC before adopting.",
	].join("\n");
	return { title, body, open: !pass || found > 0 };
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
		} else if (cmd === "title" && a) {
			console.log(issueTitle(JSON.parse(readFileSync(a, "utf8")).updates));
		} else if (cmd === "report" && a && (b === "pass" || b === "fail")) {
			const { updates } = JSON.parse(readFileSync(a, "utf8"));
			const changelogs = {};
			for (const p of PACKAGES) {
				try {
					changelogs[p.name] = readFileSync(`${dir}/${p.changelog.split("/")[1]}.md`, "utf8");
				} catch {}
			}
			console.log(JSON.stringify(report(updates, b, changelogs)));
		} else {
			console.error("usage: node scripts/upstream-watch.mjs check | title <check.json> | report <check.json> <pass|fail> [<changelog dir>]");
			process.exit(2);
		}
	} catch (e) {
		console.error(e.message);
		process.exit(1);
	}
}
