import type { CommandAsk, Role } from "./types.ts";

/** The engine contract (moved from src/types.ts for its file limit): one step's request and result, and the engine that runs it. */

export interface StepRequest {
	role: Role;
	sessionId: string;
	model: string;
	tools: string[];
	prompt: string;
	cwd: string;
	/** True when continuing a step that was cut off. */
	resume: boolean;
	/** Use only the skills in this folder (improve trials test edited skills this way). */
	skillsDir?: string;
	/** Per-step time limit; the engine default applies when unset. */
	timeoutMs?: number;
	/** Aborts the step: its job was rejected from another process (#55). */
	signal?: AbortSignal;
	/** Commands the permission gate allows without Jev (passed to Pi as CREW_ALLOWED_COMMANDS): CI, and local jobs (#69). */
	allowedCommands?: string[];
	/** A person's one-time grants (#101, ADR 0014), passed to Pi as CREW_GRANTED_COMMANDS: the gate allows only the exact command. */
	grantedCommands?: string[];
	/** The job's repo script commands are among the grants (#176): npm's script shell is pinned to the platform default (npm_config_script_shell). */
	scriptShell?: true;
	/** Tier 2 globs from crew's settings (#145), passed to Pi as CREW_TIER2_GLOBS: the gate adds them to its own list. */
	tier2Globs?: string[];
	/** Built-in Tier 2 entries the settings leave out (#143), passed to Pi as CREW_TIER2_EXCLUDE: the gate drops them only with no risk-map.yml. */
	tier2Exclude?: string[];
	/** The job's `tier2Off` (ADR 0036), passed as CREW_TIER2_OFF=1: the gate keeps only `tier2Globs` as Tier 2 (northernaut-pi ADR 0009). */
	tier2Off?: true;
	/** Run Pi's bash tool in this container (CREW_SANDBOX); `root` is the host folder at /work (CREW_SANDBOX_ROOT); `from`: who chose it (the job's `sandboxFrom`), for error texts. */
	sandbox?: { name: string; root: string; from?: "default" | "settings" };
	/** What the step may still spend (`remainingUsd`, reserved while it runs when the engine `holdsBudget`, #200): Claude Code's --max-budget-usd (#172). */
	budgetUsd?: number;
	/** The judge's one call (#208): no AGENTS.md, CLAUDE.md or other context file of a folder (Pi's --no-context-files; the other engines leave theirs out). */
	noContext?: true;
	/** The user's house rules (#272, ADR 0030): from the settings only, never for the judge. Each engine puts them after the repo's AGENTS.md. */
	houseRules?: string;
	/** With `resume`: the step's whole prompt, for an engine that has no session to resume and starts it again (ClaudeEngine, #172). */
	startPrompt?: string;
	/** With `resume`: `prompt` is a new message in the step's finished session (the plan-shape answer, #231), not the end of a cut-off attempt. */
	followUp?: true;
	/** With `followUp`: what crew already counted for this session, so an engine that reports a session's whole spend (durable) counts only the rest. */
	countedUsd?: number;
	/** The job's gate log (CREW_GATE_LOG, northernaut-pi c189c06): an absolute path in the crew home, never in the worktree. Only the Pi engine sets it. */
	gateLog?: string;
	/** The owner's command rows as CREW_COMMAND_RULES v1 (northernaut-pi c189c06, src/owner-rows.ts), validated by the gate's own parser before they get here. Only the Pi engine sends them: another engine's gate cannot read them, so it refuses a step that has them. */
	commandRules?: string;
	/** With the `gateList` setting on (ADR 0008 phase 3): the value a Pi step sends in place of `commandRules`, with `list: 1` and the owner's exact allowed commands as allow rows. Another engine does not read it and says so (`LIST_PI_ONLY`). */
	listRules?: string;
	/** With `listRules`: 0 when the owner turned off every allow-list row (`BuiltRules.listLeft`), for the job-page line only. */
	listLeft?: number;
}

/** The job-page line of a step that had `listRules` on an engine other than Pi: crew's own decision there judges a compound command as a whole. */
export const LIST_PI_ONLY = "gateList applies to Pi steps: this step ran on another engine, whose gate judges a compound command as a whole";

export interface StepResult {
	text: string;
	cost: number;
	toolCalls?: number;
	blocked?: string[];
	tier2Blocked?: string[];
	tier2Files?: string[];
	/** Refused commands a person may grant (#101): at most MAX_ASKS, each full and at most MAX_ASK_CHARS. */
	asks?: CommandAsk[];
	ungrantable?: CommandAsk[];
	crewStateBlocked?: string[];
	/** Refusals that are no whole ask (#221, `Refusals`): deny and continue never runs past one. */
	otherRefusals?: number;
	/** The gate's rule id of each refusal, by the text `Step.refusalRules` keeps. */
	refusalRules?: Record<string, string>;
	/** The step's gate marker said schema 3 or later (`Step.gateLog`). */
	gateLog?: true;
	/** A line about the step's gate setup that changes no decision (`gateList` not in force, and why; or in force, and what a part may be): shown on the job page (`Step.gateNote`). */
	gateNote?: string;
}

/** The only thing the flow needs from an engine. Pi today; Pi Durable later. */
export interface Engine {
	runStep(request: StepRequest): Promise<StepResult>;
	/** False when the engine cannot run steps in the sandbox (DurableEngine): crew fails a sandbox job before it starts a container. */
	readonly sandbox?: boolean;
	/** False when the engine's gate never asks Jev: every command it cannot check is refused (#69 warning). Every engine of crew asks Jev since #205. */
	readonly jev?: boolean;
	/** True for a step that the engine holds to `budgetUsd` (Claude Code's --max-budget-usd): crew reserves it against the spending cap while it runs (#200). */
	holdsBudget?(model: string): boolean;
}
