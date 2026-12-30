# @lisachandra/sandcastle

Runs labelled GitHub issues through three agent phases — **design → implement → review** — each on a
persistent worktree, then composes a batch of reviewed branches into one integration branch and hands you
a pull request. It never merges: the review and the merge stay yours.

GitHub remains the source of truth for issue state. A small git-tracked manifest records only what GitHub
cannot express — batch order, gates between batches, and "never run these two together" rules.

## The shape of a run

An issue gets three separate agent conversations:

1. **Design** researches the issue and writes a TDD plan to `.sandcastle/plans/<n>.md`.
2. **Implement** works from that plan on a persistent branch and worktree.
3. **Review** reads the diff cold, fixes what it finds, and writes its verdict, exactly
   `APPROVED` or `BLOCKED`, into its completion marker. The runner records that verdict with the
   reviewed commit; the issue comment it posts is a report for humans and is never parsed.

Separate conversations are deliberate: the implementer reads the plan as a file rather than inheriting
the reasoning, and the reviewer sees the diff rather than the intent. Each phase ends by writing a
`.completed` marker; a clean exit without one is not success. When a resumable session is available,
the runner immediately sends one focused completion reminder in that same session, retaining the
original requirements and remaining attempt budget. The agent must finish outstanding work and create
the marker itself; Sandcastle never manufactures it. A failed reminder returns to normal retry/backoff.
Crashes, cancellations, timeouts, and config reloads do not trigger completion reminders. This applies
to issue phases, grouped execution, planners, and integration phases; structured output, review
approval, and checkpoint gates remain mandatory.

`sandcastle --issue 123` runs one issue. `sandcastle --issue all` plans and dispatches the unblocked
backlog.

## Configuring

Create `sandcastle.config.ts` at the repository root. Only the fields a repo actually needs are usually
set — agent backend and model, setup commands, and the label that marks AFK-ready work:

```ts
import type { SandcastleUserConfig } from "@lisachandra/sandcastle";

const config: SandcastleUserConfig = {
	setupCommands: ["pnpm setup"],
	labels: { readyForAgent: "ready-for-agent" },
	agents: {
		models: { dirac: "dirac-model" },
		steps: { review: { backend: "codex", effort: "high" } },
	},
};

export default config;
```

`agents.steps` is where a workflow gets cheaper or stronger per phase — a small model for design and a
strong one for review is the usual shape. A CLI flag always wins over it, and it wins over the workflow
default, so `--implement-model` can rescue a single run without editing the file.

Credentials stay in the environment, never in the config: `OPENAI_API_KEY`, `OPENAI_API_BASE`, and
`GH_TOKEN` are the ones still read from it. Put them in a repo-root `.env`, which setup copies into every
worktree so the agents inherit it. Legacy `SANDCASTLE_AGENT`, `SANDCASTLE_EFFORT`, `SANDCASTLE_MODEL`, and
`DIRAC_SANDCASTLE_MODEL` / `PI_SANDCASTLE_MODEL` are no longer read — setting them prints a warning
pointing at the config key that replaced them (`SANDCASTLE_MODEL` is simply ignored).

Setup commands run in each fresh worktree before implementation. Output appends to the owning
issue, integration, or execution-group log; standalone setup uses `.sandcastle/logs/setup.log`.
A failure prints up to 30 lines from that invocation, not old failures. Stdin is closed so a command
waiting for input fails instead of hanging an unattended run. Set `setupOutput: "inherit"`
(or `--setup-output inherit`) for streaming output.

Worktree cleanup only delinks configured Sandcastle paths, never enumerates or delinks `node_modules`,
and leaves real directories alone during delinking. Native deletion handles remaining links without
following their targets. Failed cleanup retains the remaining directory for a retry.

## The queue

Reviews find follow-up work, it gets filed, and it never reaches the plan. The queue closes that gap: a
manifest of batches that `queue run` dispatches from, so filed follow-ups actually get scheduled.

```bash
pnpm sandcastle queue list              # READY/GATED batches plus drift
pnpm sandcastle queue run               # fire everything that is ready
pnpm sandcastle queue run --land        # ...and compose each batch as it finishes
pnpm sandcastle queue land --name <batch> --create-pr
```

`land` composes the batch on `sandcastle/integration/<name>`, resolving conflicts and running an
integration review, then opens a PR whose body closes every member. Conflict resolution, integration
review, and PR drafting resume one conversation when using the same resumable backend (ZCode or
Dirac). Each step still has its own completion marker. A new composition starts a new conversation.
Merging that PR is the human step, and it also unblocks any batch waiting on this one.

