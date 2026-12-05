---
"@lisachandra/sandcastle": patch
---

Grouped execution now writes one ordinary per-issue plan for every member at `.sandcastle/plans/<issue>.md`, in the single-issue design format, instead of a combined JSON document under `.sandcastle-group-plans/`. The planner returns only a `<selection>` (ordered issues and the boundary), which the execution ledger stores as `selection`; acceptance criteria stay on the issues. Group design must leave a plan for every member before implementation starts.
