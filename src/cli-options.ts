import { resolve } from "node:path";
import { SAFE_BRANCH } from "./actions.ts";
import { optionValue, parseCostCap } from "./ci.ts";
import { type CostCap, parseModelArgs, type RoleModels } from "./config.ts";
import { APPROVALS, type Approvals } from "./owner-rules.ts";
import { isLoopback } from "./panel/host.ts";
import { pickModeArg } from "./pick-mode.ts";
import { pickSkipsArg } from "./pick-phases.ts";
import { SETTINGS_ENGINES, type SettingsEngine } from "./settings.ts";
import { positional } from "./cli-args.ts";
import type { Job, PickMode } from "./types.ts";

const RUN_VALUE_OPTIONS = ["--repo", "--cost-cap", "--model", "--base", "--engine", "--approvals", "--pick-mode"];
const RUN_FLAGS = ["--no-issues", "--file-issues", "--auto-approve", "--no-auto-approve", "--skip-plan-approval", "--no-skip-plan-approval", "--skip-push-approval", "--no-skip-push-approval", "--skip-merge-approval", "--no-skip-merge-approval", "--run-tests", "--no-run-tests", "--triage", "--no-triage", "--file-enhancements", "--no-file-enhancements", "--skip-plan", "--no-skip-plan", "--skip-review", "--no-skip-review", "--pick-skips", "--no-pick-skips"];

/** `crew run` options, without --ci. A CI-only flag is an error: ignoring it would do what you tried to rule out. */
export function runArgs(args: string[], cwd = process.cwd()): { task: string; repo: string; base?: string; noIssues?: boolean; autoApprove?: boolean; skipPlanApproval?: boolean; skipPushApproval?: boolean; skipPlan?: boolean; skipReview?: boolean; pickSkips?: boolean; skipMergeApproval?: boolean; runTests?: boolean; triage?: boolean; fileEnhancements?: boolean; engine?: SettingsEngine; approvals?: Approvals; models?: RoleModels; costCap?: CostCap; pickMode?: PickMode } {
	for (const flag of ["--confirm-pr", "--run-hooks"]) if (args.includes(flag)) throw new Error(`${flag} needs --ci`);
	// A typo in an opt-out (`--no-auto-aprove`) must not leave the global skip on (#77).
	for (let i = 0; i < args.length; i++) {
		if (RUN_VALUE_OPTIONS.includes(args[i])) i++;
		else if (args[i].startsWith("--") && !RUN_FLAGS.includes(args[i])) throw new Error(`unknown option ${args[i]} (see crew help)`);
	}
	const choice = (on: string, off: string) => {
		if (args.includes(on) && args.includes(off)) throw new Error(`choose one of ${on} and ${off}`);
		return args.includes(on) ? true : args.includes(off) ? false : undefined;
	};
	const task = positional(args, RUN_VALUE_OPTIONS).join(" ").trim();
	if (!task) throw new Error('usage: crew run "<task>" [--repo <path>] [--base <branch>] [--cost-cap <usd or unlimited>] [--no-issues | --file-issues] [--auto-approve | --no-auto-approve] [--skip-plan-approval | --no-skip-plan-approval] [--skip-push-approval | --no-skip-push-approval] [--skip-plan | --no-skip-plan] [--skip-review | --no-skip-review] [--pick-skips | --no-pick-skips] [--skip-merge-approval] [--run-tests | --no-run-tests] [--triage | --no-triage] [--file-enhancements | --no-file-enhancements] [--engine <pi|claude>] [--approvals <ask|list>] [--model <role>=<model>] [--pick-mode <cost|moderate|best>]');
	const costCap = parseCostCap(optionValue(args, "--cost-cap"));
	const pickMode = pickModeArg(args);
	const noIssues = choice("--no-issues", "--file-issues");
	const autoApprove = choice("--auto-approve", "--no-auto-approve");
	const skipPlanApproval = choice("--skip-plan-approval", "--no-skip-plan-approval");
	const skipPushApproval = choice("--skip-push-approval", "--no-skip-push-approval");
	const skipMergeApproval = choice("--skip-merge-approval", "--no-skip-merge-approval");
	const [skipPlan, skipReview, pickSkips] = [choice("--skip-plan", "--no-skip-plan"), choice("--skip-review", "--no-skip-review"), pickSkipsArg(args)]; // ADR 0045, ADR 0046
	const runTests = choice("--run-tests", "--no-run-tests");
	const triage = choice("--triage", "--no-triage");
	const fileEnhancements = choice("--file-enhancements", "--no-file-enhancements");
	const models = parseModelArgs(args);
	const base = optionValue(args, "--base");
	if (base !== undefined && !SAFE_BRANCH.test(base)) throw new Error("--base must be a branch name");
	const engine = optionValue(args, "--engine");
	if (engine !== undefined && !SETTINGS_ENGINES.includes(engine as SettingsEngine)) throw new Error(`--engine must be one of ${SETTINGS_ENGINES.join(", ")}`);
	const approvals = optionValue(args, "--approvals");
	if (approvals !== undefined && !APPROVALS.includes(approvals as Approvals)) throw new Error(`--approvals must be one of ${APPROVALS.join(", ")}`);
	return { task, repo: resolve(optionValue(args, "--repo") ?? cwd), ...(base ? { base } : {}), ...(noIssues !== undefined ? { noIssues } : {}), ...(autoApprove !== undefined ? { autoApprove } : {}), ...(skipPlanApproval !== undefined ? { skipPlanApproval } : {}), ...(skipPushApproval !== undefined ? { skipPushApproval } : {}), ...(skipPlan !== undefined ? { skipPlan } : {}), ...(skipReview !== undefined ? { skipReview } : {}), ...(pickSkips !== undefined ? { pickSkips } : {}), ...(skipMergeApproval !== undefined ? { skipMergeApproval } : {}), ...(runTests !== undefined ? { runTests } : {}), ...(triage !== undefined ? { triage } : {}), ...(fileEnhancements !== undefined ? { fileEnhancements } : {}), ...(engine ? { engine: engine as SettingsEngine } : {}), ...(approvals ? { approvals: approvals as Approvals } : {}), ...(models ? { models } : {}), ...(costCap !== undefined ? { costCap } : {}), ...(pickMode ? { pickMode } : {}) };
}