A **batch** is a named, ordered group, and its name _is_ its integration branch, so names are unique.
Order inside a batch is a dependency: each member's branch is the next one's base. That is why
parallelism is between batches only — members of one batch must stay serial.

### Grouped execution (opt-in)

```bash
pnpm sandcastle queue run --grouped --name <batch> --land --create-pr --push-and-delete
```

An integration batch remains the large queue/PR boundary. Internal **execution groups** share one
mandatory rolling planner, worktree, committed plan, resumable conversation, combined review, and
chronological `group-<id>.log`. They never create extra queue batches or PRs. Target 12 is a preference,
not a claim of optimal throughput; max 20 is the initial guardrail. Configure either:

```ts
execution: { mode: "grouped", groupSize: { target: 12, max: 20 } }
```

The planner selects a contiguous pending prefix, preserves order and acceptance criteria, and explains
small coherent groups. After each group the runner refreshes the tail, including newly filed follow-ups.
Implementation records per-issue committed checkpoints; review records every member against the same
final head. Required repository checks remain mandatory, with targeted checks during development and
shared final verification rather than automatic full checks per issue.

Grouped mode requires all steps to use the same resumable backend (`zcode` or `dirac`). It implies shared
sessions and rejects `--no-single-session`, `--no-resume`, `--phase`, `--force`, and `--worktree`.
Grouped runs show live lane and integration progress in a terminal and timestamped transitions when redirected. Setup commands and output stay in the log even on failure. Ignored failures show the log location. A timed-out lease renewal is checked against the exact commit on origin before dispatch continues.

`--no-grouped` overrides a grouped configuration. An interrupted legacy member resumes through its
existing issue path before untouched members are grouped. Re-run the same command after interruption;
do not edit `.sandcastle/execution/` ledgers manually.

Final reviewed compatibility branches remain available per issue for integration and closing lines.
Conflicting refs, stale evidence, blocked reviews, dirty work, and failed pushes stop publication or
cleanup. `--push-and-delete` atomically pushes the group and member refs before deleting the shared
worktree once; `queue clean` also recognizes published groups and retains unfinished groups.
This reduces orchestration overhead; it does not optimize emulator test implementations.

Placement is done through the CLI, never by editing the JSON:

```bash
pnpm sandcastle queue add --issue 42 --sequence <batch> --after 41
pnpm sandcastle queue sequence --name <batch> --issues 40,41,42
pnpm sandcastle queue rule --name R1 --issues 41,42 --reason "same file"
```

`queue add --issue <n> --sequence <batch>` places an issue; a blocked one still joins normally,
because its `blocked-by` edge lives on GitHub and position inside the batch satisfies an edge whose
blocker is an earlier member. Human-only work never joins a batch: file it `ready-for-human` and leave
it unplaced. A `queue check` that reports drift means the manifest and GitHub disagree — an unplaced
`ready-for-agent` issue, a closed issue still in a batch, an issue carrying both state labels — and it
must be clean before firing.

### Gates

A wait needs no manifest entry. There are two kinds, and both come from state that already exists:

- **Between batches.** A batch that needs another batch's commits declares `--after <batch>` and stays
  GATED until that integration is an ancestor of the base branch. It clears itself once the PR merges.
  Prose like "runs after X merges" is invisible to the scheduler — that is the bug `--after` exists to
  replace.
- **Between issues.** A GitHub `blocked-by` edge holds one issue until its blocker closes. A blocked
  issue is quiet rather than drift while the edge is open, and surfaces as ordinary unplaced backlog
  the moment the last blocker closes, so the wait has an end somebody notices. Closing an issue
  deletes its edges, so this kind self-clears too.

## Landing

`land` composes the batch, then prints the `git push` and `gh pr create` commands unless you pass
`--create-pr`. New member commits are merged into the existing composition and re-reviewed as a
delta rather than rebuilt; a member branch that only moved forward, or a new tail that carries every
composed member, never forces a recompose. A composition its batch can no longer reach by merging
forward — a rewritten member branch, a dropped member — is refused rather than shipped, because its PR
would close issues it does not carry; `--recompose` rebuilds it from the current tail.

## Reclaiming worktrees

Branches are durable and worktrees are disposable. A long batch otherwise accumulates one full checkout
per member, each with its own installed dependencies.

```bash
pnpm sandcastle queue run --push-and-delete
pnpm sandcastle queue clean --batch <batch> --push-and-delete
pnpm sandcastle queue clean --prune-git
```

`--push-and-delete` pushes a member's branch and removes its worktree as that member finishes, since the
next member is cut from the branch and never needs the checkout. Two things keep it safe: a member with
uncommitted tracked paths keeps its worktree (a review can leave corrections that exist nowhere else),
and so does a member whose push failed. `--prune-git` only clears the `.git/worktrees` registrations a
hand-deleted checkout leaves behind.

