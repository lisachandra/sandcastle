---
"@lisachandra/sandcastle": patch
---

Allow grouped batches to resume a completed prefix after the initial base branch advances, validating the recorded original base against both histories. Preserve strict ancestry checks between completed members and refuse missing or invalid original-base evidence when the current base is not already contained.
