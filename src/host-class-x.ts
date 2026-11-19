import { withoutGitLogin } from "./engine.ts";
import { piAuthReady } from "./engines/jev.ts";
import { scrubbedEnv } from "./run.ts";
import type { StepRequest } from "./types.ts";

/**
 * ADR 0040: the base environment of a Pi step that sends the `gateList` value with `run: 1` and has no sandbox: crew's own, scrubbed as its test run is
 * (`scrubbedEnv`, `withoutGitLogin`), so the gate may list class X there (northernaut-pi ADR 0008 decision 4.5, rule `env-not-scrubbed`). Only when Pi, in that
 * environment, still has the step's model and Jev (`pi auth check`, never `--credentials`); else `why` names the check, the step starts from crew's own
 * environment, and class X stays off. Undefined when the step does not ask for class X on the host. `ready`: tests only.
 */
export function hostClassXBase(req: StepRequest, base: NodeJS.ProcessEnv, command: string, ready: typeof piAuthReady = piAuthReady): { env: NodeJS.ProcessEnv } | { why: string } | undefined {
	if (req.sandbox || !req.listRules || (JSON.parse(req.listRules) as { run?: unknown }).run !== 1) return undefined;
	const env = withoutGitLogin(scrubbedEnv(base));
	// ponytail: no cache, two `pi auth check` runs (5 s at most each) before each such step; cache per model like `hasJevKey` if steps feel slow.
	if (!ready(command, env, ["--model", req.model])) return { why: `Pi has no login for ${req.model} that works without your environment's keys (\`pi auth check --model ${req.model}\`)` };
	if (!ready(command, env, ["--provider", "typesafe"])) return { why: "Pi has no Typesafe login for Jev that works without your environment's keys (`pi auth check --provider typesafe`)" };
	return { env };
}
