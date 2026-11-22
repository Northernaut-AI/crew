# Panel HTTP API

The web page uses this API. You can call it from a script. All bodies are JSON. The default address is `http://127.0.0.1:4317`.

## Access rules

| Request | Rule |
| --- | --- |
| Static files and `/docs` | No token. Only `GET` and `HEAD`. |
| `GET /api/...` | Header `x-panel-token`. |
| `GET /api/events` | The header, or `?token=`, because `EventSource` cannot set headers. |
| `POST /api/...` | Header `x-panel-token` only. If the request has an `Origin` header, its host must equal the `Host` header. |
| Any other method | 405. |

```
curl -H "x-panel-token: $(cat ~/.crew/panel/token)" http://127.0.0.1:4317/api/jobs
```

## Status codes

| Code | Meaning |
| --- | --- |
| 200 | Good. |
| 202 | Action started. |
| 400 | Bad body, bad job id, or the action is not allowed. |
| 401 | Token missing or wrong. |
| 403 | The request came from another origin. |
| 404 | Not found. |
| 405 | Method not allowed. |
| 409 | `busy`: another action is running for this job or for the board. |
| 500 | Server error. |
| 502 | Git could not list the branches on origin. |

Errors have the body `{ "error": "<message>" }`.

## Read endpoints

