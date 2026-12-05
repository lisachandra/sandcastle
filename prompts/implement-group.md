# Implement execution group {{GROUP}}

Continue the SAME conversation/worktree from design. Read every member plan and the checkpoint ledger {{LEDGER}} before making changes. The plans are canonical; leave them as the designer wrote them. Do not repeat completed checkpointed implementation. Issues, in order: {{ISSUES}}

{{PLAN_PATHS}}

Environment: {{SETUP_NOTE}}
Required skills: {{SKILLS}}

Implement the group's issues in dependency order. Use targeted red/green tests while developing, focused Conventional Commits attributed to issue numbers, and shared setup/context. Avoid speculative scaffolding and unrelated work. Commit durable progress at meaningful slices. Do not create per-issue worktrees, integration batches, or PRs. Never overwrite the runner's group ledger yourself.

After completing an issue, commit all work and record acceptance/validation evidence with:
{{CHECKPOINT}} --issue <number> --phase implement --evidence "Acceptance criteria covered; tests/commands and results; remaining limitations"

The checkpoint operation validates membership, clean worktree, and commit ancestry. It does NOT mean reviewed or ready to close. Persist one for EVERY member. Resume remaining work after a timeout rather than redoing completed members.

Run required final verification once on the final group tree, not gratuitously once per issue or commit. Repository policies remain authoritative: if they require a check at another boundary, follow them. Do not bypass failing hooks or misreport missing checks. During iteration avoid repeated full builds, coverage, or full suites where the repository supports targeted prepared runs. Do not run checks concurrently if they write the same outputs. Re-run affected verification after corrections.

Fix safe in-group corrections immediately; record fixed findings in the report. File every unresolved material finding after searching duplicates. Prefer the current integration batch {{BATCH}} tail, with a grouping hint for the planner; never create a new integration batch. Human-only work remains human-only.

{{COMPLETION}}
