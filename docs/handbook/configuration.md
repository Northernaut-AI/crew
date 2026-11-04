# Configuration

Crew reads settings from four places.

| Source | Who owns it | Scope |
| --- | --- | --- |
| [`.crew.json`](#crewjson) | The repo | Models, tools, limits, worktree setup |
| [Environment variables](#environment-variables) | The operator | Pi command, home folder, CI models |
| [`product-pack.yml`](#product-packyml) | The repo | CI test command, CI budget |
| [`risk-map.yml`](#risk-mapyml) | The repo | Tier 2 paths |

Agents also read the repo's `AGENTS.md`, `risk-map.yml` and `product-pack.yml` when they run.

## .crew.json

An optional file in the root of the project. All keys are optional. Crew merges them over the defaults. Copy `.crew.json.example` to start.

| Key | Default | Rules |
| --- | --- | --- |
| `models` | see [Roles](how-it-works.md#roles) | Merged for each role. Letters, digits and `. _ - / :` only. |
| `tools` | see below | Replaced for each role. Can only narrow the allowed list. |
| `maxReviewRounds` | 3 | From 1 to 5. |
| `costCapUsd` | 5 | Above 0, at most 50. Used for new jobs only. |
| `branchPrefix` | `crew/` | Must end with `/`. CI hand-off needs `crew/`. |
| `worktreeCopy` | `[]` | `crew board` only. Relative paths inside the repo. Files must be git-ignored and untracked. Symlinks are refused. |
| `worktreeSetup` | `[]` | `crew board` only. A command as a list of words, run with no shell. Letters, digits and `. _ - / :` only. |
| `sandbox` | not set | Local jobs run `bash` in a Docker container. `image`: letters, digits and `. _ - / :` only. `network`: `none` or `bridge`. See "Sandbox (local jobs)" in the README. |

Crew ignores keys that it does not know. `.crew.json.example` uses this for its `_modelOptions` list.

### Rules that crew checks

- The reviewer's vendor must differ from the worker's vendor.
- A role cannot get a tool outside its allowed list.
- A bad value stops the command with an error that starts with `.crew.json:`.

### When crew reads the file

- The cost cap: once, when the job starts. Crew saves it on the job.
- All other keys: each time a command moves the job, from the job's own checkout. A change on the job branch can therefore change the models and the rounds of later steps.

### Allowed tools

| Role | The most it can have |
| --- | --- |
| `planner` | `read`, `grep`, `find`, `ls`, Arc |
| `reproducer` | `read`, `grep`, `find`, `ls`, `bash`, `edit`, `write` |
| `worker` | `read`, `grep`, `find`, `ls`, `bash`, `edit`, `write`, Arc |
| `reviewer` | `read`, `grep`, `find`, `ls`, `bash`, Arc |
| `coach` | `read`, `grep`, `find`, `ls` |

Arc is these tools: `mcp__arc__search_components`, `mcp__arc__get_component`, `mcp__arc__list_components`, `mcp__arc__get_skill`, `mcp__arc__get_install_command`. They need `arc` in `~/.pi/agent/mcp.json`, and `pi mcp login arc`.

### Model names

A model name is `provider/model`. Add `:level` to set the reasoning level: `off`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`. With no level, Pi uses `medium`.

```json
{
  "models": {
    "planner": "anthropic/claude-opus-5-5:high",
    "worker": "anthropic/claude-sonnet-5-5:medium",
    "reviewer": "zai/glm-5.3:high"
  }
}
```

Run `pi --list-models` to see the current names.

### How crew finds the vendor

The vendor is the first word of the model id if that word is `claude`, `gpt`, `gemini`, `grok` or `mai`. Otherwise it is the provider.

| Model | Vendor |
| --- | --- |
| `anthropic/claude-sonnet-5-5` | `claude` |
| `radius/claude-opus-5-5` | `claude` |
| `openai/gpt-6-sol` | `gpt` |
| `zai/glm-5.3` | `zai` |
| `radius/glm-5.3` | `radius` |

## Environment variables

Crew does not load `.env` files. Set the variables in your shell. See `.env.example`.

### For you to set

| Variable | Default | Meaning |
| --- | --- | --- |
| `CREW_HOME` | `~/.crew` | The folder for jobs, worktrees, trials, improve runs and panel files. |
| `CREW_PI` | `pi` (`pi.cmd` on Windows) | The command for each step. **It has the permission gate only if Pi loads the northernaut-pi package.** The panel keeps your value for the `crew` profile, and uses `pi` for `crew-plain`. `CREW_ENGINE=durable` does not read it. |
| `CREW_PI_NO_EXTENSIONS` | not set | `1` adds `--no-extensions` to each step, so Pi loads no package and no gate. The panel sets it for `crew-plain`, and clears it for `crew`. A step on a repo with a `sandbox` is refused with it, because bash would run on the host. |
| `CREW_PI_REPO` | `~/dev/northernaut-pi` | The panel's System tab reads skills and branches from this checkout. `crew improve` does not read it: use `--pi`. |
| `PI_CODING_AGENT_DIR` | `~/.pi/agent` | Pi's folder. The panel reads `auth.json`, `mcp.json` and `sessions` from it, for names only. |
| `CREW_ENGINE` | `pi` | The engine for steps. `durable` is the experimental `DurableEngine`, for local jobs only. Crew refuses `durable` with `--ci`, and any other value. |
| `CREW_MODELS` | not set | CI only. JSON with all four CI roles. See [Operator settings](ci-mode.md#operator-settings). |
| `GH_TOKEN` | not set | CI only. `gh` reads it. Locally, `gh auth login` is enough. |
| `HOME`, `USERPROFILE` | from the system | Used to find `~/dev/northernaut-pi`. |
| `ProgramFiles` | from the system | Windows only. Used to find Git Bash for improve checks. |

### For Pi

Crew does not read these. Pi reads them, for headless logins. For interactive use, run `pi`, then `/login`.

| Variable | Used by |
| --- | --- |
| `ANTHROPIC_API_KEY` | planner, reproducer, worker, coach (defaults) |
| `OPENAI_API_KEY` | reviewer (default) |
| `TYPESAFE_API_KEY` | Jev, the classifier of the permission gate. The panel checks only that it is set. |

### Set by crew

Do not set these by hand.

| Variable | Meaning |
| --- | --- |
| `CREW_ROLE` | The role of the step. The permission gate blocks outbound commands when it is set. |
| `CREW_ALLOWED_COMMANDS` | CI only. JSON list of the product's commands, which the gate allows. Crew removes any value inherited from its own environment. |
| `CREW_SANDBOX`, `CREW_SANDBOX_ROOT` | Sandbox jobs only. The container, and the host folder that it mounts. |
| `GIT_CONFIG_COUNT` | Crew adds `core.fsmonitor=false` to it when it runs `gh`, and keeps any entries that are already set. |

## product-pack.yml

An optional file in the root of the repo. Crew reads it in CI only, once, before any step.

```yaml
commands:
  test: npm test
  lint: npm run lint
budgets:
  per_ticket_usd: 2
```

| Key | Meaning |
| --- | --- |
| `commands.test` | The test command that crew runs itself. |
| `commands.*` | The product's commands. The permission gate allows them in CI. A value with `<...>` or `{...}` is a template, and crew does not allow it. |
| `budgets.per_ticket_usd` | The CI cost cap. At most 50. See [Budget](budget.md). |

The parser reads a flat, two-level file only. A value like `<npm test>` counts as not set.

### How crew finds the test command

| Order | Source | Command |
| --- | --- | --- |
| 1 | `product-pack.yml` | `commands.test` |
| 2 | `package.json` `test` script, with `bun.lock` or `bun.lockb` | `bun run test` |
| 3 | same, with `pnpm-lock.yaml` | `pnpm test` |
| 4 | same, with `yarn.lock` | `yarn test` |
| 5 | same, with no lockfile above | `npm test` |
| 6 | nothing | The job goes to `needs_human`. |

Crew ignores the `no test specified` script from `npm init`.

## risk-map.yml

An optional file in the root of the repo. It lists paths by risk.

```yaml
tier0:
  - "**/*.md"
tier1:
  - "tests/**"
tier2:
  - "src/flow.ts"
  - ".github/**"
```

Crew itself reads only `tier2:`, in CI. These paths are always Tier 2: `risk-map.yml` and `.pi/**`.

With no file, CI uses these defaults: `risk-map.yml`, `.env*`, `**/.env*`, `.pi/**`, `.github/**`, `package.json`, `**/package.json`, `migrations/**`, `supabase/migrations/**`, `**/auth/**`, `**/payments/**`, `**/billing/**`.

Glob rules: `*` matches inside one folder, `**` matches across folders, `?` matches one character. Letter case does not matter.

## Other files in the repo

| File | Meaning |
| --- | --- |
| `.sphinxconfig`, `.sphinxignore` | Settings for the Sphinx check on pushes. |
| `.githooks/pre-push` | The repo's hook. It blocks a direct push to `main` or `master`. `ALLOW_MAIN_PUSH=1` lets one through. |
| `.node-version` | The Node version for CI. |

## Files on disk

All paths are under `CREW_HOME` (default `~/.crew`).

```
~/.crew/
  jobs/<job>.json          the logbook, one file for each job
  worktrees/crew-<job>/    board job worktrees
  board.lock               held during one board pass
  improve/<run>.json       improve run records
  trials/                  improve trial worktrees and skill copies, kept for inspection
  panel/
    token                  the panel's access token, mode 0600
    runs/<run>.json        a record for each panel action
    runs/<run>.log         the output of each panel action, mode 0600
```

Crew does not delete `trials/` or `panel/runs/` (issue #11). You can delete them by hand when nothing runs.