/** `crew panel` options. The host stays on this machine unless you name another one on purpose. */
export function panelArgs(args: string[]): { port: number; host: string; exposed: boolean; allowPlain?: boolean; insecureHttp?: boolean; newToken?: boolean } {
	const opt = (name: string) => {
		const i = args.indexOf(name);
		if (i >= 0 && args[i + 1] === undefined) throw new Error(`${name} needs a value`);
		return i >= 0 ? args[i + 1] : undefined;
	};
	const unknown = args.find((a, i) => a.startsWith("--") && !["--host", "--port", "--allow-plain", "--insecure-http", "--new-token"].includes(a) && !["--host", "--port"].includes(args[i - 1])); if (unknown) throw new Error(`unknown option ${unknown}: crew panel takes --port, --host, --insecure-http, --allow-plain and --new-token`);
	const host = opt("--host") ?? "127.0.0.1";
	if (!/^[A-Za-z0-9.:_-]+$/.test(host) || host.startsWith("-")) throw new Error("--host must be an IP address or host name");
	const portText = opt("--port");
	const port = portText === undefined ? 4317 : Number(portText);
	if (!(Number.isInteger(port) && port >= 1 && port <= 65535)) throw new Error("--port must be a number from 1 to 65535");
	return { port, host, exposed: !isLoopback(host), ...(args.includes("--allow-plain") ? { allowPlain: true } : {}), ...(args.includes("--insecure-http") ? { insecureHttp: true } : {}), ...(args.includes("--new-token") ? { newToken: true } : {}) };
}

/** `crew resume` options. A bad --cost-cap is an error: resuming at the old cap would look like it worked. */
export function resumeArgs(args: string[]): { id?: string; costCap?: CostCap; pickMode?: PickMode; capOnly?: true } {
	const id = positional(args, ["--cost-cap", "--pick-mode"])[0];
	const costCap = parseCostCap(optionValue(args, "--cost-cap"));
	const pickMode = pickModeArg(args); // #381
	const capOnly = args.includes("--cap-only");
	if (capOnly && costCap === undefined && !pickMode) throw new Error("--cap-only needs --cost-cap or --pick-mode: crew resume <job> --cost-cap <usd> --cap-only");
	if (costCap === undefined && !pickMode) return { id };
	if (!id) throw new Error(costCap === undefined ? "--pick-mode needs a job: crew resume <job> --pick-mode <mode>" : "--cost-cap needs a job: crew resume <job> --cost-cap <usd>");
	return { id, ...(costCap !== undefined ? { costCap } : {}), ...(pickMode ? { pickMode } : {}), ...(capOnly ? { capOnly: true as const } : {}) };
}
