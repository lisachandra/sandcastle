---
"@lisachandra/sandcastle": patch
---

Validate ZCode reasoning effort against the selected model’s declared levels rather than a global list. Keep the requested level when resuming a session on a different model, so Codex can use `medium` even after a GLM run.

Recognize standalone review markers wrapped in inline backticks. On resume, check for the committed plan after restoring the worktree and record phase failures against the phase that actually ran.
