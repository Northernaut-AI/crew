# Security

- crew never pushes or deploys without a human `crew approve`; pushes go through Sphinx.
- crew merges only when a human asks, with `crew merge` or **Accept** on the panel's Board. It never overrides branch protection, and it merges only the commit the human saw. A merge does not go through Sphinx: anyone with the panel token can merge, so keep the token private.
- The permission gate (northernaut-pi) applies inside every step. Report problems privately to the repo admins.

- Known limitation: crew steps are not sandboxed. A test or script a worker runs can write outside the repo or use the network; the gate and fingerprints catch common cases only. Run crew on trusted code until steps run in a container (planned phase).
