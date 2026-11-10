import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { tempDir } from "./helpers/temp.ts";

/** #248: crew's own crew-nohooks-* and crew-no-gh-* folders go when the process exits. */
test("a process that used noHooks and a no-GitHub-login step env leaves no crew temp folder", () => {
	const tmp = tempDir("crew-exit-tmp-");
	const script = join(tempDir("crew-exit-script-"), "child.ts");
	const src = join(import.meta.dirname, "..", "src");
	writeFileSync(script, `import { noHooks } from ${JSON.stringify(pathToFileURL(join(src, "run.ts")).href)};
import { stepEnv } from ${JSON.stringify(pathToFileURL(join(src, "engine.ts")).href)};
import { existsSync } from "node:fs";
const hooks = noHooks();
const gh = stepEnv({ role: "worker", sessionId: "s", model: "m/x", tools: ["bash"], prompt: "p", cwd: ".", resume: false }, process.env, ["GH_TOKEN"]).GH_CONFIG_DIR;
if (!existsSync(hooks) || !gh || !existsSync(gh)) throw new Error("folders not made");
`);
	const r = spawnSync(process.execPath, [script], { encoding: "utf8", env: { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp } });
	assert.equal(r.status, 0, r.stderr);
	assert.deepEqual(readdirSync(tmp), []);
});