## Changing a run in flight

Edit `sandcastle.config.ts`. A running run re-reads it every 30 seconds, and a step whose model changed is
restarted on the new value without counting as a failure — so an overnight run can be moved to a
different model without killing it. A config that does not parse is reported once and ignored, and the
last good config keeps running. Two changes require a new run: `dir` and any step's `backend`, because a
stored session can only be resumed by the same backend.

## Parallel batches

`queue run --parallel 2` runs two batches at once, one lane each. This is safe precisely because batches
never stack: every batch starts from the base ref, gates carry the real dependencies, and `R<n>` rules
keep colliding issues apart.

```ts
agents: {
	catalog: [
		{ name: "flash", backend: "zcode", model: "glm-5.3-flash", effort: "high" },
		{ name: "deep", backend: "zcode", model: "glm-5.3", effort: "max" },
	],
},
queue: { parallel: 2 },
```

Lane `k` uses `catalog[k % n]` for the whole invocation, so an assignment is reproducible. Each lane is a
child process with its own log, so one blocked batch cannot take its siblings down; landing stays in the
parent and runs serially. A pool summary at the end reports per-batch duration and how much of the run had
every lane busy, which answers "was this actually parallel?" without guessing.

## One dispatcher at a time

Two runs on one checkout would break the same-file rules, so a run holds a lock; across machines it also
holds a lease ref on `origin`, acquired by compare-and-swap. The lease expires after 30 minutes without
renewal, so a crashed machine cannot wedge the queue, and a holder on this host whose process is gone is
taken over immediately.

`Ctrl+C` once cancels cleanly: the in-flight agent is aborted, no further batch starts, locks and lease
are released, and the run exits `130` with nothing landed — re-running resumes. If the terminal is already
gone, `pnpm sandcastle queue cancel` clears the residue without ever signalling a process.

## Backends

`zcode` and `dirac` are the two with full support, including **session resume**: a failed phase continues
its previous conversation instead of starting over, and `--single-session` chains design → implement →
review through one conversation so each phase sees the previous reasoning. Resume is why
`--single-session` is limited to those two backends.

`codex`, `claude-code`, `cursor`, `opencode`, `copilot`, and `pi` run each phase fresh.

### ZCode wrapper environment

The zcode backend runs through `assets/zcodeWrapper.mjs`, which honors these variables. Set them in
the repository's `.sandcastle/.env`, which the runner loads at startup (`src/runtime.ts`) and which
also feeds the agent process env; a value already exported by the shell is not replaced.

| Variable                                        | Default  | Meaning                                                                                                                                                    |
| ----------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ZCODE_SANDCASTLE_DISABLE_SUBAGENTS`            | unset    | `1` denies the `Agent`/`Task` tools on the session and every turn, so a phase cannot spawn subagents. Without it the agent keeps the usual subagent tools. |
| `ZCODE_SANDCASTLE_HEARTBEAT_MS`                 | `120000` | Keep-alive cadence while the model streams (min 100). Prevents upstream's 600s idle watchdog from killing long thinking phases.                            |
| `ZCODE_SANDCASTLE_MAX_COMPLETION_CONTINUATIONS` | `8`      | Extra turns sent in the same session when a clean turn ends without the completion marker; `0` restores one turn per phase.                                |
| `ZCODE_SANDCASTLE_BIN`                          | unset    | Overrides binary resolution (`zcode` on `PATH`, then the desktop app's bundled CLI).                                                                       |
| `ZCODE_MODEL_RETRY_MAX_RETRIES`                 | `100000` | Injected unless preset; a flaky provider then retries far past zcode's 10-attempt default.                                                                 |

A headless phase has no host to deliver background-command notifications, so ending a turn while
something is still running used to fail the phase with a missing marker. When the runner supplied a
marker and the turn ended cleanly without it, the wrapper now sends a focused follow-up in the same
session — background notifications never arrive, poll detached work before ending — until the marker
exists or the continuation cap is reached. The runner's own same-session reminder still runs after
that, so this only shortens the loop; it never marks a phase complete.

When the opt-out is active the wrapper logs `denying subagent tools (Agent, Task) ...` — a run log
without that line did not have it. Built-in fallback alone is not enough, because the app-server
seeds `general-purpose` and `Explore` regardless of what the wrapper returns.

`sandcastle --help` and `sandcastle queue <subcommand> --help` cover the flags and exit codes. The
operational contract for the queue — including how a review must register its follow-ups — lives in
[`skills/sandcastle/SKILL.md`](skills/sandcastle/SKILL.md).
