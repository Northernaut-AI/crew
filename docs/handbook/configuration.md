# Configuration

Crew reads settings from five places.

| Source | Who owns it | Scope |
| --- | --- | --- |
| [`settings.json`](#settingsjson) | You, on this machine | Approvals, issue filing, models, extra Tier 2 paths, for all folders or one folder; the spending cap for all jobs |
| [`.crew.json`](#crewjson) | The repo | Models, tools, limits, worktree setup |
| [Environment variables](#environment-variables) | The operator | Pi command, home folder, CI models |
| [`product-pack.yml`](#product-packyml) | The repo | CI test command, CI budget |
| [`risk-map.yml`](#risk-mapyml) | The repo | Tier 2 paths |

Agents also read the repo's `AGENTS.md`, `risk-map.yml` and `product-pack.yml` when they run.

## settings.json

`<CREW_HOME>/settings.json`, mode 0600. You change it in the panel's [Settings tab](panel.md#settings-tab), or by hand. Crew has no other copy of it. Crew stops with an error that names the file if the file is broken or has a key that it does not know.

```json
{
  "autoApprove": false,
  "fileIssues": true,
  "models": { "worker": "anthropic/claude-sonnet-5-5:high" },
  "repos": { "/work/app": { "models": { "reviewer": "zai/glm-5.3:high" } } }
}
```

| Key | Default | Meaning |
| --- | --- | --- |
| `skipPlanApproval` | `true` with a proven gate | New local jobs pass the plan with no person, unless it is on [the stop list](#the-stop-list) (#188). On only when crew has proof of the gate for the run (`gateProven`; proven again in the job's own tree once its branch or worktree exists, and dropped there when that tree gives no proof): not crew-plain, plain `pi`, the gate's own package source in Pi's settings (Northernaut-AI/northernaut-pi on GitHub, in any spelling Pi takes, host and owner in any case; a source that only ends in `northernaut-pi` is another package), and every filter that applies keeps the gate's file `extensions/permission-gate.ts`, with Pi's own rules and globs: every entry of that source (not only the first) and its `extensions` filter (`pi config` writes `-extensions/permission-gate.ts` there), every local path entry that is the gate's install folder or a folder whose `package.json` names `northernaut-pi` (a local path crew cannot resolve is no proof), the top-level `extensions` of Pi's settings and of the `.pi/settings.json` in the folder where the steps run, for the files they load (as in Pi, never a package's files: a person's own globs keep the proof; another path to the gate's file that they load and turn off outranks the package and is no proof). A real entry in that `.pi/settings.json` is proof only as an `autoload: false` change of a personal one that does not turn the gate off: any other loads the gate from inside the job's tree. A glob crew cannot read (braces, classes, extglobs), or a spelling of the source crew cannot read, is no proof. Unknown is off. The panel saves a skip only when you change its switch. `false`: a person reads every plan. See [Run without approval](#run-without-approval). |
| `skipPushApproval` | `true` with a proven gate | New local jobs push and open a PR on an approving review with no person, unless the change is on [the stop list](#the-stop-list). Same proof as above. `false`: a person approves every push. See [Run without approval](#run-without-approval). |
| `skipPlan` | `false` | New local jobs run no planner step (ADR 0045): the worker gets the task text, and there is no plan to approve. Not the same as `skipPlanApproval`, which still plans. Never turned on by `headless`, `autoApprove` or the proof of the gate. A Board job follows it only for an issue you wrote; a CI job, Auto-pick and a fix job never skip. |
| `skipReview` | `false` | New local jobs run no reviewer step (ADR 0045): the job goes on to the push with no verdict (crew's tests run first only with `runTests` on). Refused with no permission gate, as the approval skips are. `skipPushApproval` stays its own switch: with it off a person still approves the push; with it on nobody reads the code before the PR opens. A job with no verdict never merges itself, and the list mode refuses it. Same sources as `skipPlan`. |
| `pickSkips` | `false` | With the model picker, the picker also decides, for each new local job, whether it skips the planner step and whether it skips the reviewer step (ADR 0046). It reads only the task, it only adds a skip, and it never skips the reviewer when the push approval is skipped or in headless mode. It runs even with no `modelChoices`. Global only, never `.crew.json` or one folder. A job's `--pick-skips` or `--no-pick-skips` beats it. |
| `skipTier2` | `false` | **Skip Tier 2 rules** (ADR 0034): your own new jobs (a New job, or an issue whose GitHub author is your gh login) may change the built-in list's files and your `tier2Paths` with no person asked. Read once at the job's start. Never secret files (`.env*`, `.npmrc`), the gate's Always files (`risk-map.yml`, `.pi/**`, `product-pack.yml`), Claude Code's config or a repo's own `risk-map.yml` entries: those still stop for you. Never a CI, fix, list run or board job for an issue someone else wrote. Lowers a guard on purpose. The panel can change it, for all folders. See [When a plan touches Tier 2](#when-a-plan-touches-tier-2). |
| `skipTier2Except` | none | The exceptions to `skipTier2`, for all folders (ADR 0034): globs, written as `tier2Paths`, that still ask you in a job that skips Tier 2 rules. Crew keeps them in its checks and sends them to the gate in `CREW_TIER2_GLOBS` for such a job; your approve at their stop frees them for that job. They count with the global `tier2Paths` against the 83 globs the settings may have. An empty list removes the key. The panel sets it (**Exceptions: still ask me for these**). |
| `modelChoices` | none | The lists the model picker picks from, for `planner`, `worker` and `reviewer` (ADR 0037). See [Let the AI pick models](#let-the-ai-pick-models). Never read from `.crew.json`. The panel sets them, for all folders (Settings, **Models**, **Let the AI pick models**); a folder's own lists go under `repos` (#353). |
| `modelPicker` | on | `false`: the model picker is off. Each role runs on its own model, and `modelChoices` stays saved, the folders' lists too. The panel's **Pick models for each job** switch sets it, for all folders. |
| `pickMode` | `best` | How the model picker weighs cost for a new job: `cost`, `moderate` or `best` (#381, ADR 0037). See [Let the AI pick models](#let-the-ai-pick-models). A job's `--pick-mode` beats it. Never read from `.crew.json`, and never for one folder. The panel sets it, for all folders (**Pick for**). |
| `allowSameModelReview` | `false` | `true`: a review may run on the model that wrote the code, as you set it or as the picker chose it. Crew no longer moves it to another model (#181 off, ADR 0037); the step's model reason and the PR body say so. Lowers a guard on purpose: the review is the only check before crew pushes with no person (`skipPushApproval`) and merges (`autoMerge`), and a review on the writer's model tends to agree with it. Never read from `.crew.json`. It applies to `--ci` jobs too (#357). The panel can change it, for all folders (**Let a review use the writer's model**). |
| `autoMerge` | `true` | Crew merges a PR it opened with no person once its checks are green, and opens a revert PR when its merge turns the base red (#116, #189, ADR 0024). It needs the same proof of the gate. `false` turns it off. See [Auto merge](#auto-merge). Never read from `.crew.json`. The panel can change it (**Merge my PRs**). |
| `repos.<folder>.autoMerge` | the global value | `autoMerge` for one folder. It beats the global value. The panel sets it when **Applies to** names the folder. |
| `autoApprove` | none | Both skips at once. An old settings file has it (`false` turns both off). The panel replaces it with the two skips when you save. |
| `fileIssues` | `true` | New local and board jobs file what their steps reported when they stop, once a worker step ran. Not when you reject the job; a board or fix job files only after its push. CI jobs ignore it: they need `--file-issues`. |
| `fileEnhancements` | `false` | New jobs file the ideas (`enhancement`) their steps report right after each step that ends cleanly, labelled `enhancement`, not when the job stops (#118). Bugs keep `fileIssues`' timing. At most 10 in one pass and 20 new issues in one job. Crew skips an idea that an issue already has (same title, or an open issue at the same `file:line`). Off with `--no-issues` or `fileIssues: false`. Refused with no permission gate. Never a CI job without `--file-issues`; board and fix jobs file as before. A rejected job keeps what was filed. `crew run --file-enhancements` / `--no-file-enhancements` beat it. Never read from `.crew.json`. The panel can change it. See [When crew files](issues.md#when-crew-files). |
| `triageNewJobs` | `false` | New job checks the repo's issues and PRs for the same work before it starts (#114). A match stops the job and names it; with none, crew opens an issue for the task, assigns it to you and runs the job for it. Not sure, or a failed gh call: the job asks you. `crew run --triage` / `--no-triage` beat it. Needs a GitHub `origin`, a gh login and the permission gate. Never read from `.crew.json`. The panel can change it: it only adds a stop. See [New job and its issue](issues.md#new-job-and-its-issue). |
| `repoScriptCommands` | `true` | New jobs let the permission gate run some of the repo's own `package.json` scripts without Jev (#176, ADR 0020): `npm run <name>` (and `npm test`) for the names `build`, `lint`, `format`, `fmt`, `check`, `typecheck`, `types` and `test`, alone or before a `:` (`lint:fix`, `test:unit`), read from the job's start commit, once. Every command of the body, split on `&&`, must start with one of eslint, prettier, tsc, vitest, jest, mocha, ava, `node --test`, biome, stylelint, `vite build`, `next lint`, `next build`, svelte-check, vue-tsc, ruff, black, pytest, mypy, `go test`, `go vet`, `go build`, `cargo test`, `cargo build`, `cargo clippy`, `cargo fmt`, or be `npm run <name>` / `npm test` of another such script that runs no script itself; a body with `$`, a backtick, `|`, `;`, `<`, `>`, a lone `&`, a newline, `npx` or `-e`/`-c` after an interpreter is refused, as is one the gate flags as outbound or dangerous, and a name whose npm `pre`/`post` script fails. The gate gets them in `CREW_GRANTED_COMMANDS`, so only exactly as collected. In the Pi engine the step's npm script shell is pinned to npm's own default (`npm_config_script_shell`: `sh`; on Windows `ComSpec`, else `cmd.exe`), which overrides a `script-shell` in the project's and in your user `.npmrc` for those steps; the durable engine pins it too for its commands since #206. A `.npmrc` `node-options` can still run worker code, as under #69. Only where a job has an allowed list at all (CI, a `network: none` sandbox its step really runs in, for a board job only one its `.crew.json` chose, #186; `runTests`, #69), never a fix job. Needs the gate's rules from your northernaut-pi checkout (`CREW_PI_REPO`); without them, none. The filter cuts parks for builds and linters. It is not a boundary against the author of the start commit, or against a worker that edits the files these tools read (tests, configs, plugins): that is the same trust as `npm test` under #69. `crew status` and the job page list them. Never read from `.crew.json`. The panel can change it (**Allow the repo's own scripts**). |
| `tier2` | `ask` | What a job does when its plan touches Tier 2: see [When a plan touches Tier 2](#when-a-plan-touches-tier-2). `ask`: stop at plan approval and say so, even with `skipPlanApproval`; your approve lets crew change those files in that job (ADR 0034). `proposal`: end the job as `proposal`, with the plan and no code. On a board job, `crew approve` (**Accept proposal**) posts it on the issue under your gh login and ends the job, and Auto-pick does not pick the issue again, accepted or rejected (#137). `skip`: as `ask`, and board passes (Auto-pick) do not pick `risk:tier2` issues. A worker round that the gate stops from changing a Tier 2 file stops at once, whatever the mode, and your approve there frees those files too. The panel can change it: each value only makes jobs stop earlier. |
| `runTests` | `false` | New local jobs run the repo's test command, outside the permission gate, before the planner step and on each new commit. Without a sandbox it runs on this machine: the worker can change what that command runs (`package.json` scripts, test files), so this runs agent-written code with your login. A job with a `sandbox` runs it in its container instead (`docker exec`, `CI=1`). Board and fix jobs never do. Set it by hand in the file: the panel cannot change it. `crew run --no-run-tests` turns it off for one job. |
| `sandbox` | not set | The Docker sandbox for local jobs (#186, ADR 0002). Not set: a local job whose `.crew.json` has no `sandbox` runs its `bash` in the default sandbox (`node:24-bookworm-slim`, no network) when `docker info` answers within 5 seconds (asked once per crew process); with Docker missing or stopped, an engine that cannot use the sandbox (Claude Code, durable), the `crew-plain` profile, no proof that Pi loads northernaut-pi's `sandbox-bash` (Pi's settings, or the checkout's `.pi/settings.json`, drop it), a job in a subfolder of a repo, a container that cannot start, or one that cannot write the job's folder (a write probe at the decision), the job runs on the host and its first stop says why. Decided once, at the job's first step. The default sandbox gives the allowed list (#69) to `crew run` jobs only: board and fix jobs run in it without the list (a fix job gets it only with `"on"`: its `.crew.json` comes from the PR's author, so a `sandbox` there only switches the container on, always with the default image and no network). A grant you give in a sandboxed job replays with no Jev only in later jobs in a sandbox with no network. A step with a sandbox runs Pi with `--no-approve` (no `.pi` files from the checkout), and an explicit sandbox with no proof is refused before Docker starts. `"off"`: no default sandbox and no note; a repo's `.crew.json` `sandbox` still turns it on there. `"on"`: as a `.crew.json` `sandbox` with the default image and network, so Docker missing fails the job. CI jobs ignore it; `crew improve` uses only an explicit sandbox, and `crew bench` replays each job with its own decision. Set it by hand in the file: the panel cannot change it, since `"off"` lowers a guard. The panel's System tab shows it (**Sandbox**). See "Sandbox (local jobs)" in the README. |
| `models` | none | The model of each role, for all folders. `models.chat` is the model of the [thread chat](panel.md#chat-with-crew); it defaults to the reviewer's model and follows the reviewer when only the reviewer is set. A role can be `{ "model", "fallback" }`: see [Fallback models](#fallback-models). |
| `repos.<folder>.models` | none | The model of each role, for one folder. The key is the absolute path of the main checkout. A trailing slash does not matter, and on Windows neither do `/` for `\` or the letter case; crew saves the key resolved, and refuses two keys for one folder (#82). |
| `tier2Paths` | none | More Tier 2 globs, for all folders. See [Tier 2 paths in the settings](#tier-2-paths-in-the-settings). |
| `repos.<folder>.tier2Paths` | none | More Tier 2 globs, for one folder. A save of a folder's models keeps its `tier2Paths`, and the other way round. |
| `tier2Exclude` | none | Built-in Tier 2 entries to leave out, for all folders (#143). See [Removing a built-in path](#removing-a-built-in-path). |
| `repos.<folder>.tier2Exclude` | none | The same, for one folder. Both lists apply there. |
| `spendCapUsd` | none | One limit on what all jobs together spend in `spendWindow`, above 0 and at most 5000. Reached: no new job or step starts, and a running job stops as `over_budget` at its next check. A running Claude Code step's budget is reserved in `<CREW_HOME>/spend-reservations.json` (#200): that lowers what another Claude Code step gets (it waits up to 10 minutes when nothing is left), and never stops a job. A job's own cap cannot lift it. Global only, never per folder or in `.crew.json`. The panel can change it. See [The spending cap for all jobs](budget.md#the-spending-cap-for-all-jobs). |
| `jobCostCapUsd` | none (5) | The cost cap of a new job when nothing else sets it, above 0 and at most 50 (`MAX_COST_CAP_USD`), or `"unlimited"` (only with `spendCapUsd`, #396). Order: `crew run --cost-cap`, then the folder's `.crew.json` `costCapUsd`, then this, then 5. A CI job with no pack budget takes it too. It is not the cap for all jobs together (`spendCapUsd`): with none set, each job still has its own cap. Only in `settings.json`, for all folders; new jobs only. |
| `chatBudget` | `0.05` | What one answer of the [thread chat](panel.md#chat-with-crew) may spend, in USD, above 0 and at most 5 (#265, ADR 0031). Crew refuses a question when less than this is left under the spending cap (what other steps reserved counts), and gives the step exactly this. Only the Claude Code engine holds a step to it; on Pi the real cost is counted after the step. Every answer counts toward the spending cap. Global only: never per folder, in `.crew.json` or from the panel. |
| `spendWindow` | `month` | The window of `spendCapUsd`: `day` (a UTC calendar day), `month` (a UTC calendar month) or `total` (all time). Only with `spendCapUsd`. |
| `autoAnswer` | `true` | Crew answers before it asks you (#208, #179, ADR 0023): your earlier answers in the folder (`decisions.jsonl`, below), the judge for a command the gate could not check, one automatic first answer per cause, and for a worker round that finished its task, a deny of the checks the gate refused as unchecked and the review next (#221). `false`: crew parks and stops for you as before. Never read from `.crew.json`. The panel can change the global value (**Answer before asking me**). See [Before crew asks you](how-it-works.md#before-crew-asks-you). |
| `repos.<folder>.autoAnswer` | the global value | `autoAnswer` for one folder. It beats the global value. The panel sets it when **Applies to** names the folder. |
| `allowedCommands` | none | Commands that run with no ask (#278): an exact command, or a prefix with one `*` at the end. Both the global list and a folder's own list apply. See [Owner rules](#owner-rules). |
| `approvals` | `ask` | `ask`, or `list` (#273): a person is asked only for `askOnly`. The folder's own value beats the global one. Never from `.crew.json`. See [Owner rules](#owner-rules). |
| `askOnly` | none | In `list` mode: the names `tier2`, `crew-always`, `deleted`, `secrets`, and command patterns. A folder's own list replaces the global one. An old file's `plan` or `push` reads as that skip off, and `merge` as `autoMerge` off in its scope (ADR 0033). |
| `repos.<folder>.allowedCommands`, `repos.<folder>.approvals`, `repos.<folder>.askOnly` | the global value | The three keys for one folder, as above. |
| `gateList`, `repos.<folder>.gateList` | `false` | The permission gate judges a compound command (`a && b; c`, `a \| b`) part by part (#299, #278; northernaut-pi ADR 0008 phase 3). A folder's own value beats the global one. Pi steps only. Never from `.crew.json`. See [Compound commands](#compound-commands). |
| `summaryMinutes` | `60` | Calls that can wait (a push approval of an approving review with no Tier 2 or protected-file note, a finished job, filed issues, a judge's grant, an automatic answer that worked) go into one summary every this many minutes, a whole number from 1 to 1440 (#182). Crew has no channel beyond the panel and `crew status`: the summary is an entry on the panel's Jobs page and a section of `crew status`, and the panel's waiting count leaves out a push approval until its summary is due. Every other stop shows at once. `0`: no summary, each call at once, as before. The panel can change it. |
| `engine` | `pi` | The agent engine for new local and board jobs (#195): `pi` (northernaut-pi) or `claude` ([Claude Code engine](#claude-code-engine) for `anthropic/*` steps, Pi for the rest). Saved on the job (`engine`), so every later step keeps it: `crew approve`, `crew resume`, and a `crew board` or list run that goes on after you change this setting (a new job there starts on the new engine). `crew run --engine` and `CREW_ENGINE` beat it; the New job sheet's **Default** sends no engine. CI jobs and `crew improve` ignore it. Never read from `.crew.json`. The panel can change it (**Agent engine**); saving `pi` removes the key from the file. |
| `houseRules` | none | Your own rules, as text, for all folders (#272, ADR 0030): crew adds them to every step after the repo's `AGENTS.md`. At most 8,000 characters; a longer text is refused. Never read from `.crew.json`: a worker can write that file, so crew drops the key there. The panel sets it (**House rules**). See [House rules](#house-rules). |
| `repos.<folder>.houseRules` | the global value | The rules for one folder. They replace the global text there; an empty text means no user rules in that folder. The panel sets it when **Applies to** names the folder. |
| `claude.skills`, `claude.pluginDirs`, `claude.skillDirs` | none | Your own skills for Claude Code steps (#195, ADR 0021). `skills` is the allowlist, namespaced only: `<plugin>:<skill>` is `skills/<skill>` of the plugin folder in `pluginDirs` with that name (its `.claude-plugin/plugin.json` `name`, else its folder's; letters, digits, `-` and `_`; not `crew-roles` or `user`), and `user:<skill>` is `<skill>` in exactly one of the `skillDirs` folders and `~/.claude/skills`. A bare name such as `"review"` is refused, since a repo's own `.claude/skills/review` could take its place. `pluginDirs` and `skillDirs` are absolute local paths, none that is or holds `~/.claude` (your login is there: name `~/.claude/skills` or a plugin folder inside it instead). Crew never passes these folders to Claude Code and never reads your `enabledPlugins`: at each step it copies only the allowlisted skill folders into its own `crew-roles` plugin, as `crew-roles:<plugin>__<skill>`, checks the copy and deletes it when the step ends (see **What a step gets**). Example: `"claude": { "pluginDirs": ["/opt/claude-plugins/review-kit"], "skills": ["review-kit:review", "user:commit-style"] }`. Set it in Settings, Skills and plugins (ADR 0038: the panel adds, removes, imports and updates by name, and checks the whole list before it saves), or by hand. The panel's general settings save still refuses `claude`. |

### When a plan touches Tier 2

Tier 2 paths are the risky files of a repo: the `tier2:` list of its [risk-map.yml](#risk-mapyml), crew's built-in list when it has none, and the [paths in the settings](#tier-2-paths-in-the-settings). Crew stops for a person before a plan or a push that touches one. The gate refuses a crew step's change to a Tier 2 path until a person says yes. Since ADR 0034 your yes at that stop lets the job go on: crew takes the files the stop named out of its own checks for that job, and out of the gate's list (`CREW_TIER2_EXCLUDE` for a built-in entry, in a folder with no `risk-map.yml`; your own paths are left out of `CREW_TIER2_GLOBS`). Crew cannot free an Always file (`risk-map.yml`, `.pi/**`, `product-pack.yml`), Claude Code's config, or a path in the repo's own `risk-map.yml`: the gate keeps those, so the stop says to make that change yourself. **Skip Tier 2 rules** (`skipTier2`) frees the same files for your own jobs from the start, secret files apart. A step marked Tier 2 in the plan with no Tier 2 file behind it is the planner's guess: it stops no job that skips the plan. The planner gets the job's real Tier 2 list in its prompt. The gate reads the repo's `risk-map.yml` (or its built-in list), and crew gives it the paths in the settings too (`CREW_TIER2_GLOBS`, #145; northernaut-pi ab2a368 or later). The `tier2` setting decides what a job does when its **plan** names one. The panel's Settings tab shows the same three choices.

| Panel label | Value | What the job does | What happens on the Board |
| --- | --- | --- | --- |
| Ask me (default) | `ask` | Stops at plan approval, with a note that names the Tier 2 paths, even with `skipPlanApproval`. Approve to let crew change them in this job; reject otherwise. | Auto-pick still picks `risk:tier2` issues. Each one runs alone. |
| Proposal only | `proposal` | Ends as `proposal`. The plan is the proposal: no code is written and nothing is pushed. A person makes the change. | **Accept proposal** (`crew approve <job> --post`) posts the plan on the issue and ends the job. Accepted or rejected, Auto-pick does not pick that issue again on its own (#137); **Start job** does. A proposal holds its issue but no slot. |
| Skip on Auto-pick | `skip` | As `ask`. | Auto-pick does not pick `risk:tier2` issues. **Start job** on one asks as usual. |

Whatever the value, a worker round that the gate stops from changing a Tier 2 file stops the job at once, with the paths in the note and what your approve does. The panel may change this setting because each value only makes a job stop earlier. CI mode (`crew run --ci`) always ends a Tier 2 plan or change as a proposal, and does not read it. See `docs/adr/0010-tier2-without-a-person.md`.

### Tier 2 paths in the settings

You set these in the panel under **Tier 2 files** (Settings, Approvals and merge), one on each line (a line that ends in `/` is the folder and everything in it), or by hand. Each glob is a string of at most 200 characters. At most 83 globs in a list, and in a folder's list and the global one together: the permission gate takes 100, and 17 go to the built-in list and the always-Tier-2 files, which a job with no `risk-map.yml` sends it too (crew leaves out a root entry such as `.env*` when its `**/` entry is also sent, because the gate reads `**/` as zero or more folders). A glob must not start with `/` or `!`, must not have a `..` segment and must not have a control character, because such a glob never matches a repo path. Crew refuses it instead of saving a path that looks like it works. A save from the panel checks each line with the same rule. An empty list removes the key.

Crew's own checks read one merged list for a folder. They are the plan check, the push check, the list run's plan, push and merge checks, and CI. Each glob is in the list once, under the first source that has it:

| Order | Source | Who sets it |
| --- | --- | --- |
| 1 | `risk-map.yml`, `.pi/**` and `**/product-pack.yml` (the gate's), then `.claude/**`, `**/.claude/**`, `.mcp.json`, `**/.mcp.json`, `CLAUDE.md`, `**/CLAUDE.md`, `CLAUDE.local.md` and `**/CLAUDE.local.md` (crew's, #193) | Always Tier 2 |
| 2 | `tier2:` in the repo's `risk-map.yml` | The repo |
| 3 | `repos.<folder>.tier2Paths` | You, for one folder |
| 4 | `tier2Paths` | You, for all folders |

The [built-in list](#risk-mapyml) applies whenever the repo has no `risk-map.yml`, after the always paths. The lists in the settings only add to it (#153). A repo file with an empty `tier2:` gets no built-in list.

A folder's list and the global list together hold at most 100 globs, counted once each. Crew refuses a settings file with more, because the gate uses only the first 100.

> **The permission gate reads these paths too (#145, #159).** For every step, crew passes every Tier 2 glob its own checks use to the gate as `CREW_TIER2_GLOBS`: the always paths, the job's `risk-map.yml` (or the built-in list), the folder's paths and the global paths. The gate adds them to its own list (the `risk-map.yml` in the job's folder, or its built-in list) and never removes one; only the built-in entries you [remove](#removing-a-built-in-path) are left out. Crew reads `risk-map.yml` once, from the main checkout, when the job starts, and keeps it on the job: an uncommitted edit there applies to that job, in crew's checks and in the gate, also in a worktree whose own file is the committed one. A later edit applies to the next job. The gate takes at most 100 globs of at most 200 characters, so crew refuses to start a job whose list is longer, and a step whose list grew past it (the settings changed) fails with the reason. For a job in a worktree, crew reads the `risk-map.yml` of the branch it will check out (a fix job's PR branch) before it makes the worktree: when that file takes the list past the limits, the job is cancelled with a note that names that branch's map and the count or the long glob, and no worktree or branch is left (#163). So a glob that you add stops a worker step from changing the file, and crew stops at plan approval, before a push and before a list run merges. This needs northernaut-pi ab2a368 or later: an older gate ignores `CREW_TIER2_GLOBS`, and then only crew's own checks use your paths. A broken `settings.json` stops the job with an error that names the file: crew does not fall back to the built-in list.

See `docs/adr/0013-tier2-paths-in-settings.md`.

### Removing a built-in path

`tier2Exclude` (all folders) and `repos.<folder>.tier2Exclude` (one folder; the two lists add up) take entries out of crew's built-in list (#143). In the panel: uncheck the box of a built-in path in **All Tier 2 paths**, under **Tier 2 files**.

- **It lowers a guard on purpose.** A job can then change those files with no person approving: the plan check, the push check and the permission gate let them through. `.github/**` (a changed workflow runs with the repo's secrets once the branch is pushed) `.env*` (secrets) and `.npmrc` (a changed registry with `_authToken=${VAR}` sends that variable to another server) carry the most risk.
- **Exact entries only.** Each entry must be an entry of the built-in list as written: `.env*`, `**/.env*`, `.github/**`, `package.json`, `**/package.json`, `.npmrc`, `**/.npmrc`, `migrations/**`, `supabase/migrations/**`, `**/auth/**`, `**/payments/**`, `**/billing/**`. It is not a pattern. `**/package.json` also matches the root `package.json`, and alone it frees every nested `package.json`. So crew takes `package.json` and `**/package.json` only together, and `.env*` and `**/.env*`, and `.npmrc` and `**/.npmrc` too: half a pair is refused, also when the global list has one and a folder the other. The panel removes and puts back each pair together. A save that only puts protection back (**Put back**, for all folders) is never refused for a half pair in another scope: it takes the orphan half out of each folder's list in the same save, and the panel says which (#167). A save that removes protection keeps the full check.
- **Never removable:** `risk-map.yml`, `.pi/**` and `**/product-pack.yml` (the gate's own rules), and anything in `.git`. Crew refuses any other entry with an error, so a list cannot look like it worked.
- **Only with no `risk-map.yml`.** A job gets the excludes only when it saw no `risk-map.yml` at its start: not in the main checkout, and for a worktree job not in the branch it checks out either. A map is the repo owners' decision, and the gate picks its list by whether the file exists at each call, so a step that deleted a map would otherwise switch the gate onto the excludes. A CI job keeps the excludes it read at its start.
- **A path you add wins.** A glob in `tier2Paths` puts an entry back, in crew's checks and in the gate.
- **Separate push stops stay.** With Skip push approval, or in a list run, crew still stops before a push that changes `package.json`, a lockfile or CI config.
- **The gate.** Crew passes the list as `CREW_TIER2_EXCLUDE` and leaves the entries out of `CREW_TIER2_GLOBS` (else they would protect the files again). The gate reads it from northernaut-pi c07c3f6 (#23, its ADR 0004). An older gate ignores it and still refuses those files, so a job that changes them fails at the gate: update the gate. Never in `.crew.json`, which a worker can write. Improve trials get no excludes.

See `docs/adr/0013-tier2-paths-in-settings.md` (update of 2026-11-07).

### Which model a step uses

The later row wins, for each role:

| Order | Source | Who sets it |
| --- | --- | --- |
| 1 | Defaults | Crew |
| 2 | `settings.json` `models` | You, for all folders |
| 3 | `.crew.json` `models` | The repo |
| 4 | `settings.json` `repos.<folder>.models` | You, for one folder |
| 5 | The model picker's pick, with `modelChoices` set | The picker, at the job's start and again later ([Let the AI pick models](#let-the-ai-pick-models)) |
| 6 | `crew run --model <role>=<model>` | You, for one job |

`CREW_MODELS` replaces rows 1 to 4, and a CI job has no row 5. Crew reads rows 1 to 4 each time a command moves a job, so a change reaches the next step of a running job. The job keeps rows 5 and 6.

### Let the AI pick models

With `modelChoices` in `settings.json`, an AI picks the model and the reasoning level of the planner, the worker and the reviewer for each job, from lists you set (ADR 0037). By default it picks the entry that will do the work best. Cost is never a reason to pick a weaker entry; it only breaks a tie between two entries that will do the work equally well. The pick mode (`pickMode`, #381) changes that rule:

```json
{
  "modelChoices": {
    "planner": ["anthropic/claude-opus-5-5", "anthropic/claude-sonnet-5-5:high"],
    "worker": ["anthropic/claude-haiku-5-5:medium", "anthropic/claude-sonnet-5-5", "anthropic/claude-opus-5-5:high"],
    "reviewer": ["openai/gpt-6-sol", "zai/glm-5.3:high"]
  }
}
```

| Rule | What it means |
| --- | --- |
| The first pick | Before the job's first planner, worker or reviewer step, one `picker` step reads the task (its first 4000 characters) and the lists, and picks every role that has a list. It has no tools. Its cost counts in the job's cost and cap. |
| The pick mode | `pickMode` in `settings.json`: `cost` (**Cost effective**: the cheapest entry that can do the task), `moderate` (**Moderate**: the cheapest entry that will very likely do it right the first time, stronger for Tier 2 files or a plan of 6 files or more) or `best` (**The best**, the default: the rule above). For one job: `crew run --pick-mode <mode>`, `crew board --pick-mode <mode>`, or the panel's job sheets; that beats the setting. A job keeps the mode it started with for every pick, also after a resume; change it with `crew resume <job> --pick-mode <mode>` or the thread's **Change pick mode**. Risk of `cost`: a weak pick can cost an extra round. Global only: never `.crew.json` or `repos.<folder>`. The panel sets it: Settings, **Models**, **Pick for**. |
| After the plan | Before the first worker step, the picker picks the worker and the reviewer again. Now it also reads the plan (its first 6000 characters): the files, the steps, the Tier and the tests tell it how hard the work is. |
| After a round comes back | When the tests fail or the review asks for changes, the picker picks the worker and the reviewer again before the next worker round. It reads what came back and the worker entries already tried, and picks the smallest move that fixes the cause (#414): the same entry (environment, small slip), one level up, or one model up, never both. The pick mode sets the bias: `cost` prefers the small moves, `moderate` reads the table as written, `best` may go to the strongest entry. The picker names its move in `move`, and crew checks it against the entry the last worker step ran on (a mismatch goes to `picks.problem`; the right move is saved as `picks.move`). The review keeps its entry unless the worker moves onto its model. |
| After the last round | After `maxReviewRounds` reviews (default 3) still ask for changes, the job stops for you. Your approve runs one more round, and so does crew itself when the `reviewRounds` stop row is off (until the job's cost cap, or 25 go-ons). The picker picks again before each of those rounds too. |
| Past results | Every pick also reads one line for each list entry: how it did in the last 20 done jobs of this folder (its main checkout, so worktree jobs count) that ran a step of that role on exactly that entry. The line gives the number of jobs and the mean cost of the role per job (for the worker and the reviewer also how many the first review approved and the mean review rounds; the planner does not get these, because the first review is not about the plan), or "no past jobs". A fallback step counts for the model it ran on. A person's approve after a stop does not count as a review approve. The picker reads these as weak evidence next to the task. When crew cannot read its job files, the line says so and the pick goes on. `crew bench --picker` counts only the jobs from before the replayed job. |
| Cost rank | Each list entry in the prompt also shows its cost rank in the role's list (1 is the cheapest) and the median cost of its done steps, from every folder and every job status. An entry with no step is placed against the same model at another level, or says "cost unknown": crew never guesses a cost. The `cost` and `moderate` modes tell the picker to read it; `best` does not change. When crew cannot read its job files, or a job file has the wrong shape (no `steps`), every entry says "cost unknown" and the pick goes on. Unlike the past results, the rank does not look at the date: `crew bench --picker` counts the jobs of any date (never the replayed job itself), so a replay of an old job can see the cost of later jobs. |
| What stays | A later pick reads only the lists of the first pick, so a list you change during a job does not move it. A resume or a go-on uses the saved picks. A role a pick missed keeps the model it had. |
| The picker's model | `models.picker`, default `anthropic/claude-opus-5-5:medium`: its picks decide every planner, worker and reviewer step, and its answers are short. Set it, with a fallback, like any role. In the panel: Settings, Models, Let the AI pick models, the picker row. Its hint suggests the default, and `anthropic/claude-sonnet-5-5:low` as the cheaper choice. A model that is not `anthropic/` runs on Pi in a Claude Code job too, which keeps the step smallest there. |
| Only your lists | A pick counts only when it is exactly an entry of the role's list, level included. Each list has 2 to 10 entries; for one model, use `models.<role>`. A role with no list keeps its model. |
| Your `--model` wins | A role that `crew run --model` names is not picked. When it names every listed role, no picker step runs. |
| A bad answer | The roles keep their own models and the job goes on. Each step's model reason (`modelWhy`, on the job page) says what the picker got wrong. |
| A picked role's fallback | The role's own model, also after a later pick: never an earlier pick. When the pick is the role's own model at another level, its fallback stays. |
| Claude Code engine | In a `claude` job, list entries that run on Claude Code with `:off` or `:minimal` are left out: Claude Code refuses those levels. |
| Where | `settings.json` only: never `.crew.json`, which a worker can write. Never in CI. The panel sets the lists for all folders: Settings, **Models**, **Let the AI pick models**. One row is one model; check more than one reasoning level (or **Default**) to add that model at each level. Each checked level is one entry in the list, and the 10 entries are counted, not the rows. |
| On and off | `modelPicker: false` turns the picker off and keeps every list; on (the default) uses them again. |
| One folder's lists | `repos.<folder>.modelChoices`, by hand in `settings.json` (#353). Each of its lists replaces the global list of that role for jobs in that folder; the other roles keep the global lists. A folder can have lists with no global ones. A panel save of the folder keeps them. |

A review still runs on another model than the one that wrote the code (#181) unless you turn that off with `allowSameModelReview`.

### Fallback models

In rows 2 to 4, a role can have a fallback: a second model for when its model cannot run (#117).

```json
{
  "models": {
    "worker": { "model": "anthropic/claude-sonnet-5-5:medium", "fallback": "zai/glm-5.3:high" },
    "planner": "anthropic/claude-opus-5-5:high"
  }
}
```

| Rule | Detail |
| --- | --- |
| Shape | A name, as before, or exactly `{ "model": ..., "fallback": ... }`. Both names follow [Model names](#model-names). |
| Not the same model | A fallback equal to its model is refused when you save, also with another reasoning level. |
| Layers | A row that names a role replaces its model and its fallback both. `crew run --model` (row 5) has no fallback for the roles it names. `CREW_MODELS` has none. |
| When crew uses it | Pi ends the step with `stopReason` `error` and an `errorMessage` that says the model cannot serve: quota, credit or billing, rate limit (after Pi's own retries), model not found, or a login or permission error. An HTTP status counts only at the start of the message (`401 {...}`), as a JSON `"code": 401`, or after "error" or "status" (`Provider returned error 401`, `status code 429`), never as an index such as `messages.401:`. The provider's error types count too (`authentication_error`, `rate_limit_error`, `permission_error`, `not_found_error`, `UNAUTHENTICATED`, `PERMISSION_DENIED`). The list is `FALLBACK_PATTERNS` in `src/flow-fallback.ts`. |
| When crew does not use it | A blocked command, a failed test, bad output, a cancel, a timeout, an error crew cannot classify, an error from Pi's start (for example no login at all), the durable engine, and `crew improve`. The job fails as before. |
| What crew does | It runs the step once more, at once, on the fallback, in a new session with the whole prompt. There is no retry loop. The step records the model it used and why: `crew status`, `crew log` and the job page show it, for example `worker round 1: used fallback zai/glm-5.3 because anthropic/claude-sonnet-5-5 could not run (credit or billing: ...)`. The provider's text is redacted and cut to one line. |
| Both fail | The job fails with one error that names both models ("both models failed" when the fallback could not serve either; else "its fallback ... failed"). The step goes back to its own model, and that fallback and the error stay in its `fallbackFailed` (`crew status` and the job page show a line for each). A resume starts from the model you chose, and may fall back again, in a new session. A crash during the fallback attempt resumes on the fallback. |
| Run-time stops | Crew does not fall back when the job is over its cap or crew's spending cap. The step then fails with the reason. |
| Cost | Each attempt counts against the job's cap and the spending cap for all jobs. See [What counts as cost](budget.md#what-counts-as-cost). |

The panel's Settings tab has a fallback model and reasoning under each role. See `docs/adr/0015-fallback-models.md`.

### House rules

`houseRules` is text that crew adds to the instructions of every step, after the repo's `AGENTS.md` (#272, ADR 0030). Use it for your standing rules: commit style, test habits, language. It goes to the model provider with each step, as `AGENTS.md` does: put no API key, token or password in it. The judge that answers before a person is asked (ADR 0023) gets no rules, and no step gets rules from `.crew.json`.

| Engine | Where the rules go |
| --- | --- |
| Pi (default) | A file that crew writes for the step and names with Pi's `--append-system-prompt`: the system prompt, where Pi also puts `AGENTS.md`. The text never reaches the command line. The file is removed when the step ends. |
| Pi Durable | Its own prompt section after `agents_md`. |
| Claude Code | Lines in the step's system prompt (`system.md`), after the `AGENTS.md` line. |

The block says in one sentence which rule wins: "If two rules conflict, follow the one that comes first in this order: crew's gate and Tier 2 rules, then the repo's AGENTS.md, then the user's house rules." The rules are text only. They cannot widen the permission gate, the allowed commands, the Tier 2 list or an approval. Crew does not look for contradictions between your rules and the repo's.

A folder's `repos.<folder>.houseRules` replaces the global text for that folder only; an empty text there turns your rules off for it. The folder key matches as the other per-folder settings do.

### Headless mode and the list of stops

Every place where crew can stop for you is a switch on Settings, Approvals and merge (ADR 0036). On: crew waits for you there. Off: crew goes on by itself and does what your approve would do. The cost cap of a job still stops new steps.

| Key in `settings.json` | What it does |
| --- | --- |
| `headless: true` | Crew asks you nothing. Every row of the list is off, new jobs skip the plan and the push (a job's own `--no-...` flag still wins), Merge my PRs is on, the answers before a person are on, and Tier 2 is off for new jobs (`CREW_TIER2_OFF`). |
| `askFor: { "<row>": false }` | Turns one row off. A row that is not in `askFor` asks, as crew did before. |
| `runTests` | The panel can set it now (Run the repo's tests on this machine). |

The rows (`src/stops.ts`):

| Group | Row | Off does |
| --- | --- | --- |
| Files | `tier2Gate` | No file is Tier 2 for new jobs: crew counts none, and the gate gets `CREW_TIER2_OFF=1` (also `risk-map.yml` entries, `.pi`, secret files and your exceptions). |
| Files | `crewFiles`, `deletes`, `secrets` | That row of [the stop list](#the-stop-list) never stops a push or a merge. |
| Push | `noGate` | The skips, the answers and the merge also work in a run with no permission gate. |
| Push | `pushUrl`, `verdictRewritten`, `overCap` | Crew pushes (and merges) with a changed push URL, a verdict it counted as APPROVE, or a job over its cap. |
| Push | `reviewerNeedsHuman` | A NEEDS HUMAN verdict pushes as APPROVE does, when the job skips its push. |
| Merge | `mergeAfterPerson`, `mergeOthers`, `mergeCi`, `mergeNoCi`, `revertHold` | Merge my PRs also merges after your approve, issue and fix jobs, a PR that changes CI, a PR with no CI, and while a revert waits. |
| Job | `retries` | Crew answers each kind of stop again each time, not once. After 3 worker rounds in a row with no commit at the same head, the job still stops for a person (ADR 0043). |
| Job | `refusedCommands`, `reviewRounds`, `tests`, `branch`, `nestedRepo`, `baseConflict`, `triage`, `planCheck`, `other` | The job goes on from that wait as your approve would: refused commands are allowed once, one more review or test round, the branch put right, a nested git repository committed as it is, the resolve round, the issue filed, a plan crew cannot read taken as it is. |
| Job | `listRun` | A list run pause (the PR base changed, no check passed, too many fix jobs, a job that stopped) skips its issue, as your Skip would, and the run goes on. The spending cap and repeated errors still pause the run. |

When crew goes on by itself it logs it in the job's answers and the summary of calls; it never counts as your approve, so Merge my PRs still treats the job as unattended. When the same wait comes back with no new step, or after 25 go-ons in one job (`MAX_GO_ONS`, for a model that reports no cost), the job ends `failed` with the stop's note: it never loops. A NEEDS HUMAN verdict that goes on passes the checks of an unattended APPROVE first. A crew version from before ADR 0036 refuses a settings file with `headless` or `askFor` ("unknown setting"). A plan or push wait you asked for (the skip off) goes on only in headless mode. A CI job, and a job that waits on the revert of its merge, always wait.

### Run without approval

> **Warning.** Both skips, and [Auto merge](#auto-merge), are on by default for a local job when crew has proof of the permission gate (#188, ADR 0024). With the plan skip on, no person reads the plan. With the push skip on, no person reads the code before crew pushes and opens a PR, even if a person read the plan. With both on, nobody reads either. The checks are the reviewer's verdict, which is model text, the permission gate, [the stop list](#the-stop-list) and the stops in the table below. Check that the System tab shows the gate. Turn a skip off in Settings, or with `--no-skip-plan-approval` / `--no-skip-push-approval` for one job.

Each approval has its own switch. Crew asks for two approvals, and you can skip either one:

| Switch | What it skips |
| --- | --- |
| `skipPlanApproval` | The stop at `awaiting_plan_approval`. |
| `skipPushApproval` | The stop at `awaiting_push_approval` after a review that says APPROVE. |

| Event | With the skip on |
| --- | --- |
| The plan is ready | With `skipPlanApproval`, the job goes on. |
| The review says APPROVE | With `skipPushApproval`, crew pushes the reviewed commit and opens a **draft** PR, so auto-merge or a merge queue cannot take it before someone looks. The PR body says which approval no person gave. |
| The change needs a person | The job stops at `awaiting_push_approval`, with a note that starts `stop list:` and names each row and its files, even with `skipPushApproval`: the change is on [the stop list](#the-stop-list); crew rewrote a REQUEST CHANGES with no `[must]` item to APPROVE; origin's push URL changed; the job is over its cost cap; crew could not list the change; or this run has no permission gate. |
| The plan is on the stop list | With `skipPlanApproval`, the job stops at `awaiting_plan_approval` with the same kind of note: a path the plan names is on the list, or it names a deletion. |
| The plan is ready, with no permission gate | The job stops at `awaiting_plan_approval`, even with `skipPlanApproval`. |
| A step's command the gate could not check (both skips on) | No person is asked (ADR 0034). Your earlier answers and the judge run first; what they do not allow is refused for the rest of the job, logged in the job's answers, and the job goes on without it. A worker round with no commit gets one more round, then stops with the refused commands named. A list mode job keeps its own asks. With one skip off, the command waits for you as before. |
| An issue you wrote | With both skips on in its **Start job** sheet, it is your own job (ADR 0034): crew reads the issue's GitHub author at the start, and when it is your gh login the judge, your earlier answers and **Skip Tier 2 rules** apply, as for a New job. |
| The review says NEEDS HUMAN | The job stops at `awaiting_push_approval`. |
| No verdict, or REQUEST CHANGES after the last round | The job stops at `needs_human`. |
| The branch moved after the review, or a step failed | The job stops. |
| The cost cap | The job stops at `over_budget` before a step. A job that the last review took over the cap waits at `awaiting_push_approval`. |

Crew merges only with [Auto merge](#auto-merge) on. A job reads the skips once, when it starts, and keeps them. `--skip-plan-approval` and `--skip-push-approval` turn one on for one job, `--no-skip-plan-approval` and `--no-skip-push-approval` turn one off. `--auto-approve` and `--no-auto-approve` set both, and a flag for one approval beats them.

The setting does not apply to board jobs, because other people write issues. One board job that you start by hand for one issue can skip with its own switches, for that job only: `crew board --issue <n> --skip-plan-approval --skip-push-approval`, or the **Start job** sheet (#123). The table above applies to it too, and Auto-pick, Fix checks and Fix review always ask. It does not apply to CI jobs, which use `--confirm-pr`. It does not apply with no permission gate: a skip flag is then an error, the global setting has no effect, and a job that skips an approval stops for it when it is approved or resumed in a shell with no gate.

Crew never reads this setting from `.crew.json`, because a worker can write that file.

### The stop list

A local job's unattended change needs a person only for what this list names (`needsPerson`, `localStops` in `src/list-stops.ts`, #188, the owner's ruling). Crew checks it on the paths a plan names when the job skips its plan, and on the real diff (from where the worker started) before every unattended push. A diff crew cannot read stops.

| Row | Stops on |
| --- | --- |
| `tier2` | a [Tier 2 path](#when-a-plan-touches-tier-2) as the gate sees it: the repo's `risk-map.yml` list, or crew's built-in list (with `.env*`, `.github/**`, `package.json`, `.npmrc`, `migrations/**`, auth, payments and billing) with crew's always-Tier-2 entries, and your [paths in the settings](#tier-2-paths-in-the-settings) |
| `crew-always` | a file that changes how crew or your tools run: `risk-map.yml`, `.crew.json`, `.pi/**`, `product-pack.yml`, Claude Code config (`.claude/**`, `.mcp.json`, `CLAUDE.md`, `CLAUDE.local.md`), git hooks (`.githooks/**`, `.husky/**`, and the folder `core.hooksPath` names), package manager config (`.npmrc`, `.yarnrc`, `.yarnrc.yml`, `.yarn/**`, `.pnpmfile.cjs`, `bunfig.toml`, `pnpm-workspace.yaml`), agent context files Pi loads into every step (`AGENTS.md`, `AGENTS.override.md`, in any folder), hook managers (`lefthook.yml`, `lefthook.yaml`, `.lefthook.yml`, `.lefthook.yaml`, `lefthook-local.yml`, `lefthook-local.yaml`, `.lefthook-local.yml`, `.pre-commit-config.yaml`, `.overcommit.yml`, `.huskyrc*`, `.lintstagedrc*`, `lint-staged.config.*`, `simple-git-hooks*`, `.simple-git-hooks*`), Pi's `.agents` folders (`.agents/**` in any folder: skills Pi loads), editor and dev-environment runners (`.vscode/tasks.json`, `.vscode/launch.json`, `.vscode/settings.json`, `.devcontainer/**`, `.devcontainer.json`, `.tool-versions`, `.envrc`, and every mise config path: `mise.toml`, `.mise.toml`, `mise.*.toml`, `.mise.*.toml`, `mise/**`, `.mise/**`, `.config/mise.toml`, `.config/mise/**`), `.gitmodules` or a nested git repository. Crew always stops for these, with or without a risk map; no setting or `.crew.json` key removes them. |
| `deleted` | a tracked file deleted that the plan does not name as `(deleted)`. A deletion the plan names stops at the plan instead, so a person sees it there. |
| `secrets` | a file that looks like a secret: `.env*` in any letter case (not `.env.example`), keys (`*.key`, `id_rsa` and its kin, `*.ppk`), certificates (`*.pem`, `*.crt`, `*.cer`, `*.der`), keystores (`*.p12`, `*.pfx`, `*.jks`, `*.keystore`), vault and credential files (`*.kdbx`, `*.gpg`, `*.pgp`, `*.asc`, `*.age`, `*.vault`, `credentials*`, `secrets*`, `.netrc`, `.pgpass`, `.htpasswd`, a service account JSON), Terraform state and variables, and any added file the main checkout's ignore rules ignore (a force-added local config) |

**The `tier2` row, earlier (#273, ADR 0050).** When no person approves the push, crew asks the push check's question right after each worker round, on the same diff. If the push would stop only for Tier 2 files that your yes can free (an install that rewrote `package.json`, a script that wrote CI config), the job stops there, before the review. Your approve frees those files for the job, so the push does not stop for them again. If the push would also stop for something else (a `risk-map.yml` file, a secret, a rules file, a deletion), crew leaves it all to the push, so you are asked once.

Nothing else calls you: a lockfile, CI config, a migration, a big change or a binary file off the Tier 2 list goes through (auto merge still never merges a CI change, below). Add a path to your repo's `risk-map.yml` (or **Files that need a person** in Settings) to make crew stop for it. Nothing on the list can be loosened from `.crew.json`. A list run keeps its own [stop table](board.md#list-runs) (`LIST_STOPS`, ADR 0012), whose note starts `list run stop:`; a local job's starts `stop list:`. CI jobs and fix jobs keep their own checks.

### Owner rules

`allowedCommands`, `approvals` and `askOnly` (#273, #278; `docs/adr/0029-owner-rules.md`). They live in `<CREW_HOME>/settings.json` only. Crew never reads them from `.crew.json`, an issue, a PR body or anything a step writes: a worker can change those, and a rule that removes an ask must come from you. A job reads its list mode once, when it starts. The Rules page of Settings shows every rule with its source (see [Rules](panel.md#rules)).

**Allowed commands.** An entry is an exact command (`docker context ls`) or a prefix with a trailing `*` (`flutter test *`). Crew passes them to the permission gate the way it passes what already runs without a person, and so they widen nothing:

| Entry | Reaches the gate as | Where |
| --- | --- | --- |
| An exact command | One of the exact grants (`CREW_GRANTED_COMMANDS`) | Every local job that is not a fix job. Never a CI job. |
| A prefix with `*` | On the allowed list (`CREW_ALLOWED_COMMANDS`), with the `*` removed | Only in a sandbox with no network. Never on the host, crew's own test run included: a prefix takes more words than a grant |

The gate's order does not change: outbound, dangerous, read-only, Tier 2 and outside paths, environment readers, then the grants, then the allowed list. An allowed command runs files the worker can write, with your login.

A save is refused, with the reason, for an entry with a variable, `$(`, a backtick, `-c`, `eval`, `sudo`, a pipe, `;`, `&`, a redirect, a bracket, a hidden character or a `*` anywhere but the end; for a prefix on a program that runs any program or script (`npx`, `npm exec`, `node`, `python`, `bash`, `sh`, `xargs`, `env`, `docker`, `make`, `NAME=value`, a path); in the panel also for a prefix on a program that runs repo code or other programs, whatever follows the program word: a package manager or runner (`npm`, `npx`, `pnpm`, `pnpx`, `yarn`, `bun`, `bunx`, `uv`, `uvx`, `pip`, `pipx`, `poetry`, `go`, `cargo`, `make`, `gmake`, `gradle`, `gradlew`, `mvn`, `mvnw`, `dotnet`, `deno`), an interpreter or a shell (`node`, `python`, `ruby`, `perl`, `php`, `java`, `javaw`, `sh`, `bash`, `zsh`, `fish`, `powershell`, `pwsh`, `cmd`, `busybox`), and `git` alone or with an option before its subcommand (`git -C sub *`). The program is read by its basename, in any letter case, without `.exe`, `.cmd`, `.bat` or `.ps1` and without a version suffix (`NPM.CMD run *`, `python3.12 *`). The exact command, such as `npm test`, is saved, and so is a start on another program (`flutter test *`, `git log *`); for more than 40 entries or one over 160 characters; and for what a person's grant could not be: an outbound command, a dangerous command, a command for a person (`crew approve`), an environment or credential reader, or one that looks like a secret. Gate rules that do not load refuse every entry. The same check runs when crew reads the file.

**Command rows** (ADR 0008 of northernaut-pi, phase 2b). `commandRows` (`{ "id", "do": "block" or "ask", "cmd", "note" }`), `outsideRows` (`{ "id", "do": "allow", "ask" or "block", "path", "note" }`) and `turnedOff` (ids of built-in gate rows), each global and per folder (a folder's row with the same id replaces the global one in that folder; the save says so, and the Rules view marks the replaced row). Crew sends them to the gate in `CREW_COMMAND_RULES`, after the gate's own `parseCommandRules` read them; with none of the three keys, no variable is sent and the gate's rules are not loaded. Only these three keys are sent; `allowedCommands` (exact and prefix) and `askOnly` are not mapped and work as before on every engine (with `gateList` on, a Pi step also gets your exact allowed commands as `allow` rows). How the settings map onto the gate's value:

| Setting | Reaches the gate as |
| --- | --- |
| `commandRows` | `rows` with the same `do` (`block`, `ask`) |
| `outsideRows` | `outside`; an `allow` row only for your own local jobs |
| `turnedOff` | `off`, only ids the installed gate marks `locked: false` (an allow-list id, `list:<name>`, only in the `list: 1` value: see [Compound commands](#compound-commands)); never `danger:rm-rf`, `danger:find-delete`, `danger:xargs-rm`, `danger:rmdir-s`, `danger:remove-item` or `danger:git-clean` (they delete folders or untracked files: crew keeps them on; a `settings.json` that turns one off is an error) |

`list` is 0 unless `gateList` is on (see [Compound commands](#compound-commands)), and `exposes` and `runsCode` are never sent; `run` is 1 only in a sandbox with no network or with crew's own test run. A block row stops the command when it is typed; it does not stop code the worker writes and then runs. A row is saved only when the gate's parser reads it: an id of letters, digits and `. _ : -` (at most 64, not starting with `crew.`), at most 60 rows and 20 outside rows (the rows of all folders and of the folder count together, and a save for all folders is checked against every folder's set), a `cmd` of at most 160 characters with no shell operator, no `\` (write a path with `/`, for example `C:/tools/x.exe`) and one `*` at the end at most, a `note` of at most 200, an outside `path` that is absolute with one `*` at the end at most, and no `allow` path that covers your home folder, crew's home, Pi's agent folder or a folder above them. A step with block, ask, allow or outside rows stops, with "the installed gate does not report CREW_COMMAND_RULES", when the gate's marker is missing, does not say `rules: ok`, has a schema below 3, or does not echo every count crew sent. An outside `allow` row whose path leads into your home folder, crew's home or Pi's agent folder through a link is ignored by the gate (its marker names it in `rowsIgnored`): the step runs, the row allows nothing, and the Rules view shows it **Inactive**. `crew improve` and `crew bench` steps get the same rows as a job step. The Claude Code engine and DurableEngine cannot read them: a step on either engine stops with "command rows need the Pi engine" only when `commandRows`, `outsideRows` or `turnedOff` applies to the job; `allowedCommands` and `askOnly` never stop it.

#### Compound commands

`gateList` (default `false`; `true` for all folders or for one, where the folder's own value wins). Without it the gate allows a command joined with `&&`, `;`, `||` or `|` only when the whole text is plainly read-only; any other compound command goes to Jev, and then to you. With it, a Pi step sends `list: 1` in `CREW_COMMAND_RULES` (the value is `{"v":1,"list":1,"run":0}` when you have no rows), and the gate (northernaut-pi 8db78da or later; the allow list needs e9a7596) allows the whole command when every part is one of these. The risk, in the words of the Rules page: "Compound commands whose every part is read-only or on the gate's allow list run without asking."

| Part | Example |
| --- | --- |
| Plainly read-only, as the gate already allows it alone | `cat a.ts`, `grep x b`, `git status` in the project root |
| A `cd` into a folder of the project, followed by `&&` | `cd ./src && cat a.ts` |
| A program on the gate's allow list, with the options the gate knows (rule `list:<name>`). Class R only reads: `find`, `sed -n <N,M>p`, `uniq`, `cut`, `tr`, `nl`, `diff`, `cmp`, `stat`, `file`, `basename`, `dirname`, `realpath`, `du`, `df`, `date`, `uname`, `arch`, `whoami`, `docker ps`, `images`, `info`, `version`, `context ls`, `volume ls`, `network ls`. Class T formats files in the project: `gofmt` | `cd ./src && nl a.ts \| head -3`; `date && uname -s`; `uname -s; docker info` |
| Class X (northernaut-pi 90e935a or later), only where crew sends `run: 1`: the repo's scripts and test runners (`npm test`, `npm run <script>`, `make`, `pytest`, `go test`, `cargo test`, `tsc`, `flutter test`, `flutter analyze`, `dart test`, `dart analyze`, `eslint`, `prettier`, `mypy`, `ruff` and others, 30 rows). See the list below the table | `flutter test 2>&1` |
| One of your exact allowed commands. It then also runs in each project folder a `cd` leads to | `docker context ls`; `cd ./sub && make test` with `make test` allowed |

Your exact `allowedCommands` reach the gate as `allow` rows (ids `crew.allow.0`, `crew.allow.1`, ...) for this; they stay exact grants too, so a command alone runs as before. A prefix with `*`, an entry that reads the environment in the job's folder, and an entry the gate cannot read as a row (a quoted empty word, or past the gate's 60 rows) are not sent as rows. Hard refusals (outbound, dangerous, Tier 2, outside paths, environment readers, crew's state), your block rows and your ask rows are checked first, on the whole text and in each part, and they win. Anything the gate cannot split (`$(...)`, a backtick, a newline, `&`, brackets, a here-document, a `#`) stays with Jev.

- **The allow list** is the gate's own (`ALLOW_LIST` in northernaut-pi's `gate-rules.ts`); crew keeps no copy. The Rules page shows its rows in the group **Allow list (with compound commands per part)**, each with the gate's reason. You can turn a row off there (`turnedOff`, for example `["list:docker-info"]`): its program then goes to Jev again, or is asked about. A list id is sent only in the `list: 1` value, to every job that gets it. A save refuses an id the installed gate does not have (`list:xargs`, `list:cat`). `dart format`, `black`, `shfmt`, `column`, `sw_vers` and every `xargs` form are not on the list. `dart format` stays off it because a planted `analysis_options.yaml` with `include:` makes it print a line of any file; to run `dart format lib test` with no Jev call, add it as an exact allowed command (#273).
- **Class X** runs code of the repo, so the gate lists it only with `run: 1`, which crew sends where it already runs worker code with no person: a sandbox with no network, or crew's own test run (`testsLocally`), never a CI, fix or board job. The gate adds its own checks: in a sandbox the active `bash` must be sandbox-bash; on this machine the step's environment must hold no secret by name and no git login (rule `env-not-scrubbed`), and Pi's settings no `shellCommandPrefix` and no `shellPath` other than bash. With `run: 1`, crew also pins npm's script shell (`npm_config_script_shell`), so a `.npmrc` cannot point `npm test` at another program. On this machine crew starts such a Pi step with a scrubbed environment (ADR 0040): no variable that looks like a secret and no git login, as crew's own test run has. It does that only when Pi, without those variables, still has the step's model and Jev (`pi auth check --model <model>` and `pi auth check --provider typesafe`, never with `--credentials`; crew never opens Pi's `auth.json`). So log in to your providers in Pi (`pi`, then `/login`) rather than set `ANTHROPIC_API_KEY` or `TYPESAFE_API_KEY` alone. When a check is not ready, the step starts as before and crew warns once: "the repo's scripts and test runners (class X) stay with Jev in this step". When the gate still names no class X, the job's details end with "the repo's scripts and test runners (class X) are not listed in this step", and those commands go to Jev.
- CI and fix jobs get `list: 1` too, with no allow rows (they never get your allowed commands): there only a compound of read-only parts, `cd` and allow-list parts runs without Jev.
- The value with `list: 1` goes only to a Pi step: only the Pi engine puts it in the step's environment. A Claude Code or DurableEngine step judges a compound command as a whole, as before, and the job's details say "gateList applies to Pi steps". The value for those engines does not change: with no rows they get none.
- The gate marker says whether the gate acts on it (`listLive`) and which allow-list classes apply (`listClasses`, gate schema 4). When it does, the job's details say "gateList: the gate judged each command of this step per part: read-only, listed R/T programs (rows you turned off excluded), your exact allowed commands" (only the parts that apply: with every list row turned off, no listed programs); with a gate before e9a7596 the line says that the installed gate has no allow list. When it does not, crew writes a warning to stderr and to the job's details with the marker's reason, and the step runs: the gate only asks more. The reasons are a `PATH` entry that is empty, relative or inside the project, `CDPATH`, `BASH_ENV`, `SHELLOPTS`, `BASHOPTS` or an exported shell function in crew's environment, or an installed gate older than 8db78da.
- Allow rows need the gate's echo like every row: a step that sent them stops when the gate marker is missing or does not echo their count (a gate older than northernaut-pi c189c06). The stop text says that `gateList` sent your allowed commands as rows and that turning `gateList` off lets the job run with that gate; the Rules page warns at the switch. `list` alone needs no marker.
- `exposes` and `runsCode` are never sent. A crew-plain job (no gate) gets no value.
- `crew stats` and the panel's Outcomes card count such a command under the rule `parts`.

**List mode.** `approvals: "list"` (or `crew run --approvals list`, or the New job form, for one job) asks a person only for what `askOnly` names:

| Entry in `askOnly` | A person is asked |
| --- | --- |
| `tier2`, `crew-always`, `deleted`, `secrets` | Before a push or a plan that matches that row of [the stop list](#the-stop-list). A row not named does not stop the job. |
| A command pattern | When the gate cannot check a command and the pattern matches it. The park names the pattern. |

The plan, the push and the merge are not list entries (ADR 0033): `skipPlanApproval`, `skipPushApproval` and `autoMerge` decide them in both modes, and the list mode never sets `skipMergeApproval` (only **Merge it for me** or `--skip-merge-approval` on one job does).

A command the gate cannot check and that matches no pattern is refused and not asked: crew denies it for the rest of the job and tells the worker, in words, to say so in its report so that you add it under Allowed commands. Nothing runs that did not run before. These never move, whatever the list says: outbound and dangerous commands, Tier 2 paths, paths outside the project, crew's state, environment and credential readers, and crew commands for a person. The judge never answers in list mode. An allowed command or a precedent that overlaps an `askOnly` pattern is left out.

> **Warning.** With a short `askOnly`, what the list leaves out runs with no person. Leave out `crew-always` and a change to `.crew.json`, hooks, `AGENTS.md` or the CI runner config can go on to a push; leave out `secrets` or `tier2` and the same holds for those files. The default is `ask`.

### Auto merge

`autoMerge` (on by default; a folder's own value first; never `.crew.json`). See `docs/adr/0024-fewer-approvals-auto-merge-revert-net.md`.

| When | What crew does |
| --- | --- |
| A local job pushed its PR with no person | The PR opens ready for review, not as a draft. Crew waits for its checks: it looks after 15 seconds, then doubles the wait up to 5 minutes, for at most 30 minutes. Never for a CI job, a fix job, a list run's job (it merges its own), a board or issue job, a job whose origin is no GitHub host (it opens no PR, #223), a job in which a person approved anything (unless it has [skip merge approval](#skip-merge-approval)), or one with no proof of the gate. The job page says why for each (#262): `crew does not merge PR #n itself: an issue job: other people write issues`, and one text for a CI job, a fix job and a list run's job. With `autoMerge` off nothing is recorded. |
| What it waits for | The base's required checks (branch protection or a ruleset), all passed. With none required: every check on the PR's head, finished green. With no CI at all, decided fresh at each look with REST reads (no active workflow, no check suite on the head, no check run or status on the base's last 5 commits): crew's own test round (`runTests`) passed on that commit; the job and the summary then say "no CI: the revert net cannot watch it". If a read fails, crew does not know, so it waits. |
| A PR that changes CI config | Never merged by crew, whatever the risk map says: `.github/workflows/**`, `.github/actions/**`, GitLab, CircleCI, Azure, Bitbucket, Buildkite, Travis, Drone, Jenkinsfile and the like. Its own checks cannot be trusted, since the change can weaken them. It also counts as CI: `.github`, `.github/workflows` or `.github/actions` as a path of its own (a symlink in place of the folder), and every file the CI config at the PR's head names as local: a GitHub `uses: ./…` action or workflow (and what that action names in turn), a GitLab `include` file, an Azure `template:`, a file a Jenkinsfile `load`s. Crew reads that config from GitHub at the head commit; when it cannot (a failed read, a tree GitHub cuts short, more than 200 CI files, 20000 lines or 500 local paths; it reads them once per head commit), or when GitHub lists fewer files than the PR has (GitHub lists at most 3000), crew does not merge. It is still pushed with no person; it stays open, and the summary says "changes CI, so its own checks cannot be trusted". Nobody is called. |
| Right before every merge | Crew reads the PR again on GitHub: the job's cost is under its cap, no Tier 2 file (the job's risk map and the settings' paths) is in the PR, it is open, not a draft, its head is the commit crew pushed, it goes into the branch crew opened it into, it can merge, no reviewer asks for changes, no review thread is open, and it has no `crew:hold` label. The job must still be done on disk, with no stop request, and `autoMerge` still on. |
| To stop one merge | Add the label `crew:hold` to the PR on GitHub, or reject the job. |
| All of it holds | `gh pr merge --squash --match-head-commit <the commit it pushed>`, never `--admin` or `--auto`. If gh fails but GitHub merged, it counts as merged. |
| Someone closed or merged the PR, or added commits | The merge phase ends for good. |
| Anything else does not hold | Crew records why on the job and looks again. Red or still running after 30 minutes: the PR stays open and the [summary](#settingsjson) says why; no stop for you. Past the 30 minutes crew never merges, also not on a later look. |
| After crew's merge | Crew waits until the checks on the commit before the merge are done, keeps those that passed, and watches the merge commit's check runs for at most 30 minutes. |
| The watch reaches its 30 minutes | Crew stops watching, and the summary says why (checks or a re-run still running). |
| A check that passed before fails on the merge commit | Crew asks for one re-run first. Red again (or red on a second look when GitHub refused the re-run): the revert net (#189). Crew opens a revert PR from `crew/revert-<job>` that names the failing checks, marks the job reverted in `decisions.jsonl` (its precedents are not used again), and stops the job at `needs_human` at once. Approve is refused; reject it once you merged or closed the revert PR. Until then crew merges nothing else in that folder. Crew never merges a revert. |
| The check was red before, or someone else's later commit broke it | Nothing: crew looks only at its own merge commit. |

### Skip merge approval

`skipMergeApproval` (#267, ADR 0028) asks crew to merge one job's PR with no person approving it. It is one job's flag, not a setting: `crew run --skip-merge-approval` (or `--no-skip-merge-approval`, which only says the default) and the **Merge it for me** switch in New job's options (off, never preset, hidden in CI mode). It is not read from `settings.json` (a file with the key is refused), `.crew.json`, issue text, a PR body or any step's output.

It is one more way into [Auto merge](#auto-merge), not a second merge path: the same checks, the same `gh pr merge --squash --match-head-commit`, never `--admin`. The one difference: a person's approval of a step or of the push in this job no longer keeps crew from merging it. Everything else still holds: proof of the gate, every check passed, the reviewer's own APPROVE on the commit crew pushed (not a NEEDS HUMAN verdict that you approved the push of, and not a REQUEST CHANGES that crew counted as APPROVE), no Tier 2 file and no CI change, the cost under the cap, no `crew:hold` label, and **Merge my PRs** on for the folder (off: crew records that and merges nothing). It never applies to an issue, board, CI, fix or list run's job, whoever wrote the issue.

`crew approve` on such a job, when it finishes the job, goes on into auto merge, as the end of `crew run` does. The PR body says "Merge approval skipped" and, once merged, the job page says "merged with no person approving". When crew does not merge, the job page says why.

Only crew's own process does this, after the job's last step. A `crew run` or `crew resume` in a terminal waits itself (up to an hour), holding the job's lock only for each look, so `crew reject` and the panel's Reject stop it at any time. A run the panel starts ends when the job is done, and the panel's own timer does the looks (`CREW_PANEL_RUN`), so the wait never blocks a new job. After a restart, the next person-only crew command looks once, after the command itself, and never for `reject`, `delete` or a list cancel. A step can never start a merge or a revert.

## .crew.json

An optional file in the root of the project. All keys are optional. Crew merges them over the defaults. Copy `.crew.json.example` to start.

| Key | Default | Rules |
| --- | --- | --- |
| `models` | see [Roles](how-it-works.md#roles) | Merged for each role. Letters, digits and `. _ - / :` only. A role can be `{ "model", "fallback" }`: see [Fallback models](#fallback-models). |
| `tools` | see below | Replaced for each role. Can only narrow the allowed list. |
| `maxReviewRounds` | 3 | From 1 to 5. Counts finished reviews. |
| `costCapUsd` | 5 | Above 0, at most 50, or `"unlimited"` (#396): a new job then needs `spendCapUsd` in crew's settings, and a CI job refuses it. Used for new jobs only. |
| `branchPrefix` | `crew/` | Must end with `/`. CI hand-off needs `crew/`. |
| `worktreeCopy` | `[]` | Every worktree job: `crew board`, and a `crew run` job crew moves into a worktree because your checkout is off its base or behind (#115). Not a PR fix job. Nothing is copied unless you name it here. Relative paths inside the repo. Files must be git-ignored and untracked. Symlinks are refused. |
| `worktreeSetup` | `[]` | Every worktree job, as `worktreeCopy`: install the dependencies here, so the tests can run there. Without it, a `crew run` job that runs its tests (`runTests`) and could not run them before the change still needs them to pass, and its note says why (review I4). A command as a list of words, run with no shell. Letters, digits and `. _ - / :` only. |
| `sandbox` | not set | Local jobs run `bash` in a Docker container with this image and network; Docker missing fails the job. `image`: letters, digits and `. _ - / :` only. `network`: `none` or `bridge`. Not set: crew's settings decide (`sandbox` above: by default the default sandbox when Docker runs, #186). `.crew.json` can turn the sandbox on, never off. See "Sandbox (local jobs)" in the README. |

Crew ignores keys that it does not know. `.crew.json.example` uses this for its `_modelOptions` list.

### Rules that crew checks

- A role's fallback cannot be its own model.
- A role cannot get a tool outside its allowed list.
- A bad value stops the command with an error that starts with `.crew.json:`. It starts with `.crew.json or crew settings:` when settings are in use, and with `job models:` for `--model`.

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
| `chat` | `read`, `grep`, `find`, `ls`, Arc, and never more than the reviewer's tools, and never `bash`: the chat runs no command (#265). The chat step also runs as the `reviewer` for the permission gate. |
| `coach` | `read`, `grep`, `find`, `ls` |
| `triager` | `read`, `grep`, `find`, `ls`. Crew runs the gh reads itself (#114). |

Arc is these tools: `mcp__arc__search_components`, `mcp__arc__get_component`, `mcp__arc__list_components`, `mcp__arc__get_skill`, `mcp__arc__get_install_command`. They need `arc` in `~/.pi/agent/mcp.json`, and `pi mcp login arc`.

### Model names

A model name is `provider/model`. Add `:level` to set the reasoning level: `off`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`. With no level, Pi uses `medium`. crew's defaults set no level, so every role runs at `medium`: a benchmark found no gain from `:high` for the planner and the reviewer (#185, ADR 0027 in `docs/adr/0027-default-reasoning-levels.md`).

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

## Environment variables

Crew does not load `.env` files. Set the variables in your shell. See `.env.example`.

### For you to set

| Variable | Default | Meaning |
| --- | --- | --- |
| `CREW_HOME` | `~/.crew` | The folder for jobs, worktrees, trials, improve and bench runs and panel files. |
| `CREW_PI` | `pi` (`pi.cmd` on Windows) | The command for each step. **It has the permission gate only if Pi loads the northernaut-pi package.** The panel keeps your value for the `crew` profile, and uses `pi` for `crew-plain`. `CREW_ENGINE=durable` does not run it for steps. The durable and Claude Code engines run it as `pi auth print-api-key --provider typesafe`, for Jev's key, when `TYPESAFE_API_KEY` is not set (#205): a key found is kept for the job process, a failure is asked again at most once a minute. Tests set it to a path that does not exist, so they never run your Pi. |
| `CREW_PI_NO_EXTENSIONS` | not set | `1` adds `--no-extensions` to each step, so Pi loads no package and no gate. The panel sets it for `crew-plain`, and clears it for `crew`. A step on a repo with a `sandbox` is refused with it, because bash would run on the host. |
| `CREW_PI_REPO` | `~/dev/northernaut-pi` | Your northernaut-pi checkout. The panel's System tab reads skills and branches from it, `crew improve` edits its skills unless you pass `--pi`. The gate rules of every engine, the layers and the System tab come from one place (#221): `CREW_PI_REPO` when set, else the northernaut-pi package Pi loads, else `~/dev/northernaut-pi`, so crew's gate is the one Pi runs; skills still come from `CREW_PI_REPO` or `~/dev/northernaut-pi`, and the judge, your earlier answers and deny and continue ask its environment readers (#217); Jev and these layers need northernaut-pi 59840fb or later, and with older rules they allow nothing (`crew status` and the panel's System tab say so). A package counts only when its `package.json` name is `northernaut-pi` and it has `extensions/lib/gate-rules.ts`. When the rules crew runs are older than `~/dev/northernaut-pi` or than crew's pin (by git), `crew status` and the System tab say so, with both commits. With no gate rules that load, the layers allow and deny nothing without you. |
| `CREW_GATE_REPO` | `Northernaut-AI/northernaut-pi` | The GitHub repo crew trusts as the permission gate package (#447, ADR 0052), as `owner/repo`: set it to your fork, or to the repo after a move. `gateProven` (the proof behind a skipped approval and an auto merge) and the gate package Pi loads (`installedGateRoots`) accept only a Pi settings entry from that repo; the package must still be named `northernaut-pi` in its `package.json`. A value that is not `owner/repo` trusts no package (fails closed). It comes from crew's own environment, never from a job. |
| `CREW_MODEL_ORCHESTRATOR` | not set | The full path of [model-orchestrator](https://github.com/kogolar/model-orchestrator)'s `skills/model-orchestrator/scripts/orchestrator_job.py` (#457, ADR 0053). Before each model pick, crew runs its `route` (with `python3`, `python` on Windows, no shell, 30-second timeout) for each role whose `modelChoices` list has a provider it knows. Quota is per provider: an entry whose provider reports exhausted quota leaves every list of that pick (never a list's last entry), and its first candidate that is one of your entries goes to the picker as a suggestion, as data. The step still runs in crew's engine, behind the gate. A missing script, a timeout or an unreadable answer leaves the pick as it is, with one line in the picker's prompt that says why. It comes from crew's own environment, never from a job. |
| `PI_CODING_AGENT_DIR` | `~/.pi/agent` | Pi's folder. The panel reads `settings.json`, `mcp.json` and `sessions` from it, for names only; crew never reads Pi's `auth.json` (#207). |
| `CREW_ENGINE` | `settings.json` `engine`, else `pi` | The engine for a new job's steps when `--engine` is not passed. `durable` is the experimental `DurableEngine`, for local jobs only. `claude` runs `anthropic/*` steps on Claude Code and every other model on Pi ([Claude Code engine](#claude-code-engine), #172, #195), for local jobs only. Crew refuses `durable` and `claude` with `--ci`, `claude` with `crew-plain`, for `crew improve` and for a job with a `sandbox`, and any other value. The job saves its engine (`engine`, #194): its approve and resume run on that engine, whatever `CREW_ENGINE` or `settings.json` says then. A job saved before #194 has none and follows `CREW_ENGINE`, never `settings.json`. |
| `CREW_CLAUDE` | `claude` (on Windows the first `claude.exe` or `claude.cmd` on `PATH`) | `CREW_ENGINE=claude`: the Claude Code command. A `.cmd` runs through `cmd.exe`. |
| `ANTHROPIC_API_KEY` | not set | `CREW_ENGINE=claude`: counts as a login for Claude Code steps, instead of one in `<CREW_HOME>/claude`. |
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
| `TYPESAFE_API_KEY` | Jev, the classifier of the permission gate. The panel checks only that it is set (else Pi's login, by `pi auth check --provider typesafe --json`, #207). Crew reads it too, for Jev in the durable and Claude Code engines (#205): crew's process keeps it, and crew removes it from a Claude Code step's environment. A local job with no Jev key (this, or a TypeSafe login that `pi auth check` reports ready) and no allowed list warns at its first step that every command the gate cannot check will park it (#69). Tests never read your key or your Pi folder. |

### Set by crew

Do not set these by hand.

| Variable | Meaning |
| --- | --- |
| `CREW_ROLE` | The role of the step. The permission gate blocks outbound commands when it is set. |
| `CREW_ALLOWED_COMMANDS` | JSON list of the product's commands (`product-pack.yml` `commands`) and the job's test command, which the gate allows without Jev. CI jobs, and local jobs in a sandbox with no network (`network: none`) or with `runTests` on (#69). Never board or fix jobs without a sandbox. The gate also allows an entry followed by plain words. Crew removes any value inherited from its own environment. |
| `CREW_GRANTED_COMMANDS` | JSON list of the one-time grants from `crew approve` on a parked job (#101), for that one step, for any job that is not CI, then the job's repo script commands (`repoScriptCommands`, #176) where the job has an allowed list; with those, the Pi engine also sets `npm_config_script_shell` to `sh` (on Windows `ComSpec`, else `cmd.exe`), over any `script-shell` in a `.npmrc`; so does the durable engine for its commands (#206). The gate allows only the exact command, trimmed: no extra words. Needs northernaut-pi ab2a368 or later; an older gate ignores it: the granted command is refused again, and that step goes on without it (it does not park the job again). Crew removes any value inherited from its own environment. |
| `CREW_TIER2_GLOBS` | JSON list of every Tier 2 glob crew's checks use for the job (#145, #159): the always paths, the job's `risk-map.yml` from its start (or the built-in list), then the [Tier 2 paths in the settings](#tier-2-paths-in-the-settings) for the job's folder and the global ones. The gate adds them to its own Tier 2 list. At most 100, each at most 200 characters. Needs northernaut-pi ab2a368 or later. Crew removes any value inherited from its own environment. |
| `CREW_TIER2_EXCLUDE` | JSON list of the built-in entries the settings leave out (`tier2Exclude`, #143), only for a job that saw no `risk-map.yml` at its start. Not set when the list is empty. Needs northernaut-pi c07c3f6 or later; an older gate ignores it and still refuses those files. Crew removes any value inherited from its own environment (on Windows, in any letter case). |
| `CREW_TIER2_OFF` | `1` for a job that started with the Tier 2 gate row off, or in headless mode (`tier2Off`, ADR 0036): the gate then keeps only `CREW_TIER2_GLOBS` as Tier 2, with no `risk-map.yml` entries, no built-in list and no always paths. Needs northernaut-pi ADR 0009; an older gate ignores it and stays stricter. Set only by crew, never from your shell. |
| `CREW_GATE_LOG` | The job's gate log, `<crew home>/jobs/<job id>/gate.log`: an absolute path in the crew home, never in the worktree, which the gate refuses to every step as crew state. Crew creates it empty before each step; northernaut-pi c189c06 or later appends one JSON line per shell command (the rule id, the decision, the command cut to 120 characters) and stops at 1 MiB. On the durable and Claude Code engines crew writes the same line itself, from its own gate's decision. `crew stats` reads it. Set only by crew; a value in your own environment never reaches a step, and while it is set there crew takes your shell for a crew step ([Troubleshooting](troubleshooting.md#approve-and-resume)). |
| `CREW_COMMAND_RULES` | Your command rows for the step's gate (see [Command rows](#settingsjson)), as JSON. Set only by crew, from `settings.json`; a value in your own environment never reaches a step, and while it is set there crew takes your shell for a crew step ([Troubleshooting](troubleshooting.md#approve-and-resume)). |
| `CREW_PANEL_RUN` | `1` in a command the panel starts (#116). `crew run` and `crew resume` then end when the job is done, and the panel's own timer waits for the auto merge (`watchAutoMerges`, every 15 seconds), so the wait never blocks a new job in the folder. |
| `CREW_SANDBOX`, `CREW_SANDBOX_ROOT` | Sandbox jobs only. The container, and the host folder that it mounts. |
| `GIT_CONFIG_COUNT` | Crew adds `core.fsmonitor=false` to it when it runs `gh`, and keeps any entries that are already set. |
| `GIT_CONFIG_PARAMETERS`, `GIT_TERMINAL_PROMPT`, `GCM_INTERACTIVE` | Every step, local or CI (#211): `'credential.helper=' 'core.askPass=' 'http.extraHeader='` (an empty helper list, no askpass and no generic extra header, which beat every git config file), `0` and `never`, so a step's `git` runs no credential helper or askpass of yours and shows no terminal prompt (`GIT_ASKPASS` and `SSH_ASKPASS` are dropped too, #209). Crew drops your own values of these for steps (#209). Crew's own push, after the step, runs in crew's process and keeps your helper. |
| `CREW_CLAUDE_GATE_LOG`, `CREW_CLAUDE_ROOT`, `CREW_CLAUDE_PLUGIN`, `CREW_CLAUDE_SKILLS` | Claude Code steps only (#172, #195): where the gate's hook writes its log line for each tool call, the project folder, crew's skills plugin (with the copies of your allowlisted skills), and the skills the Skill tool may load, all `crew-roles:<name>`. Crew drops any value of these from its own environment. |
| `CREW_JEV_CHANNEL`, `CREW_JEV_TOKEN` | Claude Code steps with Jev only (#205): the step's Jev broker in crew's process (a Unix socket in the step's folder, or a Windows named pipe `\\.\pipe\crew-jev-<random>`), and its random token for this step. The hook sends a command and the token there and gets Jev's rating back. They are never the key. Crew removes any value inherited from its own environment, for every engine. |
| `CLAUDE_CONFIG_DIR` | Claude Code steps only: `<CREW_HOME>/claude`. Crew drops every other `CLAUDE_*` variable of its own environment for these steps (it keeps `CLAUDE_CODE_GIT_BASH_PATH`, which Claude Code needs on Windows), and every `ANTHROPIC_*` but `ANTHROPIC_API_KEY`, and sets the ones in [Claude Code engine](#claude-code-engine). |

## Claude Code engine

`engine: "claude"` in `settings.json` (the panel's **Agent engine**), `crew run --engine claude`, or `CREW_ENGINE=claude` (#172, #195, ADR 0021) runs the steps whose model is `anthropic/*` on Claude Code (`claude -p`), and every other model on Pi, with Pi's gate, as before. Local and board jobs only, on the `crew` profile. A job saves the engine it started with (`engine`), and keeps it for every later step.

**Set up once.** Install Claude Code, then log in with crew's own config folder: `CLAUDE_CONFIG_DIR=<CREW_HOME>/claude claude` (default `~/.crew/claude`), then `/login`. On Windows, `set CLAUDE_CONFIG_DIR=...` first. The panel's System tab shows Claude Code's version, whether that folder has a login (on macOS the Keychain holds it, so crew cannot check), whether the gate rules in your northernaut-pi checkout (`CREW_PI_REPO`) are ab2a368 or later, and the plugin folders in `claude.pluginDirs` by name. A step with no login fails with this instruction. `ANTHROPIC_API_KEY` counts as a login.

**What a step gets.**

- Only its role's tools: `read` is Read, Glob and Grep; `grep` is Grep; `find` and `ls` are Glob; `bash`, `edit` and `write` are Bash, Edit and Write. Plus Skill, for crew's skills (northernaut-pi's `skills/` without `release`, as `crew-roles:<name>`) and the copies of your allowlisted `claude.skills` (as `crew-roles:<plugin>__<skill>`). Never Agent, WebFetch, WebSearch, Config, PowerShell or an MCP tool. Arc's tools are left out: there is no MCP. The step's output then ends with the line "Claude Code steps have no Arc tools; left out: ..." with their names, so a UI step's reader knows Arc was not there.
- No user, project or local settings, no MCP servers (`--restricted`, `--strict-mcp-config`), and crew's own config folder, not `~/.claude`. Crew never reads your `enabledPlugins` and passes no folder of yours: one `--plugin-dir`, crew's own, and no `--add-dir` (#195). Your allowlisted skills are copies in that plugin: crew copies only the skill folders `claude.skills` names, regular files and folders only (read without following a link; no symbolic or hard link, executable, device, `hooks`, `bin`, `.claude-plugin`, `plugin.json`, `hooks.json`, `.mcp.json`, `.lsp.json`, `node_modules` or login file; at most 200 entries and 1 MB), checks the copy, and deletes it when the step ends. So none of a plugin's hooks, MCP or LSP servers or programs ever run, and nothing of yours runs outside the gate. The gate reads only the project and crew's plugin, never your folders or `~/.claude`.
- Crew's permission gate as a PreToolUse hook on every tool call, from a copy crew takes at the step's start into `<CREW_HOME>/claude-steps/<session>/gate/`. It blocks on any failure (`onFailure: "block"`). Crew watches the stream (`--include-hook-events`) and kills the step at the first tool that ran without the hook's answer, and a step whose stream has a tool call the hook did not log fails. Skills cannot run shell inline (`disableSkillShellExecution`), and a step is refused when a skill (crew's or yours, checked in the copy) has a front-matter key beyond `name`, `description`, `license`, `version`, `when_to_use`, `argument-hint`, `metadata` (indented `key: text` lines) and `allowed-tools` (within the step's own tools), text Claude Code would run as shell (a ```` ```! ```` block, or `` !`cmd` `` at a line's start or after a space), or YAML crew does not read, or when a skills folder is inside the project. A copy's `name` is set to its folder's. Every gate log line keeps a digest of the input it decided on; an allowed call whose input in the stream, parsed as 2.1.319 parses it (string booleans and numbers, Edit's `replace_all` default; path keys left out, since the gate decides on the resolved path), differs refuses the step's result. The step stops when its `init` event lists a plugin or skill crew did not load (crew's plugin, the built-ins agents-md, privacy and sec-default, and 2.1.319's `doctor` skill are expected), or when any hook but crew's `PreToolUse` hook runs. The gate is the durable engine's, and it asks Jev as the Pi gate does (#205, ADR 0022): a command its rules leave unchecked goes to Jev through a broker in crew's process, and runs when Jev rates it below 30%. Every other rule comes first and never reaches Jev. Jev's key (`TYPESAFE_API_KEY`, else Pi's login through `pi auth print-api-key --provider typesafe`) stays in crew's process: the step gets only the broker's channel and token. With no key, or no answer from Jev, the command is refused and can park the job (#101); with no key, the step's output ends with "Jev is not available to Claude Code steps: <reason>". The gate log records Jev's rating for each command it was asked about. The panel's System tab shows where Jev comes from.
- A budget: `--max-budget-usd` is what the job's cost cap and crew's spending cap leave. A step that is killed or ends with no result reports no cost: crew counts its whole budget, so repeated resumes cannot spend more than is left.
- The thinking level as `--effort` (`:low` to `:max`); `:off` and `:minimal` are refused.

A `product-pack.yml` command (or a grant) with a `$` expansion or a brace group cannot run in a Claude Code step: the nested-agent check refuses that shell syntax, because crew cannot check it for a hidden `claude` or `pi`.

**Refused.** `--ci`, `crew-plain`, a job with a `sandbox`, `crew improve`, and a step while `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX` or `CLAUDE_CODE_USE_FOUNDRY` is set: phase 1 runs on Anthropic's own service only.

**Less setup per step.** Claude Code loads about 380 000 tokens of its own setup per run even under `--restricted` (phase 0). Each step sets `disableBundledSkills`, turns off the built-in plugins it does not need, passes `--exclude-dynamic-system-prompt-sections`, and sets `CLAUDE_CODE_DISABLE_BUNDLED_SKILLS`, `CLAUDE_CODE_DISABLE_CLAUDE_API_SKILL`, `CLAUDE_CODE_DISABLE_CLAUDE_CODE_SKILL`, `CLAUDE_CODE_DISABLE_WORKFLOWS`, `CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS`, `CLAUDE_CODE_DISABLE_EXPLORE_PLAN_AGENTS`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY`, `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS`, `CLAUDE_CODE_DISABLE_CRON`, `CLAUDE_CODE_DISABLE_ADVISOR_TOOL`, `CLAUDE_CODE_DISABLE_ARTIFACT`, `CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, `DISABLE_AUTOUPDATER` and `CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR`. `--disable-slash-commands` is not used: it also removes the plugin's skills. Measure the cost of a real step before you use this engine for real jobs.

## product-pack.yml

An optional file in the root of the repo. Crew reads it once, when a job starts, from the main checkout. CI uses all of it. A local job uses only its `commands`, as the gate's allowed list, and only in a sandbox with no network or with `runTests` on.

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

Crew itself reads only `tier2:`. These paths are always Tier 2: `risk-map.yml`, `.pi/**` and `**/product-pack.yml`. They are the permission gate's own list (#144). So crew's checks catch every path that the gate refuses. Crew adds Claude Code's config files to them, for every engine (#193): `.claude/**`, `**/.claude/**`, `.mcp.json`, `**/.mcp.json`, `CLAUDE.md`, `**/CLAUDE.md`, `CLAUDE.local.md` and `**/CLAUDE.local.md`. A hook in `.claude/settings.json`, an agent, an MCP server or a `CLAUDE.md` runs or steers code on the machine of whoever opens the repo in Claude Code, and a pushed PR carries it. The gate gets them in `CREW_TIER2_GLOBS`, so it refuses them too; northernaut-pi does not list them itself yet. They are never removable either. You can add more paths in the [settings](#tier-2-paths-in-the-settings); they add to the list, also in a repo with no `risk-map.yml`.

With no file, crew uses these defaults, and the paths in the settings come on top: `risk-map.yml`, `.env*`, `**/.env*`, `.pi/**`, `.github/**`, `package.json`, `**/package.json`, `.npmrc`, `**/.npmrc`, `migrations/**`, `supabase/migrations/**`, `**/auth/**`, `**/payments/**`, `**/billing/**`, `**/product-pack.yml`. They are the gate's defaults. A test compares both lists with the gate's copy in `tests/fixtures/gate-rules.ts`.

Glob rules: `*` matches inside one folder, `**` matches across folders, `?` matches one character. Letter case does not matter.

## Other files in the repo

| File | Meaning |
| --- | --- |
| `.githooks/pre-push` | The repo's hook. It blocks a direct push to `main` or `master`. `ALLOW_MAIN_PUSH=1` lets one through. |
| `.node-version` | The Node version for CI. |

## Files on disk

All paths are under `CREW_HOME` (default `~/.crew`).

```
~/.crew/
  settings.json            your settings, mode 0600
  push-urls.json           per folder, the push URL crew last pushed to (#80)
  checkout-locks/          one lock per checkout while a job starts in it (review minor)
  decisions.jsonl          your earlier answers per folder, and the judge's grants (#208, #180), one JSON line each, appended, mode 0600
  calls.jsonl              the calls that can wait, for the summary (#182), the newest 1000 kept, mode 0600
  jobs/<job>.json          the logbook, one file for each job
  worktrees/crew-<job>/    board job worktrees
  board-pass-<folder>-<hash>.lock  held during one board pass in that repo
  board-claim.lock         held for seconds while a job for an issue or a PR fix starts
  improve/<run>.json       improve run records
  bench/<run>.json         crew bench run records (#178), mode 0600
  trials/                  improve trial worktrees and skill copies, kept for inspection; crew bench's worktrees, removed after each job
  panel/
    token                  the panel's access token, mode 0600
    runs/<run>.json        a record for each panel action
    runs/<run>.log         the output of each panel action, mode 0600
```

`decisions.jsonl` has one JSON line for each decision: `repo` (the job's main checkout as git's top level, real path, lower case on Windows and macOS; a line written before is keyed so when read), `command` (exact, trimmed), `decision` (`granted` or `rejected`), `by` (`person`, `judge` or `precedent`), `job` and `time`. A job's end adds `{ job, outcome, time }` (`merged` when it is done, `rejected` when it is cancelled, `reverted` when it is marked so), and a **Remove** adds `{ repo, command, removed: true, time }`. Crew only appends to it; a broken line is skipped. Only your lines are precedents. Crew never writes a command with a secret in it, a person-only crew command, or one with a character you cannot see. It is crew's state: the gate keeps every step out of it.

A job file's `events` (#177, ADR 0025) lists each stop for a person and each answer of a person (`{ time, kind: "stop" | "person", cause, act? }`, at most 200): `crew stats` and the panel's **Outcomes** count person touches from it. A job saved before has none, and its touches are unknown.

Crew does not delete `trials/`; you can delete it by hand when nothing runs. In `panel/runs/`, finished runs beyond the newest 200, or older than 30 days, are deleted when a run starts (#45).
