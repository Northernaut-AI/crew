import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { tempDir } from "./helpers/temp.ts";

// CI bills private-repo minutes (macOS 10x). These tests pin the rules that keep the bill down; see CONTRIBUTING.md "What CI runs when".
const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
/** A job's text, from its `  name:` line to the next job. */
const job = (name: string): string => ci.slice(ci.search(/^jobs:\s*$/m)).split(/\r?\n(?=  [\w-]+:\s*$)/m).slice(1).find((j) => j.trim().startsWith(`${name}:`)) ?? "";

describe("ci.yml triggers and cost rules", () => {
	test("runs on pull_request, workflow_dispatch and a weekly schedule only: never on push", () => {
		const on = ci.slice(ci.search(/^on:/m), ci.search(/^permissions:/m)).replace(/^\s*#.*$/gm, "");
		assert.deepEqual([...on.matchAll(/^  (\w+):/gm)].map((m) => m[1]), ["pull_request", "workflow_dispatch", "schedule"]);
		assert.match(on, /^    - cron: "[^"]+"$/m);
		assert.doesNotMatch(ci, /^\s*push:/m);
	});

	test("a newer run of the same PR cancels the older one", () => {
		assert.match(ci, /^concurrency:\n  group: ci-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}\n  cancel-in-progress: true$/m);
	});

	test("jobs keep their names, so branch protection still matches", () => {
		assert.deepEqual([...ci.slice(ci.search(/^jobs:\s*$/m)).matchAll(/^  ([\w-]+):\s*$/gm)].map((m) => m[1]), ["changes", "test", "macos", "ui"]);
	});

	test("macos and ui wait for `changes` and run on its outputs, or when it failed; test runs on every PR", () => {
		for (const name of ["macos", "ui"]) {
			const j = job(name);
			assert.match(j, /^    needs: changes$/m, name);
			assert.match(j, new RegExp(`^    if: \\$\\{\\{ !cancelled\\(\\) && \\(needs\\.changes\\.result != 'success' \\|\\| needs\\.changes\\.outputs\\.${name} == 'true'\\) \\}\\}$`, "m"), name);
		}
		assert.doesNotMatch(job("test"), /needs:|changes/, "no wait on `changes`");
		assert.match(job("test"), /^    if: github\.event_name != 'schedule'$/m, "the weekly run is for macOS");
	});

	test("`changes` installs nothing, checks out with full history and no credentials, and passes event data through env only", () => {
		const j = job("changes");
		assert.doesNotMatch(j, /npm|setup-node|NORTHERNAUT_PI_TOKEN/);
		assert.match(j, /^          fetch-depth: 0\n          persist-credentials: false$/m);
		assert.match(j, /^          BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}$/m);
		assert.match(j, /^          EVENT_NAME: \$\{\{ github\.event_name \}\}$/m);
	});

	test("no `${{` in any run: text (event data reaches a shell through env)", () => {
		const lines = ci.split(/\r?\n/);
		lines.forEach((l, i) => {
			if (!/^\s*(?:- )?run:/.test(l)) return;
			const indent = l.search(/\S/) + (l.trimStart().startsWith("- ") ? 2 : 0);
			const body = [l];
			for (let k = i + 1; k < lines.length && (!lines[k].trim() || lines[k].search(/\S/) > indent); k++) body.push(lines[k]);
			assert.doesNotMatch(body.join("\n"), /\$\{\{/, l.trim());
		});
	});
});

// The script runs on the ubuntu runner only; on Windows `bash` is often WSL, which sees another file system.
describe("the `changes` script", { skip: process.platform === "win32" ? "a bash script for the ubuntu runner" : false }, () => {
	const script = /^      - id: paths\n(?:        #.*\n)*        run: \|\n((?:          .*\n|\n)+?)        env:/m.exec(ci)?.[1].replace(/^ {10}/gm, "");
	const run = (event: string, files: string[]): Record<string, string> => {
		assert.ok(script, "the script was found in ci.yml");
		const dir = tempDir("crew-ci-");
		const git = (...a: string[]) => {
			const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, encoding: "utf8" });
			assert.equal(r.status, 0, r.stderr);
			return r.stdout.trim();
		};
		git("init", "-q");
		writeFileSync(join(dir, "README.md"), "x");
		git("add", ".");
		git("commit", "-qm", "base");
		const base = git("rev-parse", "HEAD");
		for (const f of files) {
			mkdirSync(dirname(join(dir, f)), { recursive: true });
			writeFileSync(join(dir, f), "y");
		}
		git("add", ".");
		git("commit", "-qm", "pr", "--allow-empty");
		const out = join(dir, "..", `out-${base}`);
		const r = spawnSync("bash", ["-c", script as string], { cwd: dir, encoding: "utf8", env: { ...process.env, EVENT_NAME: event, BASE_SHA: base, GITHUB_OUTPUT: out } });
		assert.equal(r.status, 0, r.stderr);
		const lines = readFileSync(out, "utf8").trim().split("\n");
		return Object.fromEntries(lines.map((l) => l.split("=")));
	};
	const pr = (...files: string[]) => run("pull_request", files);

	test("a docs-only PR runs neither macOS nor the browser check", () => assert.deepEqual(pr("README.md", "docs/a.md", "src/flow.ts"), { macos: "false", ui: "false" }));
	test("macOS paths turn macos on", () => {
		for (const f of ["src/sandbox.ts", "src/engines/claude.ts", "src/engine.ts", "src/engines/jev-broker.ts", "src/run-options.ts", "src/git-base.ts", "package.json", "package-lock.json", ".node-version", ".github/workflows/ci.yml", "tests/helpers/temp.ts", "tests/sandbox.test.ts", "tests/jev.test.ts"]) {
			assert.equal(pr(f).macos, "true", f);
		}
	});
	test("panel paths turn ui on, and only those", () => {
		for (const f of ["src/panel/ui/app.js", "src/panel/server.ts", "scripts/ui-check.mjs", "package.json", ".node-version", ".github/workflows/ci.yml"]) assert.equal(pr(f).ui, "true", f);
		assert.equal(pr("src/flow.ts").ui, "false");
		assert.equal(pr("src/panel-x.ts").ui, "false");
	});
	test("a manual run runs both; the weekly run runs macOS only", () => {
		assert.deepEqual(run("workflow_dispatch", []), { macos: "true", ui: "true" });
		assert.deepEqual(run("schedule", []), { macos: "true", ui: "false" });
	});
});
