import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { localPlanStop, unattendedPushStop } from "../src/flow-stops.ts";
import { type FileChange, needsPerson } from "../src/list-stops.ts";
import { boardJobOptions } from "../src/board-cli.ts";
import { checkSettings, resolveRunOptions } from "../src/settings.ts";
import { filterKeepsGate, gateProven, gitRepoOf, piGlob } from "../src/gate-proof.ts";
import { hooksGlob, ignoredPaths } from "../src/git-base.ts";
import { execFileSync } from "node:child_process";
import type { Actions, Job } from "../src/types.ts";
import { tempDir } from "./helpers/temp.ts";

/** #188, ADR 0024: one exact stop list for every unattended change, and the skips on by default with a gate. */
const tmp = tempDir("crew-stop-list-");

/** Windows without Developer Mode cannot make a file symlink (a folder gets a junction instead): such a test skips there, and says why; elsewhere it always runs. */
function canLinkFiles(): boolean {
	if (process.platform !== "win32") return true;
	const dir = tempDir("crew-link-probe-");
	try {
		writeFileSync(join(dir, "a"), "");
		symlinkSync(join(dir, "a"), join(dir, "b"));
		return true;
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "EPERM") return false;
		throw e;
	} finally {
	}
}
const NO_FILE_LINKS = canLinkFiles() ? false : "Windows without the privilege to make a file symlink (Developer Mode, or SeCreateSymbolicLinkPrivilege)";
let n = 0;
/** Pi's settings in a new agent folder, with the gate's package installed where Pi puts each real source of it (fix round 4: the files must exist). */
function installedPi(settings: object): string {
	const d = join(tmp, `pi${n++}`);
	mkdirSync(d);
	writeFileSync(join(d, "settings.json"), JSON.stringify(settings));
	for (const p of (settings as { packages?: unknown[] }).packages ?? []) {
		const r = gitRepoOf(typeof p === "string" ? p : String((p as { source?: unknown }).source ?? ""));
		if (!r || r === "other") continue;
		const root = join(d, "git", r.host, ...r.path.split("/"));
		mkdirSync(join(root, "extensions"), { recursive: true });
		writeFileSync(join(root, "package.json"), JSON.stringify({ name: "northernaut-pi", pi: { extensions: ["./extensions/*.ts"] } }));
		for (const f of ["permission-gate.ts", "jev-router.ts"]) writeFileSync(join(root, "extensions", f), "");
	}
	return d;
}
const home = (settings?: object): string => {
	const d = join(tmp, `home${n++}`);
	mkdirSync(d);
	if (settings) writeFileSync(join(d, "settings.json"), JSON.stringify(settings));
	return d;
};
const job = (over: Partial<Job> = {}): Job => ({ id: "j202611080000abcd", task: "t", repo: join(tmp, "repo"), branch: "b", status: "reviewing", round: 1, steps: [{ role: "worker", round: 1, sessionId: "s", model: "m", status: "done", startedAt: "", cost: 0, headBefore: "a" }], costTotal: 0, costCap: 5, createdAt: "", updatedAt: "", riskMap: {}, ...over });
const f = (path: string, o: Partial<FileChange> = {}): FileChange => ({ path, status: "modified", removed: 0, ...o });
const push = (files: FileChange[], j = job(), h = home()) => unattendedPushStop({ diffChanges: async () => files } as unknown as Actions, j, "b".repeat(40), false, h);

