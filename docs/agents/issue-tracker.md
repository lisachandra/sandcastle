# Issue Tracker

Sandcastle's queue reads GitHub issues live and uses the manifest for the one thing GitHub cannot
express: batch composition and run order. This file is what a review prompt's "per
`docs/agents/issue-tracker.md`" refers to.

## State labels — exactly one per issue

Every open issue carries **exactly one** state label:

| Label              | Meaning                                                                 |
| ------------------ | ----------------------------------------------------------------------- |
| `ready-for-agent`  | Sliced, scoped, and runnable by an AFK agent without further questions. |
| `ready-for-human`  | Needs a person: a credential, a Studio/live run, a judgement call.      |
| `wayfinder:<type>` | A decision to resolve, not code to write.                               |

`wayfinder:<type>` is one of `wayfinder:map`, `wayfinder:grilling`, `wayfinder:research`,
`wayfinder:task`, `wayfinder:prototype`.

- `needs-triage` is **not** a state label: it is the interim label an issue carries while a
  maintainer decides which state it gets. An issue wearing `needs-triage` is never queued.
- Two state labels at once is drift. `queue check` reports it, and `queue run` refuses a member
  that carries both.

## Batch membership

`ready-for-agent` makes an issue _runnable_; the manifest makes it _scheduled_.

- `pnpm sandcastle queue add --issue <N> --sequence <batch>` registers it.
- `--after <this-issue>` chains it directly after the member currently reviewing it; valid only
  when that issue is the batch's **last** member.
- Cross-batch registration is the seam-owning exception, and only when the target batch is not
  composed.
- Human work (`ready-for-human`) never becomes a manifest entry, with one exception: a follow-up
  crucial to the running batch that carries a human question is registered into the batch tail so
  the run halts there _by mechanism_ rather than by hope.

## Sub-issues and blockers

GitHub's own native sub-issue relation and blocker edges are the durable record; the manifest does
not restate them.

- A **child** before its parent: the child is a slice the parent needs resolved first.
- A **blocker** edge means "do not start before that one is closed", whatever the batch says.

## Filing a follow-up from a review

Fixing a finding in the review session, with a regression test, is preferred to filing it. Only a
finding that is genuinely deferred is filed, and a review files into the issue tracker, not into
chat:

1. Search the manifest and open issues for the same work first; reference an existing member
   instead of filing a duplicate.
2. Give the issue the repository's conventional title prefix and exactly one state label
   (`ready-for-agent` before registration, or `ready-for-human` if a person must act).
3. Register it with `queue add` in the same change, then run `pnpm sandcastle queue check`.
4. List the created issue numbers under `Suggested follow-up issues` in the review comment.

## Milestones

This repository has no milestone policy beyond "one milestone per released minor": a change that
ships a `minor` changeset joins the next minor's milestone; a `patch` joins the current one.
