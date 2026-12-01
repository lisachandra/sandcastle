---
"@lisachandra/sandcastle": patch
---

Make `ZCODE_SANDCASTLE_DISABLE_SUBAGENTS=1` actually stop subagents. The opt-out answered `subagents/readRuntimeConfig` with `built-in-fallback`, which drops host and plugin agent profiles but leaves the app-server's built-in `general-purpose` and `Explore` types callable — it seeds them itself after merging. A design phase ran 18 `Agent` calls with the flag set (#549).

The wrapper now also puts `Agent` and its Claude-Code-compatible `Task` alias on `toolDenylist` for `session/create`, `session/resume` and `session/send`, so the tool is filtered out of what the model sees and a resumed phase is denied exactly like a fresh one. It also emits a wrapper note naming the denial, so a run log records whether the opt-out took effect.