describe("the stop list: each entry stops an unattended push, with its reason (#188)", () => {
	const cases: [string, FileChange[], RegExp][] = [
		["a Tier 2 path", [f("src/auth/login.ts")], /a Tier 2 path from crew's built-in list \(src\/auth\/login\.ts\)/],
		["CI config on the built-in Tier 2 list", [f(".github/workflows/ci.yml")], /a Tier 2 path from crew's built-in list \(\.github\/workflows\/ci\.yml\)/],
		["package.json on the built-in Tier 2 list", [f("web/package.json")], /a Tier 2 path/],
		["a migration on the built-in Tier 2 list", [f("migrations/0042_add_users.sql", { status: "added" })], /a Tier 2 path/],
		["crew's always-Tier-2 files", [f("CLAUDE.md")], /a Tier 2 path from crew's always-Tier-2 list/],
		[".env", [f(".env")], /looks like a secret \(.*\) \(\.env\)/],
		[".env in a folder, any case", [f("web/.ENV.local", { status: "added" })], /looks like a secret/],
		["a private key", [f("deploy/id_rsa", { status: "added" })], /looks like a secret \(.*\) \(deploy\/id_rsa\)/],
		["a certificate", [f("certs/server.pem")], /looks like a secret/],
		["a .crt certificate", [f("certs/ca.CRT")], /looks like a secret/],
		["a keystore", [f("android/release.jks")], /looks like a secret/],
		["a vault file", [f("secrets/db.kdbx")], /looks like a secret/],
		["a gpg file", [f("keys/backup.gpg")], /looks like a secret/],
		["an age file", [f("ops/token.age")], /looks like a secret/],
		["credentials", [f("config/credentials.json")], /looks like a secret/],
		["a service account", [f("gcp-service-account.json")], /looks like a secret/],
		["Terraform state", [f("infra/terraform.tfstate")], /looks like a secret/],
		["a deleted file", [f("src/old.ts", { status: "deleted", removed: 3 })], /a tracked file deleted that the plan does not name \(src\/old\.ts\)/],
	];
	for (const [what, files, note] of cases) {
		test(what, async () => {
			const stop = await push(files);
			assert.match(stop ?? "", note);
			assert.match(stop ?? "", /^stop list: .*: a person decides$/, "a call at once (#182), named as the stop list");
		});
	}

	test("a clean change needs no person", async () => {
		assert.equal(await push([f("src/a.ts", { removed: 10 }), f("docs/a.md", { status: "added" })]), undefined);
	});

	test("only Tier 2, crew's always list, deletions and secrets: lockfiles, manifests, migrations and CI config off the repo's Tier 2 list pass (owner's ruling)", async () => {
		const mapped = job({ riskMap: { globs: ["src/payments/**"] } });
		const others = [".github/workflows/ci.yml", "package.json", "pnpm-lock.yaml", "Cargo.toml", "go.sum", "db/migrations/1.sql", "src/big.ts"].map((p) => f(p));
		assert.equal(await push(others, mapped), undefined);
		assert.match((await push([f("src/payments/pay.ts")], mapped)) ?? "", /a Tier 2 path from risk-map\.yml \(src\/payments\/pay\.ts\)/);
		assert.match((await push([f(".env.production")], mapped)) ?? "", /looks like a secret/, "a .env file stops also when the risk map leaves .env out");
		assert.equal(await push([f(".env.example")], mapped), undefined);
	});

	test("a big change alone never calls the person in a local job; a list run keeps its rows (owner's ruling)", async () => {
		const big = [f("src/big.ts", { removed: 5000 }), f("assets/logo.png", { binary: true })];
		assert.equal(await push(big), undefined);
		assert.match(needsPerson(job({ listRun: "l202611080000abcd" }), big, home()) ?? "", /^list run stop: a file deleted, a binary file changed, or more than 300 lines removed \(assets\/logo\.png \(binary\), 5000 lines removed\)/);
		assert.throws(() => checkSettings({ maxChangedLines: 3000 }), /unknown setting: maxChangedLines/);
	});

	test("a deletion the plan names stopped at the plan, so the push does not ask again; one it does not name stops", async () => {
		const plan = "| # | Step | Files | Test | Tier |\n|---|---|---|---|---|\n| 1 | Drop the old page | src/old.ts (deleted) | x | 1 |";
		const j = job({ skipPlanApproval: true, steps: [{ role: "planner", round: 1, sessionId: "p", model: "m", status: "done", startedAt: "", cost: 0, output: plan }, ...job().steps] });
		assert.match(localPlanStop(j, plan, home())?.note ?? "", /stop list: a tracked file deleted that the plan does not name \(src\/old\.ts\)/, "the plan check of a job that skips its plan");
		assert.equal(needsPerson(j, [f("src/old.ts", { status: "deleted", removed: 5 })], home(), plan), undefined);
		assert.match(needsPerson(j, [f("src/other.ts", { status: "deleted", removed: 5 })], home(), plan) ?? "", /\(src\/other\.ts\)/);
	});

	test("a plan a person reads is not checked against the list: they read it", () => {
		const plan = "| # | Step | Files | Test | Tier |\n|---|---|---|---|---|\n| 1 | Rotate | certs/ca.pem | x | 1 |";
		assert.deepEqual(localPlanStop(job(), plan, home()), { status: "awaiting_plan_approval" });
		assert.match(localPlanStop(job({ skipPlanApproval: true }), plan, home())?.note ?? "", /stop list: a file that looks like a secret .* \(certs\/ca\.pem\)/);
	});

	test("#342: a code span in a plan row hides no Tier 2 file and no deletion from a job that skips its plan", () => {
		const head = "| # | Step | Files | Test | Tier | Done when |\n|---|---|---|---|---|---|\n";
		const tier2 = `${head}| 1 | edit \` | package.json \` | src/a.ts | t | 1 | done |`;
		assert.match(localPlanStop(job({ skipPlanApproval: true }), tier2, home())?.note ?? "", /plan touches .*package\.json/);
		const gone = `${head}| 1 | edit \` | src/gone.ts (deleted) \` | src/a.ts | t | 1 | done |`;
		assert.match(localPlanStop(job({ skipPlanApproval: true }), gone, home())?.note ?? "", /stop list: a tracked file deleted that the plan does not name \(src\/gone\.ts\)/);
		assert.equal(localPlanStop(job({ skipPlanApproval: true }), `${head}| 1 | fix \`a|b\` | src/a.ts | t | 1 | done |`, home()), undefined, "an ordinary | in a code span stops nothing");
	});

	test("a list run's job keeps its own name for the stop", () => {
		assert.match(needsPerson(job({ listRun: "l202611080000abcd" }), [f(".env")], home()) ?? "", /^list run stop: /);
	});

	test("the stop list cannot be loosened from .crew.json", () => {
		const repo = join(tmp, "repo-crewjson");
		mkdirSync(repo);
		writeFileSync(join(repo, ".crew.json"), JSON.stringify({ tier2: [] }));
		assert.match(needsPerson(job({ repo }), [f(".env")], home()) ?? "", /looks like a secret/);
	});
});

describe("the skips are on by default for a local job with a gate (#188)", () => {
	test("New job skips both; no gate skips none; a board job takes none from the default", () => {
		assert.deepEqual(resolveRunOptions({}, {}, false, true), { skipPlanApproval: true, skipPushApproval: true });
		assert.deepEqual(resolveRunOptions({}, {}, false, false), {}, "no proof of the gate: off");
		assert.deepEqual(resolveRunOptions({}, {}, true), {});
		assert.deepEqual(boardJobOptions({}, ["--issue", "7"], false), {});
		assert.deepEqual(boardJobOptions({}, ["--max", "2"], false), {});
	});
});

describe("proof of the gate (#188 fix round 1)", () => {
	const piHome = (packages: unknown[]) => installedPi({ packages });
	test("plain pi with the northernaut-pi package is proof; anything else is not", () => {
		const gate = piHome(["git:github.com/Northernaut-AI/northernaut-pi"]);
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: gate }), true);
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: piHome([]) }), false, "no gate package");
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: join(tmp, "nowhere") }), false, "no Pi settings");
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: gate, CREW_PI_NO_EXTENSIONS: "1" }), false, "crew-plain");
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: gate, CREW_PI: "/opt/my-pi-wrapper" }), false, "a command crew cannot look into");
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: gate, CREW_PI: "/usr/local/bin/pi" }), true);
	});

	test("the three holes of review F2 are closed: a filtered entry, pi config, a repo .pi/settings.json", () => {
		const npi = "git:github.com/Northernaut-AI/northernaut-pi";
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: piHome([{ source: npi, extensions: [] }]) }), false, "an entry that loads no extension");
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: piHome([{ source: npi, extensions: ["-extensions/permission-gate.ts"] }]) }), false, "pi config turned the gate off");
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: piHome([{ source: npi, extensions: ["extensions/*.ts", "!extensions/permission-gate.ts"] }]) }), false);
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: piHome([{ source: npi, extensions: ["extensions/jev-router.ts"] }]) }), false, "a selection without the gate");
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: piHome([{ source: npi, extensions: ["extensions/*.ts"] }]) }), true);
		const top = installedPi({ packages: [npi] });
		writeFileSync(join(top, "settings.json"), JSON.stringify({ packages: [npi], extensions: [`-${join(top, "git/github.com/Northernaut-AI/northernaut-pi/extensions/permission-gate.ts")}`] }));
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: top }), true, "Pi never applies a top-level entry to a package's files (fix round 4)");
		const gate = piHome([npi]);
		const repo = (project: string | undefined) => {
			const r = join(tmp, `prj${n++}`);
			mkdirSync(join(r, ".pi"), { recursive: true });
			if (project !== undefined) writeFileSync(join(r, ".pi", "settings.json"), project);
			return r;
		};
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: gate }, repo(undefined)), true, "no project settings");
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: gate }, repo(JSON.stringify({ packages: [{ source: npi, extensions: [] }] }))), false, "a project entry replaces the personal one");
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: gate }, repo(JSON.stringify({ packages: [{ source: npi, autoload: false, extensions: ["-extensions/permission-gate.ts"] }] }))), false, "a project delta that drops it");
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: gate }, repo(JSON.stringify({ packages: ["npm:other"] }))), true, "other project packages");
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: gate }, repo("{ not json")), false, "unreadable: no proof");
	});

	test("filterKeepsGate follows Pi's applyPatterns: selections, then !glob, then +path, then -path, whatever the order (fix round 3)", () => {
		assert.equal(filterKeepsGate(undefined), true);
		assert.equal(filterKeepsGate([]), false);
		assert.equal(filterKeepsGate(["-extensions/permission-gate.ts", "+extensions/permission-gate.ts"]), false, "-path wins over +path in Pi");
		assert.equal(filterKeepsGate(["extensions/jev-router.ts", "+extensions/permission-gate.ts"]), true, "+path adds it back");
		assert.equal(filterKeepsGate(["!**/permission-*", "+./extensions/permission-gate.ts"]), true);
		assert.equal(filterKeepsGate(["./extensions/permission-gate.ts"]), false, "Pi's glob does not drop ./: it selects nothing");
		assert.equal(filterKeepsGate(["permission-gate.ts"]), true, "a glob also matches the file's name");
		assert.equal(filterKeepsGate(["!permission-*"]), false);
		assert.equal(filterKeepsGate(["!extensions/{permission,x}-gate.ts"]), false, "a glob crew cannot read is no proof");
		assert.equal(filterKeepsGate(["!.ext*/**"]), true, "minimatch's dot rule: no match");
		assert.equal(filterKeepsGate("extensions"), false, "a shape crew does not know");
	});
});

