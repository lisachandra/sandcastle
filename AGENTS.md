# AGENTS.md — @lisachandra/sandcastle

- Use `./.tmp/` for temp files. No OS temp.

## Project Overview

**`@lisachandra/sandcastle`** is a three-phase agent issue runner (`design → implement → review`) with
persistent worktrees, sequential issue queues, integration composition, and a React + xyflow queue
graph server (`web/`).

## Repository Structure

```text
sandcastle/
├── src/                  CLI, phase runner, providers, queue engine, and Vitest suites (`*.test.ts`)
├── web/                  React + Vite + @xyflow/react queue graph UI (compiled to `dist/web`)
├── prompts/              Phase prompt templates
├── assets/               Agent/zcode wrapper scripts
├── skills/sandcastle/    Sandcastle operational skill (`SKILL.md`)
├── .changeset/           Changesets release notes
├── sandcastle.config.ts  Repository Sandcastle configuration
└── sandcastle.queue.json Tracked queue manifest (schema v3)
```

## Package Manager

Use **pnpm** (Node.js LTS, `gh`, `jq`, and `pnpm` managed via `mise.toml`).

## Commands

| Task                             | Command                       |
| -------------------------------- | ----------------------------- |
| Setup (frozen install + build)   | `pnpm setup`                  |
| Build CLI + web UI               | `pnpm build`                  |
| Watch CLI TypeScript build       | `pnpm dev`                    |
| Typecheck (src, tests, web, cfg) | `pnpm typecheck`              |
| Lint & format check              | `pnpm lint`                   |
| Lint & format fix                | `pnpm lint:fix`               |
| Run all Vitest tests             | `pnpm test`                   |
| Run tests with coverage          | `pnpm test:coverage`          |
| List live Sandcastle queue       | `pnpm sandcastle queue list`  |
| Check queue vs GitHub state      | `pnpm sandcastle queue check` |
| Create a changeset               | `pnpm changeset`              |
| Bump versions + changelogs       | `pnpm version`                |
| Publish to npm + tag             | `pnpm release`                |

## Agent Workflow

- **Branch policy:** ALWAYS work on local `main` in the primary checkout; do not create task branches unless explicitly requested or required by higher-priority tooling. Merge any required task branch back into local `main` before handoff. Sandcastle-managed issue/integration worktrees retain their assigned branches. Never switch a managed worktree to `main` or discard unrelated changes. Pushing still requires explicit authorization.
- Check matching GitHub issues and sub-issues in `lisachandra/sandcastle` when relevant.
- Every open issue carries **exactly one state label**: `ready-for-agent`, `ready-for-human`, or
  `wayfinder:<type>` (`wayfinder:map`, `wayfinder:grilling`, `wayfinder:research`,
  `wayfinder:task`, `wayfinder:prototype`).
- Behavior changes ship with a changeset (`.changeset/`) in the same commit (`patch` for fixes and
  internal refactors, `minor` for new opt-in behavior/APIs, `major` for breaking changes). Do not
  run `pnpm version` or push tags unless explicitly asked.
- After work: fix in-scope issues when possible or file/update narrow follow-up issues in GitHub; do
  not bury follow-ups in chat. Code-behavior `ready-for-agent` follow-ups join the queue via
  `pnpm sandcastle queue`; human-only work uses `ready-for-human`.
- Keep scratch files in `./.tmp/`, which is gitignored.

## Verification

- `pnpm typecheck`, `pnpm lint:fix`, `pnpm build`, `pnpm test`.
- `src/test-suite.test.ts` guards that `scripts.test` and `scripts["test:coverage"]` invoke
  `vitest run` by glob and never enumerate individual test files.
- Report exact tests/tools run and any blockers.
