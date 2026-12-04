---
"@lisachandra/sandcastle": minor
---

Add opt-in rolling execution groups within existing integration batches. A mandatory planner selects ordered groups (target 12, max 20 by default), sharing a worktree, resumable session, plan, final review, and chronological log. Persist per-issue checkpoints and reviewed-head compatibility refs for safe resume and integration; retain work on conflicts, blocked review, dirty state, or push failure.

Append setup to execution logs, with one standalone setup.log, and restrict pre-removal delinking to configured paths outside node_modules. Prefer immediate reviewer corrections and current-batch-tail registration for unresolved executable findings without creating small integration batches.
