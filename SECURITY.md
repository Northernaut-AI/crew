# Security

- crew never pushes, merges or deploys without a human `crew approve`; pushes go through Sphinx.
- The permission gate (northernaut-pi) applies inside every step. Report problems privately to the repo admins.

- Known limitation: crew steps are not sandboxed. A test or script a worker runs can write outside the repo or use the network; the gate and fingerprints catch common cases only. Run crew on trusted code until steps run in a container (planned phase).
