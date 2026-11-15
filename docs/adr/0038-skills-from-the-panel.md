# 0038. Add and import your Claude Code skills from the panel

Date: 2026-11-14
Status: Accepted
Deciders: Omer

## Context
`claude.skills`, `claude.pluginDirs` and `claude.skillDirs` (ADR 0021, #195) are hand-edited in `settings.json`. The panel refuses `claude`. An owner who has skills in Claude Code must find the plugin folder, a long versioned path such as `~/.claude/plugins/cache/<market>/<plugin>/<version>`, and type it. Two facts make this worse:

- A plugin update installs a new version folder and leaves the old one on disk. A saved `pluginDirs` path then goes stale and still exists.
- The System check `Claude Code skills` checked with all crew tools, but a step checks with its role's tools. A skill with `allowed-tools: Bash` was green there and refused every planner, coach and triager step.

The owner wants to find, search, add, remove and import skills in Settings. Crew must never save an entry that would stop Claude Code steps.

## Decision
The panel gets a Skills and plugins section in Settings. It has one new write path for `claude.*`, `POST /api/claude-skills`, and one read, `GET /api/claude-skills`.

- **Write path.** Only `POST /api/claude-skills`. It needs the panel token header and a same-origin request (the checks every panel POST has) and a click by the owner. A step cannot reach it: the gate refuses a step that reads the panel token or `settings.json`. `/api/settings` still refuses `claude`.
- **Names only.** The browser sends skill names (`add`, `remove`) and plugin names (`update`), never a folder. The server maps each name to a folder from its own discovery (`discoverClaudeSkills`). A name discovery did not find is refused, and a body with any other key is refused.
- **Discovery is read-only and narrow.** It reads `~/.claude/plugins/installed_plugins.json`, each `.claude-plugin/plugin.json` and each `skills/*/SKILL.md` (not over 1 MB). It never reads `~/.claude/settings.json`, `.credentials.json` or another file in `~/.claude`.
- **One check.** `dryRunAllowlist` runs crew's own checks (`checkClaudeSettings`, `allowedSkills`, `copyAllowedSkills`) on a whole allowlist, with the tools every role has (`Read`, `Glob`, `Grep`, `Skill`). The save, each entry's status in the section and the System check all call it, so they cannot disagree. The UI has no second, weaker check.
- **Save.** Crew applies `remove` and `update`, then tries each `add` in order on the whole next list. An entry that fails is taken out again and reported as skipped with its reason. The result goes through the dry run once more; if `remove` or `update` broke it, nothing is saved.
- **Import all** shows the full list and the counts first (add, already added, skipped with reasons). The owner confirms. Only the passing entries are saved.
- **Stale plugin path.** Crew keeps the saved path. The section shows "Newer version installed" and an Update button, which moves the path to the `installPath` after a dry run of every skill of that plugin.
- **Claude Code engine only.** Pi loads northernaut-pi's `skills/` and has no allowlist.

## Options considered
- Edit `settings.json` by hand (today): nothing to build, but the path hunt and the stale path stay, and the System check stays wrong.
- Let `/api/settings` take `claude`: the browser would send folders. A page bug or a forged request could then name any folder. Refused.
- Re-resolve a plugin by name at each step start: a Claude Code update would change what a step loads with no owner action. Refused.
- Names only through a new endpoint, with one shared dry run (chosen): the server owns the folders, and a save cannot make steps refuse.
- Do nothing: the owner keeps typing paths, and a hand-saved `allowed-tools: Bash` skill keeps stopping steps.

## Consequences
- The approval rule for `claude.*` changes: the panel can write it, by names, after a click. The write is still never reachable from `.crew.json`, a job, an issue or a PR body.
- The System check is stricter: `allowed-tools: Bash` is now red. Skills that were green and broken are now found.
- A plugin updated after it was added shows "Newer version installed". Nothing changes until the owner presses Update.
- Residual risk: a `.crew.json` can narrow a role's tools, and a narrowed role can still refuse a skill the dry run passed. The dry run uses the default role tools.
- Not verified: whether a Pi step's gate refuses a write to `~/.claude/plugins/installed_plugins.json`. This ADR does not depend on it: the owner still clicks Add after seeing the list, and the copy checks still run on each step.
