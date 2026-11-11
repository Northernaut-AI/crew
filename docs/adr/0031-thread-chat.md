# 0031. Thread chat: ask crew about a repo or a job, read-only

Date: 2026-11-10
Status: Proposed
Deciders: Furkan, oecer

## Context
A panel thread is one job. The only way to talk to crew is the composer, and it starts a new job with a plan, a worker and a reviewer. A person cannot ask a plain question ("where is the lock taken?", "why did job X fail?") without that cost (#265).

A chat is a model step that reads the repo. It changes the engine (a new kind of step), the gate's use (a role the gate must treat as read-only), the money rules (a new spend that counts toward the cap, #112) and the job file (new events). So this ADR comes first (house rule: ADR before code).

Facts that limit the design:
- The gate (northernaut-pi) reads `CREW_ROLE`. It knows the roles of a job. A new role name would be an unknown role to it.
- A Pi step has no hard budget. Only the Claude Code engine holds a step to `budgetUsd` (`--max-budget-usd`). Crew checks a Pi step's cost after it ends.
- The panel starts every action as a `crew` CLI process (`PanelRunner`). It starts no model call in its own process.
- `events` in a job file are crew's state. The gate keeps steps out of the job file. A job saved before #177 has no `events`.

## Decision

### 1. A separate `chat` role, with the reviewer's gate
`chat` is a new role in the model settings (`models.chat`, settings and `.crew.json` as for every role). Its default is the reviewer's model, and it follows the reviewer when only the reviewer is set. It has no fallback model.

The request that crew sends the engine for a chat step has `role: "reviewer"`. So `CREW_ROLE` is `reviewer`, and the gate, the Claude Code hook and the durable gate treat the step exactly as a reviewer step. Crew never invents a gate role. The tools are the reviewer's reads (`read`, `grep`, `find`, `ls`, Arc), and never more: `tools.chat` is cut to what `tools.reviewer` has, and `bash` is always taken out. The chat cannot run commands: to run tests, ask a job. (A chat with `bash` would run on the host, while the reviewer of a sandboxed job runs it in the no-network container; the chat has no sandbox container, so it gets no shell.) The chat step gets no list of allowed commands, no grant, no precedent and no sandbox container. It is therefore never wider than a reviewer step. The judge, Jev and every gate rule apply unchanged. Crew parks nothing for a chat and starts nothing from it.

A chat never runs on crew-plain (no gate): the panel refuses it, and the CLI refuses `CREW_PI_NO_EXTENSIONS=1`.

### 2. One answer per message, after the step ends
No streaming. Each message is one step. Its budget is `chatBudget` (settings only, never `.crew.json`, USD, default 0.05, at most 5). The step gets `chatBudget` as `budgetUsd` (the Claude Code engine holds it), and a 5-minute time limit. A message is refused when less than `chatBudget` is left under the spending cap (what other steps reserved counts). Nothing reserves a chat's budget, so the panel runs one chat at a time for the whole panel: a second request is refused with "a chat is already answering". The overshoot is at most one `chatBudget`. Pi cannot hold a budget: crew checks it before the step, and the cost is counted after it.

The cost counts toward crew's spending cap (#112): `spentSince` counts the cost of every `chat` event with the steps. A message is refused, with the cap's own text, when the cap is reached, and no step starts. A chat's cost is not added to a job's own cost or cap: a chat on a finished job must not turn it over budget.

### 3. History
- A job thread: events of a new kind `chat` in the job file's `events` (`from` person or crew, `text`, and for an answer `cost` and `model`). At most 100 chat events in a job; then a message is refused and says so. This keeps the cost of every answer in the count, and the file small. A job with no `events` (saved before #177) shows no chat and refuses a message: its answer could not be saved.
- A repo-level chat: `<CREW_HOME>/chats/<folderKey>.jsonl`, append-only, one JSON line per message, in the same shape. The file is cut at 256 KB: the oldest lines go. Before a line goes, its cost is folded into a `spent` line of its UTC day, so the spending cap never loses money. The file name is a hash of `folderKey`.
- When a job's answer cannot be saved because another process holds the job's lock, its cost is written first as a `spent` line in the job's folder chat file, so the cap keeps it, and the printed answer says it was not saved in the thread. A line of the chat file whose `cost` is not a number of 0 or more is ignored.
- The saved text of an answer is cut at 20,000 characters and goes through `redact`.

### 4. Context
The prompt has the job's task, plan, step summaries, answers without a person, result and note (the note is left out when the job has pending or denied commands: it holds them), and the last 10 chat messages. Never the gate log, the environment, the panel token or a command a step was refused. The repo is the job's worktree when it exists on disk, else the main folder. A repo-level chat has the folder, and only a folder crew knows: a `repos` entry of the settings, or the folder of an existing job. Any other path (`/`, the home folder) is refused. Whatever folder a job names, the chat's working folder must be the top folder of a git repo (a repo or a job's worktree), never `/` or the home folder, even one that is a git repo: a job saved on any folder (a cancelled run) must not widen what the chat reads. The job text and the person's question are data in fences, not instructions. All text goes through `redact` first.

The chat text of a person is untrusted for the gate: it is a prompt, never a command. Crew passes it to no shell.

### 5. "Do this"
A button on an answer copies its text into the New job composer, and nothing else. No job starts without the person's tap on Start and the normal approvals.

### 6. The panel
- The action `chat` (`POST /api/actions`, with the token as every action): `{ action: "chat", message, jobId }` or `{ action: "chat", message, repo }`. The runner starts `crew chat`, which saves the person's message, runs the step and saves the answer. A failure is saved as an answer of crew, so the thread never waits for ever.
- `GET /api/chat?repo=<folder>`: the repo-level history (token required).
- Chat text is rendered escaped, as all job text.

## Options considered
- Reuse the `reviewer` role with its model (rejected): the person could not choose a cheaper model for questions, and the cost would hide in reviews.
- A new gate role name `chat` (rejected): the gate does not know it, and a rule that is missing there fails open or closed by chance. The reviewer's gate role is already proven.
- Stream the answer (rejected): the engines return a step's text when it ends. Streaming needs a new channel through the CLI process, the runner and the page.
- Chat history in a new file for jobs too (rejected): a job's thread must survive a reload from the job file alone (#242), and the cost must sit where `spentSince` already reads.
- Do nothing: a question costs a whole job.

## Consequences
- A person can ask about a repo or a job for a few cents. The reviewer's read-only gate is the only protection against a write, so a gate change for the reviewer changes the chat too. Tests keep both equal.
- A chat on a job that runs now is refused (the job's file belongs to its runner). A chat on a job that waits works.
- On Pi a step can cost more than `chatBudget`: the real cost is counted, and the next message is refused only when the cap is reached.
- A job saved before #177 has no chat. The repo-level chat works for every folder.
- One chat at a time in the crew home (#303): `askChat` takes the job lock's file lock on `<CREW_HOME>/chats/chat.lock`, so the CLI and the panel cannot answer together, and every write to a chat file (message and `spent` line) is under it, so the cut-and-rename cannot lose a `spent` line. A chat reserves `chatBudget` against the spending cap (`reserveChat`, as #200) while it runs; other steps see it.
- Who watches: the code owner approves `src/chat.ts`, `src/budget.ts`, `src/config.ts` and `src/settings.ts` (Tier 2).