describe("proof of the gate resists decoys and filters (fix round 3)", () => {
	const NPI = "git:github.com/Northernaut-AI/northernaut-pi";
	const piHome = installedPi;
	const tree = (settings: object | undefined) => {
		const r = join(tmp, `prj${n++}`);
		mkdirSync(join(r, ".pi"), { recursive: true });
		if (settings) writeFileSync(join(r, ".pi", "settings.json"), JSON.stringify(settings));
		return r;
	};
	const proven = (personal: object, project?: object) => gateProven({ PI_CODING_AGENT_DIR: piHome(personal) }, tree(project));

	test("only the gate's own source, in every spelling Pi takes for it; a source that only ends in northernaut-pi is another package", () => {
		for (const source of [NPI, "git:github.com/northernaut-ai/northernaut-pi@v0.4.0", "git:GitHub.com/Northernaut-AI/northernaut-pi.git", "https://github.com/Northernaut-AI/northernaut-pi.git", "https://www.github.com/Northernaut-AI/northernaut-pi", "ssh://git@github.com/Northernaut-AI/northernaut-pi.git", "git://github.com/Northernaut-AI/northernaut-pi", "git:git@github.com:Northernaut-AI/northernaut-pi.git", "git:github.com:NORTHERNAUT-AI/northernaut-pi", "git:github:Northernaut-AI/northernaut-pi", "git:Northernaut-AI/northernaut-pi#main", "git:https://github.com/Northernaut-AI/northernaut-pi"]) {
			assert.equal(proven({ packages: [source] }), true, source);
		}
		for (const source of ["git:github.com/someone/northernaut-pi", "https://evil.com/Northernaut-AI/northernaut-pi", "git:github.com.evil.com/Northernaut-AI/northernaut-pi", "git:gitlab:Northernaut-AI/northernaut-pi", "npm:northernaut-pi", "/home/me/src/northernaut-pi", "git@github.com:Northernaut-AI/northernaut-pi.git", "git+https://github.com/Northernaut-AI/northernaut-pi", "git:github.com/Northernaut-AI/northernaut-pi-fork"]) {
			assert.equal(proven({ packages: [source] }), false, source);
		}
		assert.equal(proven({ packages: [NPI, { source: "https://github.com/Northernaut-AI/northernaut-pi/tree/main", extensions: [] }] }), false, "a spelling crew cannot read that names it, next to the real one: no proof");
		assert.equal(proven({ packages: [NPI, { extensions: [] }] }), false, "an entry with no source");
	});

	test("every entry counts, not the first: a decoy, then the real source with its gate filtered out (review F3, G1 to G4)", () => {
		assert.equal(proven({ packages: [NPI] }, { packages: [{ source: "git:github.com/evil/northernaut-pi" }, { source: NPI, extensions: [] }] }), false, "G1: from the repo");
		assert.equal(proven({ packages: ["git:github.com/someone/northernaut-pi"] }), false, "G3: a decoy alone");
		assert.equal(proven({ packages: ["git:github.com/evil/northernaut-pi", { source: NPI, extensions: [] }] }), false, "G4");
		assert.equal(proven({ packages: [NPI, { source: "https://github.com/Northernaut-AI/northernaut-pi", extensions: ["-extensions/permission-gate.ts"] }] }), false, "a second spelling that turns it off");
		assert.equal(proven({ packages: ["git:github.com/evil/northernaut-pi", NPI, "npm:other"] }), true, "a decoy next to the real one changes nothing");
	});

	// Each case below was checked against Pi 1.4.0's own resolver (DefaultPackageManager.resolve), fix round 4.
	test("top-level extensions never filter a package's files, as in Pi: a person's own globs keep the proof", () => {
		assert.equal(proven({ packages: [NPI] }, { extensions: ["!**/permission-*"] }), true, "G2: Pi still loads the package's gate");
		assert.equal(proven({ packages: [NPI], extensions: ["!**"] }), true);
		assert.equal(proven({ packages: [NPI], extensions: ["~/mine/*.ts"] }), true, "a selection of the person's own extensions");
		assert.equal(proven({ packages: [NPI], extensions: ["-git/github.com/Northernaut-AI/northernaut-pi/extensions/permission-gate.ts"] }), true, "the same path the package added first keeps its state");
		assert.equal(proven({ packages: [NPI], extensions: "x" }), false, "a shape crew does not know");
		const pi = installedPi({ packages: [NPI] });
		writeFileSync(join(pi, "settings.json"), JSON.stringify({ packages: [NPI], extensions: [join(pi, "git/github.com/Northernaut-AI/northernaut-pi/extensions/permission-gate.ts"), "!**/permission-*"] }));
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: pi }, tree(undefined)), true, "the package's own path listed again and excluded: the package added it first");
	});

	test("another path to a gate file that top-level extensions or the auto folder load, and turn off, outranks the package: no proof", { skip: NO_FILE_LINKS }, () => {
		const pi = installedPi({ packages: [NPI] });
		const gateFile = join(pi, "git/github.com/Northernaut-AI/northernaut-pi/extensions/permission-gate.ts");
		symlinkSync(gateFile, join(pi, "g.ts"));
		writeFileSync(join(pi, "settings.json"), JSON.stringify({ packages: [NPI], extensions: [join(pi, "g.ts"), "!g.ts"] }));
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: pi }, tree(undefined)), false, "a listed symlink, excluded");
		writeFileSync(join(pi, "settings.json"), JSON.stringify({ packages: [NPI], extensions: [join(pi, "g.ts")] }));
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: pi }, tree(undefined)), true, "listed and on");
		const repo = tree({ extensions: ["!extensions/y.ts"] });
		mkdirSync(join(repo, ".pi", "extensions"));
		symlinkSync(gateFile, join(repo, ".pi", "extensions", "y.ts"));
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: installedPi({ packages: [NPI] }) }, repo), true, "another Pi folder's gate is not this file");
		writeFileSync(join(pi, "settings.json"), JSON.stringify({ packages: [NPI] }));
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: pi }, repo), false, "the repo's auto folder, a symlink to the gate, excluded");
	});

	test("a local path entry of the gate's folder must keep it too; a local path crew cannot resolve is no proof (fix round 4, review F4 I1)", () => {
		const pi = installedPi({ packages: [NPI] });
		const root = join(pi, "git/github.com/Northernaut-AI/northernaut-pi");
		const withPersonal = (packages: unknown[]) => (writeFileSync(join(pi, "settings.json"), JSON.stringify({ packages })), pi);
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: pi }, tree({ packages: [{ source: root, extensions: [] }] })), false, "the repo's alias of the install folder, filtered out");
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: pi }, tree({ packages: [{ source: root, extensions: ["!**"] }] })), false);
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: pi }, tree({ packages: [{ source: root }] })), true, "an alias that keeps it");
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: withPersonal([{ source: "./git/github.com/Northernaut-AI/northernaut-pi", extensions: [] }, NPI]) }, tree(undefined)), false, "a relative alias in Pi's settings");
		rmSync(join(root, "package.json")); // a symlink is known by its real path, not by the name in package.json
		symlinkSync(root, join(pi, "gl"), "junction"); // a folder link Windows makes with no admin right; elsewhere a plain symlink
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: withPersonal([{ source: join(pi, "gl"), extensions: [] }, NPI]) }, tree(undefined)), false, "a symlink to the folder");
		const checkout = join(tmp, `co${n++}`);
		mkdirSync(checkout);
		writeFileSync(join(checkout, "package.json"), JSON.stringify({ name: "northernaut-pi" }));
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: withPersonal([NPI, { source: checkout, extensions: [] }]) }, tree(undefined)), false, "a folder whose package.json names the gate");
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: withPersonal([NPI, "/nowhere/at/all"]) }, tree(undefined)), false, "a local path crew cannot resolve");
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: withPersonal([NPI, join(root, "extensions/permission-gate.ts")]) }, tree(undefined)), true, "the gate's file itself: Pi loads it on");
	});

	test("the gate's files must exist where Pi loads them (fix round 4, review F4 m6)", () => {
		const pi = installedPi({ packages: [NPI] });
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: pi }), true);
		rmSync(join(pi, "git/github.com/Northernaut-AI/northernaut-pi/extensions/permission-gate.ts"));
		assert.equal(gateProven({ PI_CODING_AGENT_DIR: pi }), false, "configured, but not installed (offline, or a failed clone)");
	});

	test("piGlob reads globs as minimatch does (checked against Pi's minimatch 10.2.6), and refuses syntax it does not read", () => {
		const yes: [string, string][] = [["**/permission-*", "a/extensions/permission-gate.ts"], ["extensions/*.ts", "extensions/permission-gate.ts"], ["a/**/b", "a/b"], ["../**", "../git/x.ts"], ["/h/**/x.ts", "/h/a/x.ts"], [".pi/**", ".pi/a"]];
		const no: [string, string][] = [["a/**", "a"], ["**", "a/.b"], ["*", ".pi"], ["**/x.ts", "/h/.pi/x.ts"], ["*", ""], [".*/**", "../x"], ["Extensions/*.ts", "extensions/a.ts"]];
		for (const [p, path] of yes) assert.equal(piGlob(p, path), true, `${p} ${path}`);
		for (const [p, path] of no) assert.equal(piGlob(p, path), false, `${p} ${path}`);
		for (const p of ["{a,b}", "[ab]", "+(a)", "a\\b", "!a", "#a", "a//b", "a/../b"]) assert.equal(piGlob(p, "a"), undefined, p);
		assert.deepEqual(gitRepoOf("git:github.com/Northernaut-AI/northernaut-pi.git@v1"), { host: "github.com", path: "Northernaut-AI/northernaut-pi" });
		assert.equal(gitRepoOf("npm:northernaut-pi"), "other");
	});

	test("the repo's own entry of the gate: only an autoload: false change of the personal one, and not one that turns it off", () => {
		assert.equal(proven({ packages: [NPI] }, { packages: [NPI] }), false, "it would load the gate from inside the job's tree");
		assert.equal(proven({ packages: [NPI] }, { packages: [{ source: NPI, autoload: false, extensions: ["-extensions/jev-router.ts"] }] }), true);
		assert.equal(proven({ packages: [NPI] }, { packages: [{ source: NPI, autoload: false, extensions: ["!extensions/*"] }] }), false);
		assert.equal(proven({ packages: [NPI] }, { packages: [{ source: "git:github.com/northernaut-ai/northernaut-pi", autoload: false }] }), false, "another name in Pi: no personal entry to change");
		assert.equal(proven({ packages: [{ source: NPI, autoload: false, extensions: ["+extensions/permission-gate.ts"] }] }), true, "a personal autoload: false that names it on");
		assert.equal(proven({ packages: [{ source: NPI, autoload: false }] }), false, "a personal autoload: false that loads nothing");
	});
});

