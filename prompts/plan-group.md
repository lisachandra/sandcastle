# Plan the next execution group

Read AGENTS.md and relevant repository guidance. You are planning an internal execution group, NOT a new integration batch. Do not edit the queue, source files, labels, or issue state. Do not create batches or PRs.

Ordered candidate issues, including their bodies and comments:
{{ISSUES}}

Select a nonempty CONTIGUOUS PREFIX in exactly this order. Target {{TARGET}} issues, maximum {{MAX}}. Prefer substantial coherent groups and shared code/verification context. Count is a hint, not a minimum: a substantial feature may justify a smaller group, but explain the concrete boundary. Absorb compatible small leftovers when possible. Never force unrelated large work together merely to meet the target. All pending issues must pass through this planner; do not suggest a silent per-issue fallback. Read files and cited contracts as needed, but do not implement.

Return one <plan> JSON object with: issues (ordered objects with issue as a digit string and acceptance as the complete acceptance mapping), rationale, boundary (why this is the largest coherent group; explain small groups), plan (shared slices in dependency order), verification (targeted development checks and the repository-required final checks). Preserve acceptance criteria, closed decisions, and human gates. Include grouping hints from follow-up comments. No issue may be omitted from the selected prefix or appear twice.

Previous output validation diagnostic, if any:
{{DIAGNOSTIC}}

{{COMPLETION}}
