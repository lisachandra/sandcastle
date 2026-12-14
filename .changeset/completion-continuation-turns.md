---
"@lisachandra/sandcastle": patch
---

Keep a marker-backed zcode phase alive when a clean turn ends without the completion marker. A
headless wrapper has no host to deliver background-command notifications, so an agent that started a
long verification detached and ended its turn waiting was treated as a finished phase: the runner
failed it with `MissingCompletionMarkerError`, and one integration review retried the same
conversation for about an hour while its test battery kept running. The zcode wrapper now sends a
focused follow-up in the same session — background notifications never arrive; poll detached work
before ending — until the marker exists or the continuation cap is reached. The cap is
`ZCODE_SANDCASTLE_MAX_COMPLETION_CONTINUATIONS` (default 8, `0` restores one turn). The shared
completion block and the integration-review prompt now state the one-turn contract too, so a model
does not rely on a notification that no headless run can send.
