# Security

- crew never pushes without a human `crew approve`, unless you turned on Skip push approval (settings or `--skip-push-approval`) for a local job. Then an approving review pushes a draft PR, and crew still stops for a person when the change touches CI config, crew's rules, package manager files (`package.json`, lockfiles, `.npmrc`), `.gitmodules`, git hooks or a Tier 2 path, when crew rewrote the verdict, when the job is over its cost cap, or when the run has no permission gate. CI mode pushes a draft PR with no person unless `--confirm-pr`. Board and fix jobs always ask. See ADR 0008.
- crew merges only when a human asks, with `crew merge` or **Accept** on the panel's Board. It never overrides branch protection, and it merges only the commit the human saw. Anyone with the panel token can merge, so keep the token private. A merge into `main` can start a deploy. A crew step cannot run `crew merge` or `crew approve` (refused when `CREW_ROLE` is set, and blocked by the permission gate).
- The permission gate (northernaut-pi) applies inside every step. Report problems privately to the repo admins.

- Known limitation: crew steps are not sandboxed. A test or script a worker runs can write outside the repo or use the network; the gate and fingerprints catch common cases only. Run crew on trusted code until steps run in a container (planned phase).
