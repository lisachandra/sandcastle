---
"@lisachandra/sandcastle": patch
---

Reclaim a published execution group's shared worktree when its only remaining dirt is setup-generated submodule content. `publishGroup` decided retention from full `git status`, so a lockfile written inside a submodule the superproject still records at an unchanged commit read as uncommitted work no branch could carry; every grouped run under `--push-and-delete` therefore stayed `published` with `cleanupPending` and kept its checkout forever. Retention now uses `dirtyPaths`, the tracked-only predicate `queue clean` and the per-member reclaim already share.
