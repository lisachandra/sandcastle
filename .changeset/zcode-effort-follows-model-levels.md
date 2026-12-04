---
"@lisachandra/sandcastle": patch
---

Keep a zcode phase from retrying forever on a reasoning effort its model does not register. `xhigh` is now lowered to `high` only for models that do not declare `xhigh`, so a model such as `claude-sonnet-5-5` (`xhigh|max`) keeps the effort it was configured with instead of failing `session/setModel` on every resume. The model preflight now also reads the levels installed configs declare under `config.modelConfigRules`, so it rejects an unsupported effort before a run starts. An "effort is not supported" or "level is required" error from zcode now ends the phase instead of being retried, and the retry log skips the wrapper's banner lines so it shows the cause.