| Path | Query | Answer |
| --- | --- | --- |
| `GET /api/config` | | `{ host, allowPlain, profiles, repos }` |
| `GET /api/jobs` | `status`, `repo`, `q`, `issue`, `profile` | List of jobs, newest first. A job you cleared from the list has `archived: true` (#228). |
| `GET /api/jobs/<job>` | | One job |
| `GET /api/jobs/<job>/branches` | | `{ branches }`: origin's branches, `main` first, without the job's own branch |
| `GET /api/log` | `jobId`, `role`, `repo`, `limit` | All steps as one list, oldest first. `limit`: default 200, at most 1000. |
| `GET /api/running` | | Steps with status `running`, with `elapsedMs` |
| `GET /api/improve` | | Improve runs, newest first |
| `GET /api/board` | `repo` (absolute path), `fresh=1` skips the 30 second cache | `{ lock, worktrees, lists, jobs, github }`. `lists`: this folder's list runs, newest first, each with `driver`, the pid of the process that drives it now. `jobs`: this folder's jobs. `github`: `{ slug, url, issues, prs, methods }`, or `{ error }` when it cannot be read (still status 200). Each PR has `ci`, `sha`, `blockers`, the reasons it cannot merge, and `conflicted`: it has conflicts with its base or is behind it, so **Fix conflicts** can help (#94). |
| `GET /api/health` | | `{ checks }`: the System checks alone (cached 30 seconds), for the Jobs tab's line about failed checks (#228) |
| `GET /api/chat` | `repo` (absolute path without `..`; 400 otherwise) | `{ messages }`: the folder's chat, oldest first (#265, ADR 0031). A job's chat is in its `events`: `GET /api/jobs/<id>`. |
| `GET /api/bench` | | `{ jobs, estimateUsd, capUsd, testsOnHost }`: what `crew bench` would replay by default (the job ids), what they cost, the bench's cap, and the jobs whose tests run on this machine (#228) |
| `GET /api/system` | | `{ checks, sessions, skills, branches, metrics }`. `metrics`: the outcome metrics of the last 30 days (#177), as `crew stats --json` has them under `outcomes`: `{ days, from, all, byFolder, jobs }`. |
| `GET /api/settings` | `repo` (the Risk map's scope) and `models` (the models' scope), each optional, an absolute path without `..`; 400 otherwise | `{ settings, defaults, spend, riskMap, modelsEntry, modelChoices, modelsError, gateProven, proofEngine }`. `gateProven`: the skips' default, crew's proof of the gate on the engine new jobs start on (ADR 0024). `proofEngine`: that engine (`pi`, `durable` or `claude`), so the page names the proof it needs: crew's live hook check on Claude Code, the gate package in Pi's settings on Pi. `gateProofs`: `{ pi, durable, claude }`, the proof on each engine: New job and Settings show the skips for the engine you select, and send both skips as shown when it is not the default one. `modelsEntry`: the `repos` entry of the `models` folder, matched as crew matches keys (#82: trailing slash, and on Windows `/` and letter case), `{}` with none. `spend`: `{ capUsd, window, since, spentUsd }`, the spending cap for all jobs and the spend in its window (`capUsd` absent with no cap, `since` absent for `total`). `modelChoices` comes from `pi --list-models`. `modelsError` is there when Pi lists none. `riskMap`: `{ defaults, always, sources, excluded, own }` for all folders, or for `repo`. `excluded`: the built-in entries left out, `{ global, folder }` (#143). `own`: the `repo` folder's entry, matched the same way (`{}` for all folders); the page reads a folder's paths and excludes only from it. `defaults` and `always` are the built-in lists. `sources` is the list that crew's checks use, as `{ glob, source }` where `source` is `always`, `risk-map.yml`, `folder`, `global` or `defaults`. For a `repo`, it reads only that folder's `risk-map.yml` `tier2:` globs. |
| `GET /api/house-rules` | `repo` (optional) | The house rules (#272, ADR 0030): `{ limit, order, global, override, effective: { source, text }, agents }`. With `repo`, the folder's own `override` (or `null`) and `agents`: `{ source, text, size }`, `{ source, absent: true }`, `{ source, problem }`, or `{ unknown: true }` for a folder crew has no job or settings for. Only `<known folder>/AGENTS.md` is read, at most 64 KiB, never through a link that leaves the folder. |
| `GET /api/claude-skills` | | Your Claude Code skills (#346, ADR 0038): `{ found: [{ name, source, description, pluginDir?, added, status: "ok" \| "refused", problem?, newer? }], allowlist: [{ name, status: "ok" \| "refused" \| "missing", problem? }] }`. `found` is what crew finds read-only in `~/.claude/skills` and in the plugins `~/.claude/plugins/installed_plugins.json` names; `status` is the dry run of the allowlist plus that entry (`problem` says why not). `newer` is the plugin's `installPath` when the saved path of that plugin is another folder. Reads no other file in `~/.claude`. |
| `GET /api/decisions` | | `{ precedents }`: your earlier answers in every folder (#180), each `{ repo, command, decision, by, job, time, outcome? }`, the newest answer per folder and command. |
| `GET /api/summary` | | `{ minutes, summaries, next?, held }`: the summaries of the calls that can wait that are due, newest first (`{ from, to, calls }`), when the next one is, and the jobs whose push approval waits for it (#182). `minutes` 0: none. |
| `GET /api/folders` | `path` (optional; default the browse root) | `{ path, root, kind, parent, entries, more }`. `kind` says if `path` itself is a repo. Folder names only, inside the browse root (the user's home). 400 for a path outside it. |
| `GET /api/runs` | | Panel runs, newest first |
| `GET /api/runs/<run>` | | `{ run, log }`. The log has secrets hidden, and only its last 200,000 characters. |
| `GET /api/events` | `token` | Event stream, see below |

### Job view

A job from the API is the [job file](how-it-works.md#the-job-file), plus these computed fields:

| Field | Meaning |
| --- | --- |
| `next` | `approve`, `resume`, `reject`, `watch` or `none` |
| `profile` | `crew` or `crew-plain`, if the panel started an action for this job |
| `liveRun` | Running statuses only: the id of the live panel run that may drive this job |
| `archived` | `true` when you cleared the job from the Jobs tab (`POST /api/archive`, #228); absent otherwise |

## Event stream

`GET /api/events` sends one event when a watched folder changes. The server waits 100 ms and sends one event for each burst.

```
event: change
data: {"kind":"jobs"}
```

`kind` is `jobs`, `improve` or `runs`. A `: ping` comment arrives every 25 seconds.

## Change the settings

```
POST /api/settings
```

The answer is `200` with `{ "settings": <the new settings>, "excluded": { "global", "folder" } }`: `excluded` is the built-in entries left out for the scope of `repo` (or all folders), as `riskMap.excluded` (#143), built from the saved settings alone: a `risk-map.yml` that cannot be read never turns a saved change into a `400` (#167). `dropped` lists the orphan halves a put back for all folders took out of folder lists, as `[{ "folder", "entries" }]` (empty otherwise; #167). `rowNotes` is a list of sentences, one for each folder whose own command or outside rows have the id of an All folders row and so replace it there (empty when the save sent no rows, or none replaces another; #313). A refused save is `400` with `{ "error" }`, and it changes nothing. See [settings.json](configuration.md#settingsjson).

| Field | Rule |
| --- | --- |
| `skipPlanApproval`, `skipPushApproval`, `autoApprove`, `fileIssues` | `true` or `false`. Optional. Saving a skip drops the old `autoApprove` from the file. |
| `skipPlan`, `skipReview` | `true` or `false`. Optional. The global default for a job that runs no planner step, or no reviewer step (ADR 0045). Not for one folder. |
| `pickSkips` | `true` or `false`. Optional. The global default for **Let the AI decide**: the model picker decides each new job's plan and review skips (ADR 0046). Not for one folder. |
| `models` | Object of role to model name, or to `{ "model", "fallback" }` (#117). Replaces the models of its scope. Empty clears them. A fallback equal to its model is refused. |
| `tier2Paths` | List of globs. Replaces the Tier 2 globs of its scope. Empty clears them. Each glob is trimmed, at most 200 characters, with no control character, not starting with `/` or `!` and with no `..` segment. At most 100. |
| `tier2Exclude` | List of built-in Tier 2 entries to leave out (#143). Replaces the list of its scope. Empty clears it. Only exact entries of the built-in list, never `risk-map.yml`, `.pi/**` or `**/product-pack.yml`, and never half of `package.json` / `**/package.json` or `.env*` / `**/.env*` or `.npmrc` / `**/.npmrc`, also with the other list. |
| `spendCapUsd` | A number above 0, at most 5000, or `null` to remove the cap and its window. Always for all folders, also with `repo`. |
| `jobCostCapUsd` | A number above 0, at most 50, `"unlimited"` (#396, only with `spendCapUsd`), or `null` to remove it (the built-in $5 again). The default cost cap of a new job. Always for all folders, also with `repo`. |
| `spendWindow` | `day`, `month` or `total`. Only with a cap. |
| `autoAnswer` | `true` or `false` (#208): for all folders, or with `repo` that folder's own value. |
| `summaryMinutes` | A whole number from 0 to 1440 (#182). |
| `engine` | `pi` or `claude` (#195). Global only. `pi` removes the key from `settings.json`. `claude` is refused here: use `POST /api/claude-skills` (ADR 0038). |
| `repo` | Absolute path, no `..`. The folder that `models`, `tier2Paths`, `tier2Exclude` or `autoAnswer` is for. It needs one of them. Without it, they are for all folders. A save for one of them keeps the other one of the folder. |

Crew refuses a field that it does not know, a role that it does not know, a model name that is not safe, and a fallback equal to its own model.

## Start an action

```
POST /api/actions
```

The answer is `202` with `{ "run": <run record> }`. The body has at most 16 KB.

Every body needs `action`. Crew refuses a field that it does not know.

| Field | Values |
| --- | --- |
| `action` | `run`, `approve`, `reject`, `delete`, `resume`, `log`, `board`, `improve`, `issues`, `merge`, `pr-ready`, `fix-pr`, `list`, `bench`, `chat` |
| `profile` | `crew` or `crew-plain`. See [Profiles](panel.md#profiles). Optional. For `run` and `board`, the default is `crew`, and `crew-plain` needs `--allow-plain`. `board` and `list` refuse `crew-plain`. A job keeps its own profile, and another value here is refused. |

### Fields for each action

| Action | Fields | CLI command |
| --- | --- | --- |
| `run` | `task` or `issue`, `repo`, and optional `ci`, `confirmPr`, `runHooks`, `noIssues`, `fileIssues`, `autoApprove`, `skipPlanApproval`, `skipPushApproval`, `skipPlan`, `skipReview`, `skipMergeApproval`, `models`, `costCap`, `engine` | `crew run [--ci] <task> --repo <repo> [flags]` |
| `issues` | `jobId` | `crew issues <job> --file` |
| `approve` | `jobId`, `base` (optional), `once` (optional, a parked job: only this job, #180) | `crew approve <job> [--base <base>] [--once]` |
| `merge` | `repo`, `pr`, `sha`, `method` (optional) | `crew merge --repo <repo> --pr <n> --sha <commit> [--method <m>]`. Not with `crew-plain`. |
| `pr-ready` | `repo`, `pr` | `crew pr-ready --repo <repo> --pr <n>`. Not with `crew-plain`. |
| `fix-pr` | `repo`, `pr`, `sha` (optional), `reviews` or `conflicts` (optional, `true` or `false`, not both) | `crew fix-pr --repo <repo> --pr <n> [--reviews \| --conflicts] [--sha <commit>]`. Not with `crew-plain`: a check log, a review comment and a PR's conflicting files are text that others write. |
| `reject` | `jobId`, `reason` (optional) | `crew reject <job> [<reason>]` |
| `delete` | `jobId` | `crew delete <job>`. Only for `done`, `cancelled`, `proposal`, `ready`, `failed` or `over_budget`. |
| `resume` | `jobId`, `costCap` (optional) | `crew resume <job> [--cost-cap <usd>]` |
| `log` | `jobId`, `role` (optional) | `crew log <job> [<role>]` |
| `improve` | `jobId` | `crew improve <job>` |
| `bench` | `jobs` (1 to 50 job ids: the ones the Run benchmark sheet showed, #228) | `crew bench --jobs <ids> --yes`. One at a time. Not with `crew-plain`. |
| `chat` | `message` (1 to 2,000 characters) and `jobId` or `repo`, not both (#265) | `crew chat <job> -- <message>` or `crew chat --repo <repo> -- <message>`. One chat at a time in the whole panel (`busy: a chat is already answering`). Not with `crew-plain`. |
| `board` | `repo`, `max` (optional), `dryRun` (optional). Or `repo` and `issueNumber`, one issue, with `skipPlanApproval` and `skipPushApproval` (optional, `true` or `false`) for that one job, and with a skip `seen` (the issue's `updatedAt` as the page showed it) (#123). The two skips and `seen` are refused without `issueNumber`. | `crew board --repo <repo> --max <n> [--dry-run]`, or `crew board --repo <repo> --issue <n> [--skip-plan-approval] [--skip-push-approval] [--seen <n>=<time>]` |
| `list` | `repo` and `issues` (1 to 20 issue numbers, in order, none twice): a new list run. Or `listRun` (a run id) and `listDo` (optional: `resume`, `skip`, `cancel` or `dismiss`). Both take `seen` (optional): issue number to GitHub's `updatedAt` as the page showed it (UTC). | `crew board --repo <repo> --issues <n,...> [--seen <n>=<time>,...]`, or `crew board --list <run> [--skip \| --cancel \| --dismiss] [--seen ...]`. Not with `crew-plain`. See [List runs](board.md#list-runs). |

### POST /api/archive

`{ "ids": [<job id>, ...], "archived": true }` hides jobs from the Jobs tab; `"archived": false` shows them again, and `{ "all": true, "archived": false }` shows every one (#228). At most 2000 ids; the body may be up to 49 KB (the other POST routes take 16 KB). Only a job whose `next` is `none`, or a `failed` or `over_budget` job, can be archived; a job that waits on a decision, an unknown job or a bad body is a 400. Ids whose job file is gone are dropped at each write. A broken `archived.json` hides no job and adds the failed check `archive` (**Cleared jobs list**) to `GET /api/health` and `GET /api/system`. The answer is `{ archived }`, every archived id. The panel keeps the list in `<CREW_HOME>/panel/archived.json` and never changes a job file.

### POST /api/claude-skills

`{ "add": [<skill name>], "remove": [<skill name>], "update": [<plugin name>] }` (#346, ADR 0038), each key optional. The only route that writes `claude.*`; `/api/settings` still refuses `claude`. Send names only (`user:<skill>`, `<plugin>:<skill>`, a plugin's name): the server maps each to a folder from its own discovery, and a name it did not find, a path or any other key gives `400` with nothing saved. Crew applies `remove` and `update`, then tries each `add` in order on the whole next allowlist (`dryRunAllowlist`: the checks a step runs, with the tools every role has); an entry that fails is left out. Answers `200` `{ saved: [names added], skipped: [{ name, problem }] }`, or `400` `{ error }` when `remove` or `update` would leave an allowlist a step refuses (also when `settings.json` is broken). `update` moves a plugin's saved folder to the `installPath` `installed_plugins.json` names, after a dry run of every skill of that plugin.

### POST /api/house-rules/import

No body is read. The Import button (#272): crew reads `<home>/.claude/CLAUDE.md`, only for this call and never a path from the request, and answers `{ text, source }`. It saves nothing. `404` with no such file, `400` for a link that leaves `~/.claude`, a file that is not a regular file, or a text over 8,000 characters (it says by how much). Save the text with `POST /api/settings` and `houseRules`.

### POST /api/decisions

Body: `{ "repo": "<absolute folder>", "command": "<the exact command>" }`. A person's **Remove** of a precedent (#180): crew appends a removal to `decisions.jsonl`, and asks again next time. `200` with `{ "removed": true }`, `404` when the folder has no such precedent, `400` for a path that is not absolute or has `..`, or a command over 2000 characters. It needs the token and the same origin, as every POST.

### POST /api/globs

Body: `{ "globs": ["src/**", "/abs"] }`, at most 100 strings (400 otherwise). Answer: `{ problems }`: for each glob, in order, why it cannot be saved as a Tier 2 path, or `null`. The same rule as a save (`globProblem` in `src/settings.ts`). The Settings tab asks it as you type a path (#149). It changes nothing. It needs the token and the same origin, as every POST.

### Field rules

| Field | Rule |
| --- | --- |
| `jobId` | `^j\d{12}[a-z0-9]{4}$` |
| `task` | Text, at most 4000 characters, not starting with `-` |
| `repo` | Absolute path, at most 500 characters, no `..`, not starting with `-` |
| `reason` | Text, at most 500 characters, not starting with `-` |
| `base` | A safe branch name, at most 200 characters |
| `role` | `planner`, `reproducer`, `worker`, `reviewer` or `coach` |
| `max` | Integer from 1 to 4. Default 2. |
| `ci` | `true` or `false`. Only for `run`. |
| `confirmPr`, `runHooks` | `true` or `false`. Only for `run`, and they need `ci`. |
| `noIssues` | `true` or `false`. Only for `run`, and not with `ci`. |
| `fileIssues` | `true` or `false`. Only for `run`, and not with `noIssues`. |
| `skipPlanApproval`, `skipPushApproval` | `true` or `false`. Only for `run`, and not with `ci`. `true` is refused with `crew-plain`. Not set: the job follows the global setting. |
| `skipPlan`, `skipReview` | `true` or `false`. For `run`, not with `ci`, and for `board` with `issueNumber` (then with `seen`, as the approval skips). Not set: the job follows the global setting. Allowed with `crew-plain`: no approval goes. Sent as `--skip-plan` or `--no-skip-plan`, `--skip-review` or `--no-skip-review`. |
| `skipMergeApproval` | `true` or `false`. Only for `run`, and not with `ci`. `true` is refused with `crew-plain`. Not set: off. There is no setting for it (#267). |
| `autoApprove` | Both of the two above. A flag for one approval beats it. Same rules. |
| `models` | Object of role (`planner`, `reproducer`, `worker`, `reviewer`) to model name. Only for `run`. |
| `engine` | `pi` or `claude` (#195). Only for `run`, not with `ci`, and `claude` is refused with `crew-plain`. |
| `issue` | `owner/repo#N`. Only for `run`. It needs `ci`, and no `task`. |
| `pickMode` | `cost`, `moderate` or `best` (#381). Only for `run`, `resume`, `board` (a pass or `issueNumber`) and a new `list` run; refused for a `run` with `ci` and with `listRun`. Absent: each job takes the `pickMode` of `settings.json` when it starts. A `resume` with `pickMode` follows the `costCap` rule below: with a lock holder or a waiting job the panel adds `--cap-only`, so crew only saves the mode. |
| `pickSkips` | `true` or `false` (ADR 0046). Only for `run`, `board` (a pass or `issueNumber`) and a new `list` run; refused for a `run` with `ci`, with `crew-plain` and with `listRun`. Absent: the global setting. |
| `costCap` | Number above 0, at most 50, or the exact string `"unlimited"` (#396; it needs `spendCapUsd`). Only for `run` and `resume`. A `resume` with `costCap` is started even while another run drives the job, when a crew process holds the job's lock or the job waits for a person: the panel then adds `--cap-only`, so crew only saves the cap and never runs the job (#113). Otherwise the busy checks apply as for any resume. |

### Examples

Approve a plan:

```json
{ "action": "approve", "profile": "crew", "jobId": "j202611021906ab12" }
```

Accept a reviewed job, with a PR into `develop`:

```json
{ "action": "approve", "profile": "crew", "jobId": "j202611021906ab12", "base": "develop" }
```

Continue an over-budget job:

```json
{ "action": "resume", "profile": "crew", "jobId": "j202611021906ab12", "costCap": 10 }
```

### When an action is refused as busy

An action other than `log` and a dry-run `board` is refused with 409 if one of these is true:

- A live panel run holds the same job, or the board.
- A live `list` run starts a new list in the same folder, or acts on the same list run. A `list` cancel is never busy: it must reach a run that a process drives. A `list` record whose run file says `done` or `cancelled` is not busy, even while its process is still closing (#138).

Each busy check also closes every record whose process is gone, a cancel's too, so the Logs tab does not show it as running (#138).
- The job is in a running status, and a live `run` or `board` record may drive it.

A CLI run in a terminal is seen through the job's lock (#44): the job shows as running, with Reject and no Resume. A second run on that job, if started, fails at once because the lock is held.

## Run record

```json
{
  "id": "rmh3k2x9a1b2c",
  "action": "approve",
  "profile": "crew",
  "argv": ["approve", "j202611021906ab12"],
  "jobId": "j202611021906ab12",
  "pid": 12345,
  "startedAt": "2026-11-02T10:00:00.000Z",
  "endedAt": "2026-11-02T10:04:00.000Z",
  "exitCode": 0
}
```

`endedAt` and `exitCode` are missing while the run is live. `exitCode` is `null` when the process died with no code.

## Static routes

| Path | Answer |
| --- | --- |
| `/` | The panel page |
| `/app.js`, `/app.css`, `/render.js`, `/sw.js`, `/manifest.webmanifest`, `/icon.svg` | Page files |
| `/docs` | The handbook page |
| `/docs.js` | The handbook page script |
| `/docs/<chapter>.md` | One handbook chapter, from `docs/handbook/` |

The server does not serve anything outside these two folders.
