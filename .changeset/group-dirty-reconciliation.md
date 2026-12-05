---
"@lisachandra/sandcastle": patch
---

Reconcile dirty execution-group worktrees in the existing agent session instead of aborting solely on uncommitted changes. Require exact path-level reasons tied to HEAD, diffs, untracked contents, and nested submodule state, or commit group-owned corrections. Keep checkpoints provisional until phase reconciliation and retain dirty published worktrees rather than deleting excluded work during push-and-delete.