describe("a force-added git-ignored file stops the push (#188 fix round 1)", { skip: process.platform === "win32" }, () => {
	test("a file the main checkout ignores is a secret-like file; an ignored path that is not added is not checked", async () => {
		const repo = join(tmp, `ign${n++}`);
		mkdirSync(repo);
		execFileSync("git", ["init", "-q"], { cwd: repo });
		writeFileSync(join(repo, ".gitignore"), "config/local.json\n*.log\n");
		assert.deepEqual(await ignoredPaths(repo, ["config/local.json", "src/a.ts", "x.log"]), ["config/local.json", "x.log"]);
		assert.deepEqual(await ignoredPaths(repo, ["src/a.ts"]), []);
		const actions = { diffChanges: async () => [f("config/local.json", { status: "added" }), f("src/a.ts")], ignoredPaths } as unknown as Actions;
		const stop = await unattendedPushStop(actions, job({ repo }), "b".repeat(40), false, home());
		assert.match(stop ?? "", /looks like a secret \(.*git-ignored file\) \(config\/local\.json\)/);
	});
});

describe("crew always stops: files that change how crew or your tools run (fix round 2)", () => {
	const ALWAYS = [".crew.json", ".githooks/pre-push", ".husky/pre-commit", ".gitmodules", "web/.npmrc", ".yarnrc", ".yarnrc.yml", ".yarn/releases/yarn.cjs", ".pnpmfile.cjs", "bunfig.toml", "pnpm-workspace.yaml", "risk-map.yml", ".pi/settings.json", "product-pack.yml", ".claude/settings.json", ".mcp.json", "CLAUDE.md"];
	for (const map of [{}, { globs: ["src/payments/**"] }]) {
		for (const path of ALWAYS) {
			test(`${path}, ${map.globs ? "with" : "without"} a risk map`, async () => {
				const stop = await push([f(path)], job({ riskMap: map }));
				assert.match(stop ?? "", new RegExp(`(changes how crew or your tools run|Tier 2 path).*\\(${path.replaceAll(".", "\\.").replaceAll("/", "\\/")}\\)`));
			});
		}
		test(`a nested git repository, ${map.globs ? "with" : "without"} a risk map`, async () => {
			assert.match((await push([f("vendor/lib", { status: "added", gitlink: true })], job({ riskMap: map }))) ?? "", /changes how crew or your tools run .*\(vendor\/lib\)/);
		});
	}

	// fix round 3: agent context files, hook managers, and editor and dev-environment runners
	const TOOLS = ["AGENTS.md", "pkg/AGENTS.md", "AGENTS.override.md", "web/AGENTS.override.md", "lefthook.yml", "lefthook.yaml", ".lefthook.yml", "lefthook-local.yml", ".pre-commit-config.yaml", ".overcommit.yml", ".huskyrc", ".huskyrc.json", ".lintstagedrc", ".lintstagedrc.mjs", "lint-staged.config.js", "simple-git-hooks.json", ".simple-git-hooks.cjs", ".lefthook.yaml", "lefthook-local.yaml", ".lefthook-local.yml", ".vscode/tasks.json", ".vscode/launch.json", ".devcontainer/devcontainer.json", ".devcontainer/Dockerfile", ".devcontainer.json", "mise.toml", ".mise.toml", ".tool-versions", ".envrc",
		// fix round 4
		".agents/skills/x/SKILL.md", "pkg/.agents/skills/y/SKILL.md", ".config/mise.toml", ".config/mise/config.toml", ".config/mise/conf.d/a.toml", "mise.local.toml", ".mise.local.toml", "mise.dev.toml", ".mise/config.toml", "mise/config.toml", ".vscode/settings.json"];
	for (const map of [{}, { globs: ["src/payments/**"] }]) {
		test(`agent context files, hook managers and dev-environment runners, ${map.globs ? "with" : "without"} a risk map`, async () => {
			for (const path of TOOLS) assert.match((await push([f(path)], job({ riskMap: map }))) ?? "", /changes how crew or your tools run .*AGENTS\.md, git hooks and hook managers, .*editor and dev-environment runners/, path);
			assert.equal(await push([f(".vscode/extensions.json"), f("docs/agents.txt"), f("src/mise.ts")], job({ riskMap: map })), undefined, "other files do not stop");
		});
	}

	test("the folder core.hooksPath names stops too", async () => {
		const actions = { diffChanges: async () => [f("scripts/hooks/pre-commit")], hooksGlob: async () => ["scripts/hooks/**"] } as unknown as Actions;
		assert.match((await unattendedPushStop(actions, job({ riskMap: { globs: [] } }), "b".repeat(40), false, home())) ?? "", /changes how crew or your tools run .*\(scripts\/hooks\/pre-commit\)/);
	});

	test("no setting removes them: tier2Exclude and tier2Paths only touch the Tier 2 row", async () => {
		const h = home({ tier2Exclude: [".npmrc", "**/.npmrc", "package.json", "**/package.json"] });
		assert.match((await push([f(".npmrc")], job(), h)) ?? "", /changes how crew or your tools run/);
	});
});

describe("hooksGlob reads core.hooksPath (fix round 2)", { skip: process.platform === "win32" }, () => {
	test("a folder in the repo is a glob, also as an absolute path into the repo (fix round 3); unset or outside is none", async () => {
		const repo = join(tmp, `hooks${n++}`);
		mkdirSync(join(repo, "tools", "hooks"), { recursive: true });
		execFileSync("git", ["init", "-q"], { cwd: repo });
		assert.deepEqual(await hooksGlob(repo), []);
		const top = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: repo, encoding: "utf8" }).trim();
		for (const [value, want] of [["./scripts/hooks/", ["scripts/hooks/**"]], [".husky/_", [".husky/_/**"]], [join(repo, "tools", "hooks"), ["tools/hooks/**"]], [`${top}/not-yet/`, ["not-yet/**"]], ["/etc/hooks", []], [join(repo, "..", "elsewhere"), []], ["../elsewhere", []]] as const) {
			execFileSync("git", ["config", "core.hooksPath", value], { cwd: repo });
			assert.deepEqual(await hooksGlob(repo), [...want], value);
		}
	});
});
