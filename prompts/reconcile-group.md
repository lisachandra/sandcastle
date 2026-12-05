# Reconcile execution group worktree changes

Read AGENTS.md. Continue the existing group session. Uncommitted changes are not by themselves a failure. Inspect actual status, staged/unstaged diffs, untracked files, and nested submodules. Never discard, reset, or stage unrelated work. Do not use git add -A indiscriminately.

Group: {{GROUP}}
Context: {{CONTEXT}}
Observed changes (paths are exact repository-relative paths):
{{CHANGES}}

For each remaining changed path decide whether it is safe to leave uncommitted. Give a concrete reason: unrelated pre-existing work, setup-generated state, or another justified exclusion. Changes required for the group's correctness MUST be corrected and committed on the group branch, not approved as excluded. Run appropriate verification for corrections. If you change the committed head during final review, refresh EVERY member's review checkpoint at the final HEAD, and maintain existing implement evidence and approval requirements.

Checkpoint command: {{CHECKPOINT}}
Members: {{MEMBERS}}

In planner context do not implement. Explain harmless unrelated dirt; if you changed any planning input, return replan=true so the planner must generate a fresh plan. In publication context do not change committed HEAD: report replan=true if further corrections are necessary so final review is rerun.

Return <reconciliation>{"paths":[{"path":"exact/path","reason":"why exclusion is safe"}],"replan":false}</reconciliation>. Include EVERY remaining dirty path exactly once, no clean paths. If you committed all changes, paths is []. If new changes appear while assessing, inspect and cover those as well. A summary or marker alone is insufficient.

Previous diagnostic: {{DIAGNOSTIC}}

{{COMPLETION}}
