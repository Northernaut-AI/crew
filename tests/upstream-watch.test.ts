import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { entriesBetween, gatePin, issueTitle, newer, ourPins, PACKAGES, relevant, report, testCounts } from "../scripts/upstream-watch.mjs";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const CHANGELOG = `# Changelog

## [Unreleased]
- not released yet: session change

## [1.6.0] - 2026-11-20
### Breaking Changes
- Removed the old renderer
### Fixed
- \`--mode json\` emits tool_execution_end for blocked tools
  with the gate's reason
- Fixed a typo in the welcome screen

## [1.5.0] - 2026-11-02
### Added
- New \`tool_call\` field for extensions

## [1.4.0] - 2026-10-21
### Added
- Something we already have
`;

test("upstream watch: reads our pins from CI and package.json", () => {
	const pins: Record<string, string> = ourPins(read(".github/workflows/ci.yml"), read("package.json"));
	assert.match(pins["@earendil-works/pi-coding-agent"], /^\d+\.\d+\.\d+$/);
	assert.equal(pins["@earendil-works/pi-durable"], JSON.parse(read("package.json")).dependencies["@earendil-works/pi-durable"]);
	assert.equal(pins["@anthropic-ai/claude-code"], "2.1.322", "#202: Claude Code's pin, from ci.yml's install line");
	assert.throws(() => ourPins("run: npm install pi", read("package.json")), /no pi-coding-agent/);
	assert.throws(() => ourPins("npm install @earendil-works/pi-coding-agent@1.5.0", read("package.json")), /no claude-code@<version> in \.github\/workflows\/ci\.yml/);
	assert.throws(() => ourPins(read(".github/workflows/ci.yml"), '{"dependencies":{"@earendil-works/pi-durable":"^1.5.0"}}'), /not pinned exactly/);
});

test("upstream watch: Claude Code's CHANGELOG (`## x.y.z`, no subheadings) is read, and a new Claude Code is reported with the flag words (#202)", () => {
	const cc = "# Changelog\n\n## 2.1.321\n\n- Renamed `--include-hook-events` to `--hook-events`\n- Fixed a typo in /help\n\n## 2.1.320\n\n- Security: tightened `PreToolUse` hook input\n\n## 2.1.319\n\n- Already ours\n";
	assert.deepEqual(entriesBetween(cc, "2.1.319", "2.1.321").map((e: { version: string; text: string }) => `${e.version}|${e.text}`), ["2.1.321|Renamed `--include-hook-events` to `--hook-events`", "2.1.321|Fixed a typo in /help", "2.1.320|Security: tightened `PreToolUse` hook input"]);
	const u = [{ name: "@anthropic-ai/claude-code", ours: "2.1.319", latest: "2.1.321" }];
	const r = report(u, "pass", { "@anthropic-ai/claude-code": cc }, GATE_PASS);
	assert.equal(r.title, "Upstream: claude-code 2.1.321");
	assert.equal(r.open, true);
	assert.match(r.body, /- \*\*2\.1\.321:\*\* Renamed `--include-hook-events`/);
	assert.match(r.body, /\*\*2\.1\.320:\*\* Security/);
	assert.doesNotMatch(r.body, /typo in \/help/);
	assert.match(r.body, /^- crew: `\.github\/workflows\/ci\.yml` \(`claude-code@`\), the version `tests\/claude-engine\.test\.ts` and ADR 0021 name; the flag contract test ran on the new one above$/m);
	assert.doesNotMatch(r.body, /pi-coding-agent@|pi-durable|pi-ai/, "review: a Claude Code update lists no Pi pins");
	assert.match(r.body, /adopting means bumping the pins in crew \(list below\)/, "#212: a Claude Code update names only crew");
	assert.doesNotMatch(r.body, /northernaut-pi:|fix-runner/, "nor lists their pins");
	const ai = report([{ name: "@earendil-works/pi-ai", ours: "1.5.0", latest: "1.6.0" }, ...u], "pass", { "@anthropic-ai/claude-code": cc }, GATE_PASS);
	assert.match(ai.body, /bumping the pins in crew and northernaut-pi \(list below\)/, "pi-ai: its peer range in northernaut-pi too");
	assert.match(ai.body, /^- crew: `package\.json` and `package-lock\.json` \(`pi-ai`\); `\.github\/workflows\/ci\.yml` \(`claude-code@`\)/m, "each package's pins, in order");
	assert.doesNotMatch(ai.body, /fix-runner/);
	const piAi = report([{ name: "@earendil-works/pi-ai", ours: "1.5.0", latest: "1.6.0" }], "pass", {}, GATE_PASS).body;
	assert.doesNotMatch(piAi, /claude-code@/);
	assert.match(piAi, /^- crew: `package\.json` and `package-lock\.json` \(`pi-ai`\)$/m, "review: only the pins of what moved");
	assert.match(piAi, /^- northernaut-pi: `package\.json` peer range \(`~x\.y\.0`\) and `\.github\/workflows\/ci\.yml` \(`pi-ai@`\)$/m, "its release.yml pins no pi-ai");
	assert.equal(issueTitle([{ name: "@earendil-works/pi-ai", latest: "1.6.0" }]), "Upstream: pi-ai 1.6.0", "Pi's titles stay as before");
});

