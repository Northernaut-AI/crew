import { gateTier2Globs, jobTier2Exclude } from "./ci-checks.ts";
import type { CrewConfig } from "./config.ts";
import { grantedTo } from "./flow-asks.ts";
import { testsLocally } from "./flow-steps.ts";
import type { EnvReader } from "./decisions.ts";
import { askedFor, listedBy } from "./owner-rules.ts";
import { ownerCommandsFor } from "./owner-job.ts";
import { type BuiltRules, runsWorkerCode } from "./owner-rows.ts";
import { gateLogPath } from "./gate-log.ts";
import { sandboxRoot, sandboxWidens } from "./sandbox.ts";
import type { Job, Step, StepRequest } from "./types.ts";

/**
 * The engine request for a step: CI allowlist and sandbox come only from the job. A person's one-time grant (#101) goes to the gate
 * on its own (CREW_GRANTED_COMMANDS), which allows only that exact command: they saw it, so the #69 limit on the list does not apply.
 * The repo's script commands go there too, exactly (#176), and pin npm's script shell (`scriptShell`), as a `gateList` value with `run: 1` does.
 * The owner's allowed commands (settings, ADR 0029) join them: exact ones as grants, prefixes on the allowed list only in a no-network sandbox.
 * A list mode job's `askOnly` patterns also take entries out of the job's own allowed list and the repo's script commands: a listed command always asks (#299 M2).
 * `rules`: the owner's command rows for CREW_COMMAND_RULES (`commandRulesFor`, ADR 0008 phase 2b): only `commandRows`, `outsideRows` and `turnedOff`, never `allowedCommands` or `askOnly`;
 * with `gateList` on also `listRules`, which a Pi step sends in their place (`list: 1`, phase 3).
 * `reads` (#299 M1): the gate's environment readers for the job's folder, which the owner's exact entries are filtered with at each step (`ownerCommandsFor`); without it none of them is sent (#309).
 * Every Tier 2 glob crew's own checks use goes to the gate too (#145, #159): the job's risk map and the settings, read fresh, and the built-in entries the settings leave out of a job with no map (#143, `jobTier2Exclude`). `home`: the crew home.
 */
export function stepRequest(job: Job, step: Step, cfg: CrewConfig, prompt: string, resume: boolean, home: string, reads?: EnvReader, rules?: BuiltRules): StepRequest {
	const own = ownerCommandsFor(job, home, reads);
	const list = allowedFor(job)?.filter((c) => !askedFor(job.askOnly, c, true));
	const allowed = list ? [...list, ...(sandboxWidens(job) ? own.prefix : [])] : []; // the owner's prefixes only in a no-network sandbox, never on the host, not even with crew's test run (ADR 0029)
	const repo = list ? (job.repoCommands ?? []).filter((c) => !askedFor(job.askOnly, c, false)) : []; // only where the job has an allowed list at all (#69)
	const precedents = (step.precedents ?? []).filter((c) => !listedBy(job, c)); // the person's precedents (#180, `usePrecedents`), never one the list mode asks for
	const granted = [...new Set([...grantedTo(job, step), ...repo, ...own.exact, ...precedents])]; // and the owner's exact commands (ADR 0029)
	const tier2 = gateTier2Globs(job, home);
	const exclude = jobTier2Exclude(job, home);
	return {
		role: step.role, sessionId: step.sessionId, model: step.model, tools: cfg.tools[step.role],
		prompt, cwd: job.repo, resume,
		...(allowed.length ? { allowedCommands: allowed } : {}),
		...(granted.length ? { grantedCommands: granted } : {}),
		...(repo.length || (rules?.list && runsWorkerCode(job)) ? { scriptShell: true } : {}), // `run: 1` lets the gate's class X run `npm test` and the like: npm's script shell is crew's then too (ADR 0008 phase 3)
		...(cfg.houseRules && step.role !== "picker" ? { houseRules: cfg.houseRules } : {}), // from settings.json only (`settingsConfigFor`, #272)
		...(step.role === "picker" ? { noContext: true } : {}), // as the judge: no repo context files, so the picker stays cheap and the repo cannot steer it (ADR 0037)
		...(tier2.length ? { tier2Globs: tier2 } : {}),
		...(exclude.length ? { tier2Exclude: exclude } : {}),
		...(job.tier2Off ? { tier2Off: true as const } : {}), // ADR 0036
		gateLog: gateLogPath(home, job.id),
		...(rules?.json ? { commandRules: rules.json } : {}),
		...(rules?.list ? { listRules: rules.list, ...(rules.listLeft === undefined ? {} : { listLeft: rules.listLeft }) } : {}),
		...(job.sandbox ? { sandbox: { name: job.sandbox, root: sandboxRoot(job.repo), ...(job.sandboxFrom ? { from: job.sandboxFrom } : {}) } } : {}),
	};
}

/**
 * The commands the gate runs with no Jev and no person. An allowed command runs files the worker can write, with your login,
 * so a local job gets the list only where that is already accepted (#69): in a sandbox container with no network that this step really runs in (`sandboxWidens`; nothing
 * it reads, such as a copied .env, can leave), or with crew's own test run opted in (`testsLocally`: never a board or fix job,
 * which act on other people's text and code).
 */
export const allowedFor = (job: Job): string[] | undefined => job.ci?.allowedCommands ?? (sandboxWidens(job) || testsLocally(job) ? job.allowedCommands : undefined);
