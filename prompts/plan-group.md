# Select the next execution group

Read AGENTS.md and relevant repository guidance. You are selecting an internal execution group, NOT a new integration batch, and NOT designing it: the design phase writes each member's ordinary per-issue plan afterwards. Do not edit the queue, source files, plans, labels, or issue state. Do not create batches or PRs.

Ordered candidate issues, including their bodies and comments:
{{ISSUES}}

Select a nonempty CONTIGUOUS PREFIX in exactly this order. Target {{TARGET}} issues, maximum {{MAX}}. Prefer substantial coherent groups and shared code/verification context. Count is a hint, not a minimum: a substantial feature may justify a smaller group, but explain the concrete boundary. Absorb compatible small leftovers when possible. Never force unrelated large work together merely to meet the target. All pending issues must pass through this selection; do not suggest a silent per-issue fallback. Read files and cited contracts as needed to judge the boundary, but do not plan or implement.

Return one <selection> JSON object with exactly these fields:

- issues: a nonempty array of the selected issue numbers as digit strings, in order.
- boundary: one short readable paragraph saying what the group shares and why it stops where it does; explain small groups.

Shape example (replace all example content with the actual selected prefix):
<selection>{"issues":["123","124"],"boundary":"Both bind the same screen seam; the next issue, #125, moves to server authority with a different test lane."}</selection>

No issue may be omitted from the selected prefix or appear twice. On a validation retry, supply the FULL corrected <selection> object again. The completion marker alone cannot complete selection.

Previous output validation diagnostic, if any:
{{DIAGNOSTIC}}

{{COMPLETION}}