test("CI runs the flag contract test on the pinned Claude Code, with no install script and no secret (#202); the watch on the new one", () => {
	const ci = read(".github/workflows/ci.yml");
	const pin = ourPins(ci, read("package.json"))["@anthropic-ai/claude-code"];
	assert.match(ci, new RegExp(`run: npm install --prefix "\\$RUNNER_TEMP/cc" @anthropic-ai/claude-code@${pin.replaceAll(".", "\\.")} --ignore-scripts`));
	assert.match(ci, /^\s+CREW_CLAUDE: \$\{\{ runner\.temp \}\}\/cc\/node_modules\/@anthropic-ai\/claude-code-linux-x64\/claude$/m, "the native binary: the package's bin is a stub without its postinstall");
	assert.doesNotMatch(ci, /ANTHROPIC_API_KEY|CLAUDE_CODE_OAUTH_TOKEN/, "no login");
	const watch = read(".github/workflows/upstream-watch.yml");
	assert.match(watch, /npm install --prefix "\$RUNNER_TEMP\/cc" "@anthropic-ai\/claude-code@\$cc" --ignore-scripts/);
	assert.match(watch, /CREW_CLAUDE="\$RUNNER_TEMP\/cc\/node_modules\/@anthropic-ai\/claude-code-linux-x64\/claude" npm test/);
	assert.match(watch, /u\.name\.startsWith\('@earendil-works\/'\)/, "Claude Code is never installed into crew's node_modules");
	assert.match(watch, /anthropics\/claude-code\/main\/CHANGELOG\.md" -o "\$cl\/claude-code\.md"/);
	for (const p of PACKAGES) assert.match(watch, new RegExp(`\\$cl/(\\$d|${p.file})\\.md`), `${p.name}: its CHANGELOG lands where report reads it`);
});

test("upstream watch: newer compares x.y.z numerically", () => {
	assert.equal(newer("1.10.0", "1.9.9"), true);
	assert.equal(newer("1.5.0", "1.5.0"), false);
	assert.equal(newer("1.4.9", "1.5.0"), false);
	assert.equal(newer("2.0.0", "1.99.99"), true);
});

test("upstream watch: entries after our version up to latest, wrapped lines joined, Unreleased and older left out", () => {
	const e = entriesBetween(CHANGELOG, "1.4.0", "1.6.0");
	assert.deepEqual(
		e.map((x) => `${x.version}|${x.heading}|${x.text}`),
		[
			"1.6.0|Breaking Changes|Removed the old renderer",
			"1.6.0|Fixed|`--mode json` emits tool_execution_end for blocked tools with the gate's reason",
			"1.6.0|Fixed|Fixed a typo in the welcome screen",
			"1.5.0|Added|New `tool_call` field for extensions",
		],
	);
	assert.equal(entriesBetween(CHANGELOG, "1.5.0", "1.5.0").length, 0);
});

test("upstream watch: relevant keeps breaking changes and our words, drops the rest", () => {
	const cli = PACKAGES[0];
	const hits = relevant(entriesBetween(CHANGELOG, "1.4.0", "1.6.0"), cli.watch).map((h: { text: string }) => h.text);
	assert.deepEqual(hits, ["Removed the old renderer", "`--mode json` emits tool_execution_end for blocked tools with the gate's reason", "New `tool_call` field for extensions"]);
});

const GATE_PASS = { tests: 455, pass: 454, fail: 0, cancelled: 0, skipped: 1, todo: 0 };

test("upstream watch: report opens on failing tests or relevant entries, closes when nothing matters", () => {
	const u = [{ name: "@earendil-works/pi-coding-agent", ours: "1.4.0", latest: "1.6.0" }];
	const ok = report(u, "pass", { "@earendil-works/pi-coding-agent": CHANGELOG }, GATE_PASS);
	assert.equal(ok.title, "Upstream: pi-coding-agent 1.6.0");
	assert.equal(ok.open, true);
	assert.match(ok.body, /tests pass on the new versions/);
	assert.match(ok.body, /bumping the pins in crew, northernaut-pi and fix-runner \(list below\)/);
	assert.match(ok.body, /- fix-runner: `\.github\/workflows\/fix\.yml`/);
	assert.match(ok.body, /^- crew: `\.github\/workflows\/ci\.yml` and `release\.yml` \(`pi-coding-agent@`\)$/m, "review: no pi-durable or pi-ai pins for a pi-coding-agent update");
	assert.match(ok.body, /\*\*1\.6\.0, Breaking Changes:\*\* Removed the old renderer/);
	assert.doesNotMatch(ok.body, /welcome screen/);

	const quiet = "## [1.6.0] - 2026-11-20\n### Fixed\n- Fixed a typo in the welcome screen\n";
	const none = report(u, "pass", { "@earendil-works/pi-coding-agent": quiet }, GATE_PASS);
	assert.equal(none.open, false);
	assert.match(none.body, /nothing in the CHANGELOG touches our code/);

	const broken = report(u, "fail", { "@earendil-works/pi-coding-agent": quiet }, GATE_PASS);
	assert.equal(broken.open, true);
	assert.match(broken.body, /install or tests fail on the new versions/);

	const credited = report(u, "pass", { "@earendil-works/pi-coding-agent": "## [1.6.0] - 2026-11-20\n### Fixed\n- security fix by [@someone](https://x)\n" });
	assert.match(credited.body, /\[@\u200bsomeone\]/, "no ping from our issue");

	const missing = report(u, "pass", {}, GATE_PASS);
	assert.equal(missing.open, true, "an unread CHANGELOG needs a person");
	assert.match(missing.body, /CHANGELOG not found/);
});

test("upstream watch: northernaut-pi's tests on the new versions are in the issue, and anything but a pass keeps it open (#174)", () => {
	const u = [{ name: "@earendil-works/pi-coding-agent", ours: "1.4.0", latest: "1.6.0" }];
	const quiet = { "@earendil-works/pi-coding-agent": "## [1.6.0] - 2026-11-20\n### Fixed\n- Fixed a typo in the welcome screen\n" };
	const ok = report(u, "pass", quiet, GATE_PASS);
	assert.equal(ok.open, false);
	assert.match(ok.body, /northernaut-pi's tests \(the pinned gate\) pass on the new versions \(455 tests: 454 pass, 0 fail, 0 cancelled, 1 skipped\)/);
	const failed = report(u, "pass", quiet, { ...GATE_PASS, pass: 452, fail: 2 });
	assert.equal(failed.open, true, "a failing gate keeps the issue open");
	assert.match(failed.body, /northernaut-pi's tests did not pass/);
	assert.match(failed.body, /\*\*northernaut-pi's tests \(the pinned gate\) fail on the new versions\*\* \(455 tests: 452 pass, 2 fail/);
	assert.equal(report(u, "pass", quiet, { ...GATE_PASS, cancelled: 1 }).open, true, "a cancelled test is no pass");
	assert.equal(report(u, "pass", quiet, { tests: 0, pass: 0, fail: 0 }).open, true, "no test ran");
	const notRun = report(u, "pass", quiet, undefined);
	assert.equal(notRun.open, true, "no token or no checkout: a person checks the gate");
	assert.match(notRun.body, /northernaut-pi's tests did not run or did not finish/);
	assert.doesNotMatch(notRun.body, /not run here \(private repo/);
});

test("upstream watch: a failed pin or northernaut-pi checkout is the cause the issue names, not crew's tests (#174)", () => {
	const u = [{ name: "@earendil-works/pi-coding-agent", ours: "1.4.0", latest: "1.6.0" }];
	const r = report(u, "nogate", { "@earendil-works/pi-coding-agent": "## [1.6.0] - 2026-11-20\n### Fixed\n- Fixed a typo\n" }, undefined);
	assert.equal(r.open, true);
	assert.match(r.body, /^\*\*The pinned northernaut-pi could not be checked out\*\*/);
	assert.doesNotMatch(r.body, /crew's install or tests fail/);
	const yaml = read(".github/workflows/upstream-watch.yml");
	assert.match(yaml, /^\s+id: gate\s*$/m, "the checkout step has an id");
	assert.match(yaml, /^\s+pin: \$\{\{ steps\.pin\.outcome \}\}$/m, "the test job hands the outcomes on");
	assert.match(yaml, /^\s+gate: \$\{\{ steps\.gate\.outcome \}\}$/m);
	assert.match(yaml, /PIN: \$\{\{ needs\.test\.outputs\.pin \}\}/);
	assert.match(yaml, /GATE: \$\{\{ needs\.test\.outputs\.gate \}\}/);
	assert.match(yaml, /if \[ "\$PIN" != success \] \|\| \[ "\$GATE" != success \]; then result=nogate; fi/);
});

test("upstream watch: testCounts reads node --test's summary, also with CRLF; none without one", () => {
	const out = "TAP version 13\nok 1 - a\n# tests 3\n# suites 1\n# pass 2\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 12.5\n";
	assert.deepEqual(testCounts(out), { tests: 3, pass: 2, fail: 1, cancelled: 0, skipped: 0, todo: 0 });
	assert.deepEqual(testCounts(out.replaceAll("\n", "\r\n")), { tests: 3, pass: 2, fail: 1, cancelled: 0, skipped: 0, todo: 0 });
	assert.equal(testCounts("TAP version 13\nok 1 - a\n"), undefined, "cut off before the summary");
	assert.equal(testCounts("  # pass 3\n"), undefined, "a subtest's indented line is no summary");
});

test("upstream watch: gatePin is the northernaut-pi commit CI checks out (#173, #174)", () => {
	assert.match(gatePin(read(".github/workflows/ci.yml")), /^[0-9a-f]{40}$/);
	assert.equal(gatePin(read(".github/workflows/ci.yml").replaceAll("\n", "\r\n")), gatePin(read(".github/workflows/ci.yml")), "CRLF");
	const step = (ref: string) => `      - uses: actions/checkout@v7\n        with:\n          repository: Northernaut-AI/northernaut-pi\n          path: northernaut-pi\n          ref: ${ref}\n`;
	assert.equal(gatePin(step("a909fbb0f24df6e4ee9c997abce4e40892c20e49")), "a909fbb0f24df6e4ee9c997abce4e40892c20e49");
	assert.equal(gatePin(step("a909fbb0f24df6e4ee9c997abce4e40892c20e49").replaceAll("\n", "\r\n")), "a909fbb0f24df6e4ee9c997abce4e40892c20e49", "CRLF, a line between");
	assert.throws(() => gatePin(step("a909fbb")), /full-SHA ref/, "a short SHA is not a pin");
	assert.throws(() => gatePin(step("main")), /full-SHA ref/);
	const noRef = "      - uses: actions/checkout@v7\n        with:\n          repository: Northernaut-AI/northernaut-pi\n          path: northernaut-pi\n      - uses: actions/checkout@v7\n        with:\n          repository: Northernaut-AI/other\n          ref: a909fbb0f24df6e4ee9c997abce4e40892c20e49\n";
	assert.throws(() => gatePin(noRef), /no northernaut-pi checkout/, "the next step's ref is not the gate's");
	assert.throws(() => gatePin("      - uses: actions/checkout@v7\n        with:\n          repository: Northernaut-AI/other\n          ref: a909fbb0f24df6e4ee9c997abce4e40892c20e49\n"), /no northernaut-pi checkout/);
});

test("every workflow that runs the real-gate tests checks out northernaut-pi at CI's one pin, read-only, and gives it to npm test (#157, #174, release)", () => {
	const gateStep = (yaml: string) => /^([ \t]+)repository: Northernaut-AI\/northernaut-pi\r?\n((?:\1\S.*\r?\n)*)/m.exec(yaml);
	const ci = read(".github/workflows/ci.yml");
	assert.match(gateStep(ci)?.[2] ?? "", /^\s+ref: [0-9a-f]{40}\s*$/m, "ci.yml holds the pin, a full SHA");
	for (const file of [".github/workflows/ci.yml", ".github/workflows/release.yml", ".github/workflows/upstream-watch.yml"]) {
		const yaml = read(file);
		const step = gateStep(yaml)?.[2];
		assert.ok(step, `${file} checks out northernaut-pi`);
		// The read-only token while northernaut-pi is private; the job's own token once it is public and the secret is deleted.
		assert.match(step, /^\s+token: \$\{\{ secrets\.NORTHERNAUT_PI_TOKEN \|\| github\.token \}\}\s*$/m, `${file}: the read-only token, else the job's own`);
		assert.match(step, /^\s+persist-credentials: false\s*$/m, `${file}: no credentials left in the checkout`);
		assert.match(step, /^\s+path: northernaut-pi\s*$/m, file);
		if (file !== ".github/workflows/ci.yml") {
			assert.match(step, /^\s+ref: \$\{\{ steps\.pin\.outputs\.ref \}\}\s*$/m, `${file}: the ref comes from ci.yml's pin, not a second copy`);
			const pin = yaml.slice(yaml.search(/^\s+id: pin\s*$/m)).split(/\r?\n\s+- (?:name|uses):/)[0];
			assert.match(pin, /\$\(node scripts\/upstream-watch\.mjs pin\)/, `${file}: the pin step reads it with upstream-watch.mjs pin`);
		}
		assert.match(yaml, /CREW_PI_REPO(?:: |=")\$\{\{ github\.workspace \}\}\/northernaut-pi|CREW_PI_REPO="\$GITHUB_WORKSPACE\/northernaut-pi"/, `${file}: npm test gets the checkout as CREW_PI_REPO`);
	}
});

/** A workflow's jobs by name: the text of each, from its `  name:` line to the next. */
const jobsOf = (yaml: string): Record<string, string> => Object.fromEntries(yaml.slice(yaml.search(/^jobs:\s*$/m)).split(/\r?\n(?=  [\w-]+:\s*$)/m).slice(1).map((j) => [j.trim().split(":")[0], j]));

test("no checkout keeps GITHUB_TOKEN in .git/config, and the upstream code runs in a job that cannot write issues (#198)", () => {
	for (const file of [".github/workflows/ci.yml", ".github/workflows/release.yml", ".github/workflows/upstream-watch.yml"]) {
		const yaml = read(file);
		const checkouts = [...yaml.matchAll(/^(\s+)- (?:name: .*\r?\n\1  )?(?:[\w-]+: .*\r?\n\1  )*uses: actions\/checkout@.*\r?\n((?:\1  .*\r?\n?)*)/gm)];
		assert.ok(checkouts.length, file);
		for (const c of checkouts) assert.match(c[0], /^\s+persist-credentials: false\s*$/m, `${file}: ${c[0].split("\n")[0].trim()}`);
		assert.equal(checkouts.length, (yaml.match(/uses: actions\/checkout@/g) ?? []).length, `${file}: every checkout was read`);
	}
	const watch = read(".github/workflows/upstream-watch.yml");
	assert.match(watch.slice(0, watch.search(/^jobs:/m)), /^permissions:\r?\n  contents: read\r?\n(?!  )/m, "the workflow's default: read only");
	const jobs = jobsOf(watch);
	assert.deepEqual(Object.keys(jobs), ["check", "test", "report"]);
	const perms = (job: string) => /^    permissions:\r?\n((?:      .*\r?\n)*)/m.exec(job)?.[1].trim().split(/\s*\r?\n\s*/);
	assert.deepEqual(perms(jobs.test), ["contents: read"], "the job that runs upstream's code reads the repo and nothing else");
	assert.match(jobs.test, /npm test/);
	assert.match(jobs.test, /pi-coding-agent@\$cli/);
	assert.deepEqual(perms(jobs.report), ["contents: read", "issues: write"]);
	assert.deepEqual(perms(jobs.check), ["contents: read", "issues: read"]);
	for (const name of ["check", "report"]) {
		assert.doesNotMatch(jobs[name], /npm (ci|test|install)|node --test|repository: Northernaut-AI|working-directory/, `${name} runs no upstream code`);
	}
	assert.match(jobs.report, /gh issue create/);
	assert.doesNotMatch(jobs.test, /gh issue|issues: write/);
	assert.match(jobs.report, /^    needs: \[check, test\]$/m);
	assert.match(jobs.report, /^    if: always\(\) && needs\.check\.outputs\.new == 'true'$/m, "a test job that failed still gets its issue");
	const release = jobsOf(read(".github/workflows/release.yml"));
	assert.deepEqual(Object.keys(release), ["test", "release"]);
	assert.deepEqual(perms(release.test), ["contents: read"], "the release's tests (and the Pi they install) cannot write");
	assert.match(release.test, /npm test/);
	assert.deepEqual(perms(release.release), ["contents: write"]);
	assert.match(release.release, /^    needs: test$/m);
	assert.match(release.release, /gh release create/);
	assert.doesNotMatch(release.release, /npm (ci|test|install|run)|node --test|pi-coding-agent|repository: Northernaut-AI/, "the job that can write installs nothing and runs no test");
});

/** The text of every `run:` of a workflow: a one-line value, or a `|` / `>` block (the lines indented deeper than its key). */
function runBlocks(yaml: string): string[] {
	const lines = yaml.split(/\r?\n/);
	const out: string[] = [];
	lines.forEach((line, i) => {
		const m = /^(\s*)(?:- )?run:\s*(.*)$/.exec(line);
		if (!m) return;
		if (!/^[|>][+-]?\s*$/.test(m[2])) return void out.push(m[2]);
		const keyIndent = m[1].length + (line.trimStart().startsWith("- ") ? 2 : 0);
		const body: string[] = [];
		for (let j = i + 1; j < lines.length && (!lines[j].trim() || lines[j].search(/\S/) > keyIndent); j++) body.push(lines[j]);
		out.push(body.join("\n"));
	});
	return out;
}

const WORKFLOWS = [".github/workflows/ci.yml", ".github/workflows/release.yml", ".github/workflows/upstream-watch.yml"];

test("no `run:` block puts a job's or a step's output into the script's text: they reach a shell only through env (#198)", () => {
	assert.deepEqual(runBlocks("    steps:\n      - run: echo ${{ needs.a.outputs.b }}\n      - name: x\n        run: |\n          a\n          echo ${{ steps.s.outputs.o }}\n\n          b\n        env:\n          X: ${{ needs.a.outputs.b }}\n"), ["echo ${{ needs.a.outputs.b }}", "          a\n          echo ${{ steps.s.outputs.o }}\n\n          b"], "the helper reads one-line and block runs, and stops at the next key");
	for (const file of WORKFLOWS) {
		const runs = runBlocks(read(file));
		assert.ok(runs.length, file);
		for (const r of runs) {
			assert.doesNotMatch(r, /\$\{\{\s*needs\./, `${file}: ${r.slice(0, 80)}`);
			assert.doesNotMatch(r, /\$\{\{\s*steps\.[\w-]+\.outputs/, `${file}: ${r.slice(0, 80)}`);
		}
	}
});

test("no workflow caches, shares artifacts or runs on pull_request_target; setup-node caches nothing (#198)", () => {
	for (const file of WORKFLOWS) {
		const yaml = read(file);
		assert.doesNotMatch(yaml, /actions\/cache@|upload-artifact|download-artifact|pull_request_target/, file);
		const setups = yaml.split(/\r?\n(?=\s+- )/).filter((st) => /uses: actions\/setup-node@/.test(st));
		assert.ok(setups.length, file);
		for (const st of setups) assert.match(st, /^\s+package-manager-cache: false\s*$/m, `${file}: setup-node with no cache`);
	}
});
