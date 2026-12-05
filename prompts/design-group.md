# Design execution group {{GROUP}}

This is one shared conversation and worktree for several sequential issues in integration batch {{BATCH}}: {{ISSUES}}. Do not create integration batches, PRs, or extra worktrees. Read AGENTS.md and relevant domain/ADR/testing guidance. Required skills: {{SKILLS}}

Why these issues run together: {{BOUNDARY}}

Fetch each issue with `gh issue view <number> --comments`; the issues own their acceptance criteria. Explore the repository once for the whole group, then write ONE ordinary per-issue plan for EVERY member, in member order, at exactly these paths:

{{PLAN_PATHS}}

Each plan is readable Markdown in the same structure as a single-issue design:

1. **Scope**: one short paragraph stating what this issue does and does not change.
   **Contracts**: the closed decision tickets and ADRs this work must not contradict, with the criteria it is held to.
2. **Sibling reference**: the existing code the implementer should mirror, with paths.
3. **Slice breakdown**: each behaviour slice (one test per slice) with its test name, one-sentence behaviour, key files, and a pseudo-code or shape sketch where it helps.
4. **Non-goals**: anything the implementer might be tempted to add but shouldn't.
5. **Open questions**: anything unresolved, and every place the build deliberately departs from the issue's literal wording, with the reason.
6. **Validation**: the exact commands that prove the slices, each labelled `agent` or `operator`.

Shared work (a helper, a template, a decision several members rely on) belongs in the plan of the FIRST member that needs it. Later plans reference it ("depends on #N's plan, slice 1") rather than repeating it. Never write a combined group plan, JSON, or any other plan file. The runner commits the plans when design finishes.

Fix small compatible corrections within this group; file unresolved material findings, never suppress them. Preserve human decisions and repository-required verification. Every member must have its plan before you finish.

Environment: {{SETUP_NOTE}}

{{COMPLETION}}
