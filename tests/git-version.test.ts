import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { GitActions } from "../src/actions.ts";

/** Its own file: the version check is cached once per process. */
test("an older git refuses a conflict fix's merge with a clear message (#94: git show --remerge-diff, merge-tree)", { skip: process.platform === "win32" }, async () => {
	const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
	const bin = mkdtempSync(join(tmpdir(), "crew-oldgit-"));
	writeFileSync(join(bin, "git"), `#!/bin/sh\ncase " $* " in *" --version "*) echo "git version 2.35.1" ;; *) exec ${real} "$@" ;; esac\n`);
	chmodSync(join(bin, "git"), 0o755);
	const repo = mkdtempSync(join(tmpdir(), "crew-oldgit-repo-"));
	execFileSync(real, ["init", "-q", repo]);
	const saved = process.env.PATH;
	process.env.PATH = `${bin}${delimiter}${saved}`;
	try {
		await assert.rejects(new GitActions().mergeConflicts(repo, "a".repeat(40)), /git version 2\.35\.1: crew needs git 2\.38 or later \(git merge-tree --write-tree, and git show --remerge-diff for a conflict fix's review\)/);
	} finally {
		process.env.PATH = saved;
	}
});
