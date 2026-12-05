# Plan the next execution group

Read AGENTS.md and relevant repository guidance. You are planning an internal execution group, NOT a new integration batch. Do not edit the queue, source files, labels, or issue state. Do not create batches or PRs.

Ordered candidate issues, including their bodies and comments:
{{ISSUES}}

Select a nonempty CONTIGUOUS PREFIX in exactly this order. Target {{TARGET}} issues, maximum {{MAX}}. Prefer substantial coherent groups and shared code/verification context. Count is a hint, not a minimum: a substantial feature may justify a smaller group, but explain the concrete boundary. Absorb compatible small leftovers when possible. Never force unrelated large work together merely to meet the target. All pending issues must pass through this planner; do not suggest a silent per-issue fallback. Read files and cited contracts as needed, but do not implement.

Return one <plan> JSON object with exactly these field types:

- issues: a nonempty array of objects, each with issue as a digit string and acceptance as ONE nonempty string containing the complete acceptance mapping. Write criteria as labeled prose inside that string, NOT as an object or array.
- rationale: one nonempty string explaining shared context.
- boundary: one nonempty string explaining why this is the largest coherent group; explain small groups.
- plan: ONE nonempty string describing shared slices in dependency order, NOT an array. Use escaped newlines within the string for multiple slices.
- verification: one nonempty string describing targeted development checks and repository-required final checks.

Shape example (replace all example content with the actual selected prefix):
<plan>{"issues":[{"issue":"123","acceptance":"AC1: ...; AC2: ..."}],"rationale":"Shared seam ...","boundary":"Next issue changes subsystem ...","plan":"Slice 1: ...\nSlice 2: ...","verification":"Targeted checks ...; final required checks ..."}</plan>

Preserve acceptance criteria, closed decisions, and human gates. Include grouping hints from follow-up comments. No issue may be omitted from the selected prefix or appear twice. On a validation retry, supply the FULL corrected <plan> object again, not only a summary or marker. The completion marker alone cannot complete planning.

Previous output validation diagnostic, if any:
{{DIAGNOSTIC}}

{{COMPLETION}}
