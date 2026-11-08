# 0021. Claude Code as an engine for anthropic/* steps

Date: 2026-11-07
Status: Proposed
Deciders: Furkan, oecer

## Context
Crew runs every step on Pi (ADR 0001), with northernaut-pi's permission gate inside Pi. A person who has a Claude subscription wants crew's Anthropic steps to run on Claude Code, with that login (#172). Two independent reviews of the plan (Fable 5.1 and Opus 5.5) and a phase 0 of real runs of Claude Code 2.1.319 on Windows found these facts:

- `-p --output-format stream-json` needs `--verbose`.
- A `PreToolUse` hook in a `--settings` file, in exec form (`"command": <node>, "args": [<hook>]`), works. Its stdin has `session_id`, `transcript_path`, `cwd`, `permission_mode`, `hook_event_name`, `tool_name`, `tool_input`, `tool_use_id` and, in a subagent, `agent_id`. Its `permissionDecision` `allow` or `deny` is obeyed, and denials are in `result.permission_denials`.
- **A hook fails open by default.** A crash or a timeout lets the tool run. `"onFailure": "block"` blocks both, even under `bypassPermissions`.
- A hook's allow beats `--permission-mode dontAsk` and a missing prompt (`--permission-prompts none`).
- Hooks fire inside subagents (with `agent_id`), and a subagent's tool calls are in the parent's stream. The subagent tool is `Agent`.
- Hooks fire in a fresh folder that Claude Code never trusted.
- `--restricted` still loads a skill from `--plugin-dir`.
- `--session-id <uuid>` creates a session; the same id again fails ("already in use"); `--resume <uuid>` in the same folder keeps the context.
- A tool the gate has no rule for is allowed, and Claude Code adds tools in each release (`WebFetch`, `WebSearch`, `Agent`, `Config`).
- `--setting-sources user` would load your `~/.claude/settings.json` (allow rules, hooks, plugins, `disableAllHooks`) into unattended steps.
- **Cost:** about 380 000 tokens of cache creation per run, even under `--restricted` (19 built-in skills, 55 slash commands, 5 agents and 4 built-in plugins load). A "reply OK" run cost about $1.55 at list price.

## Decision
`CREW_ENGINE=claude` (local jobs only, opt-in) runs a `RouterEngine`: a step whose model is `anthropic/*` runs on `ClaudeEngine`, one `claude -p` process; every other model runs on `PiEngine`, with Pi's gate, unchanged. The job saves its engine (`job.engine`, #194), so its approve and resume stay on it.

Every tool call goes through crew's gate, and each layer fails closed:

1. **The tool list.** `--tools` is the role's exact list: `read` is Read, Glob and Grep; `grep` Grep; `find` and `ls` Glob; `bash`, `edit`, `write`; plus Skill. Never Agent, WebFetch, WebSearch, Config, PowerShell or an MCP tool; a crew tool with no mapping refuses the step. `--strict-mcp-config` with an empty `--mcp-config`: no MCP at all.
2. **dontAsk.** `--permission-mode dontAsk --permission-prompts none`: what the hook does not allow, nobody allows.
3. **The hook, from a snapshot, blocking on failure.** At each attempt crew copies the hook (`src/engines/claude-gate-hook.ts`), `claude-gate.ts`, `durable-gate.ts` and the northernaut-pi checkout's `gate-rules.ts` (ab2a368 or later, checked) into `<CREW_HOME>/claude-steps/<session>/gate/`. The settings file points at that copy: `{"type":"command","command":<node>,"args":[<hook>],"timeout":30,"onFailure":"block"}`, matcher `""`. A worker on crew's own repo therefore cannot change what checks it, and the gate keeps every step out of the crew home. The hook finds its rules only next to itself. It maps Claude Code's tools onto the durable engine's `gateDecision` (Bash as `bash`; Edit, Write, NotebookEdit as `edit`/`write` with their path; Read, Glob and Grep keep to the project and crew's skills plugin, with the crew-state check; Skill only for crew's skills), refuses every other tool name ("tool not allowed in a crew step"), refuses any command that starts `claude` or `pi` (it would run with crew's login and no gate, so not even a grant allows it), and reads its lists from the step's environment exactly as the Pi gate does. An allow is logged first, then answered; any deny or error answers deny with exit 2.
4. **The coverage check.** After the step, every `tool_use` id in the stream, a subagent's included, must have a line in the gate log, or the step fails: "the permission gate did not see N tool calls". The refusals come from the log, never from tool result text.

Also: `--restricted` (no user, project or local settings), a crew-only config folder `CLAUDE_CONFIG_DIR=<CREW_HOME>/claude` (the person logs in there once: `CLAUDE_CONFIG_DIR=<CREW_HOME>/claude claude`, then `/login`), no `--setting-sources`, no `--allowedTools`, `--fallback-model`, `--bare` or `--dangerously-skip-permissions`. The step's environment is `stepEnv` less every `CLAUDE_*` and `CLAUDECODE` of crew's own, and a step refuses to start while `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` or a Bedrock, Vertex or Foundry switch is set. `--max-budget-usd` is what the job's cost cap and crew's spending cap leave. A thinking level becomes `--effort`; `:off` and `:minimal` are refused. Sessions get a stable UUID from crew's session id: `--session-id` first, `--resume` once the stream's `init` event marked the session; a resume with no mark is refused.

**Less setup per step.** Each step sets `disableBundledSkills` (bundled skills and workflows gone, built-in slash commands hidden from the model), turns off the built-in plugins a step does not need (`enabledPlugins` `cc-plugin-<name>@builtin: false` for easel, plugin-authoring, mods-guide, tips, mermaid, responsive-mode, diff, you-should-know, claude-platform, claude-test and telemetry; agents-md, sec-default and privacy stay), passes `--exclude-dynamic-system-prompt-sections` (a stable system prompt that later steps can read from the prompt cache), and sets `CLAUDE_CODE_DISABLE_BUNDLED_SKILLS`, `CLAUDE_CODE_DISABLE_CLAUDE_API_SKILL`, `CLAUDE_CODE_DISABLE_CLAUDE_CODE_SKILL`, `CLAUDE_CODE_DISABLE_WORKFLOWS`, `CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS`, `CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY`, `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS`, `CLAUDE_CODE_DISABLE_CRON`, `CLAUDE_CODE_DISABLE_ADVISOR_TOOL`, `CLAUDE_CODE_DISABLE_ARTIFACT`, `CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` and `DISABLE_AUTOUPDATER`. `CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR` makes each Bash command start in the project folder, where the gate resolves paths; a call from another folder is refused. `--disable-slash-commands` is not used: in 2.1.319 it also removes every skill, the plugin's included. These names come from the 2.1.319 binary and its settings schema; their effect on the token count is not measured yet (no login here).

**Refused.** `--ci` (CI jobs stay on Pi with no login of yours), crew-plain (this engine always runs crew's gate), a job with a `sandbox` (the hook cannot move Bash into the container), and `crew improve` (its trials test edited skills on Pi).

## Options considered
- Do nothing: Anthropic steps keep running on Pi with an API key or Pi's own login.
- Claude Code with the user's settings (`--setting-sources user`): your allow rules, hooks and plugins would run in unattended steps. Refused by both reviews.
- The Claude Agent SDK in-process with `canUseTool`: a new dependency, and the same fail-open questions inside crew's process. Not now.
- Claude Code with crew's own folder, a snapshot hook that blocks on failure, an exact tool list and a coverage check (chosen): every layer fails closed, and phase 0 showed each one works.

## Consequences
- **No Jev.** The gate is the durable engine's: a command it cannot check is refused, and can park the job (#101). Steps park more than on Pi with Jev. Repo scripts (#176) and product commands still pass as exact grants where a job has them.
- **No sandbox** for these jobs, and none for their Pi steps either (the router refuses the whole job).
- **Cost.** Claude Code's own setup is large; the reductions above are applied, and a real step must be measured before this engine runs real jobs. A step that is killed (a reject, a timeout, a crash) reports no `result`, so its spend is unknown: crew counts $0 for it. The job's cap therefore undercounts by what killed steps spent; `--max-budget-usd` still caps each step.
- **Login.** On Linux and Windows the panel sees the login by its file (`.credentials.json`, never read); on macOS the Keychain holds it, so crew cannot check, and the step fails with the instruction if Claude Code says "Not logged in". `ANTHROPIC_API_KEY` counts as a login.
- **Not verified without a login:** the token count after the reductions; whether `enabledPlugins` with `@builtin` keys and `disableBundledSkills` are accepted (Claude Code ignores a settings file that fails validation in `-p`: then the hook is gone too, `dontAsk` refuses Bash and file changes, and the coverage check fails the step at its first tool call); whether `total_cost_usd` after `--resume` counts only that run; whether a `--resume` stream repeats earlier tool calls; whether Read of the plugin folder passes `--restricted`; and `--append-system-prompt-file`, which 2.1.319 has but hides from `--help` (the flag contract test lists it as hidden).
- Claude Code's config files are Tier 2 for every engine (#193): `.claude/**`, `**/.claude/**`, `.mcp.json`, `**/.mcp.json`, `CLAUDE.md`, `**/CLAUDE.md`, `CLAUDE.local.md`, `**/CLAUDE.local.md`. They count toward the gate's 100 globs, so the settings take at most 89.
- Later phases: an engine setting in the panel, and your own skills and plugins by an allowlist (#195); the browser in the sandbox (#196); one custom endpoint on demand (#197).
