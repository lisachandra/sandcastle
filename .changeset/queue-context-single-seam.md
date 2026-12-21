---
"@lisachandra/sandcastle": patch
---

route every queue subcommand through `QueueContext` as the single collaborator seam, removing the `QueueRunDeps` and `LandDeps` dependency bags and moving locks, leases, cancellation, lane spawning, and output behind context methods
