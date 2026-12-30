# @lisachandra/sandcastle

## 3.0.1

### Patch Changes

- [#15](https://github.com/lisachandra/sandcastle/pull/15) [`2676a46`](https://github.com/lisachandra/sandcastle/commit/2676a468ce12aeed7f615ae6b83c9d5c649d169e) Thanks [@lisachandra](https://github.com/lisachandra)! - bound grouped reconciliation to three attempts and surface the last diagnostic on exhaustion

- [`0c9ce8e`](https://github.com/lisachandra/sandcastle/commit/0c9ce8e39530e4d834d67efde48af1811937ef2c) Thanks [@lisachandra](https://github.com/lisachandra)! - Show grouped queue progress by lane, separate integration handoffs, and keep setup commands and diagnostics in logs. Verify ambiguous dispatch lease renewals against the exact remote commit before reporting a loss.

- [#15](https://github.com/lisachandra/sandcastle/pull/15) [`6d57545`](https://github.com/lisachandra/sandcastle/commit/6d5754580f8a42a07181cfb0241a7251e638b90e) Thanks [@lisachandra](https://github.com/lisachandra)! - resolve issue plans and test state paths against the shared state root so phase evaluation and tests work from linked worktrees

- [`bb4d19c`](https://github.com/lisachandra/sandcastle/commit/bb4d19c3d9ec279523ac235645448ff24dc330e6) Thanks [@lisachandra](https://github.com/lisachandra)! - accept a capitalised door value in a drafted pull request's merge danger section

- [#15](https://github.com/lisachandra/sandcastle/pull/15) [`485547f`](https://github.com/lisachandra/sandcastle/commit/485547f948e29017924fa733893dbe9d531eafe9) Thanks [@lisachandra](https://github.com/lisachandra)! - share cmd.exe argument quoting across Windows shell call sites and refuse `queue graph --write` targets outside the repository

- [#15](https://github.com/lisachandra/sandcastle/pull/15) [`8aa2f8f`](https://github.com/lisachandra/sandcastle/commit/8aa2f8f0d55b32c8ee04c348360071a78c317696) Thanks [@lisachandra](https://github.com/lisachandra)! - route every queue subcommand through `QueueContext` as the single collaborator seam, removing the `QueueRunDeps` and `LandDeps` dependency bags and moving locks, leases, cancellation, lane spawning, and output behind context methods

- [#15](https://github.com/lisachandra/sandcastle/pull/15) [`d63c26b`](https://github.com/lisachandra/sandcastle/commit/d63c26b4a66a659607cecad87920d489a7671008) Thanks [@lisachandra](https://github.com/lisachandra)! - strip terminal control characters from queue views, graph payloads, renderings, and land PR bodies

- [#15](https://github.com/lisachandra/sandcastle/pull/15) [`4e34be8`](https://github.com/lisachandra/sandcastle/commit/4e34be876f1585fd9a701b1d7d1e469ec80a6fe2) Thanks [@lisachandra](https://github.com/lisachandra)! - validate the queue manifest before writing it, slug bootstrap-derived batch names into valid integration names, and reject invalid batch names at the queue CLI

- [#15](https://github.com/lisachandra/sandcastle/pull/15) [`4414814`](https://github.com/lisachandra/sandcastle/commit/44148142ed210d11f13afd6e47775a49ef8a1743) Thanks [@lisachandra](https://github.com/lisachandra)! - derive queue state and drift through one `loadQueueState` path across queue commands, clean, land, run, and serve

- [`19fe8cd`](https://github.com/lisachandra/sandcastle/commit/19fe8cd19bb3caf5153d26f0f41269b5d7156e2d) Thanks [@lisachandra](https://github.com/lisachandra)! - upload a reviewed group's Git LFS objects before its backup push, which skips the hook that normally uploads them

- [`0c9ce8e`](https://github.com/lisachandra/sandcastle/commit/0c9ce8e39530e4d834d67efde48af1811937ef2c) Thanks [@lisachandra](https://github.com/lisachandra)! - Resume one conversation across conflict resolution, integration review, and PR drafting on compatible backends.

- [#15](https://github.com/lisachandra/sandcastle/pull/15) [`a4b85f9`](https://github.com/lisachandra/sandcastle/commit/a4b85f9c1087cdcc9cfa3eaec8c571524604f7db) Thanks [@lisachandra](https://github.com/lisachandra)! - consolidate the six thin upstream provider adapters into one exhaustive dispatch and effort table

## 3.0.0

### Major Changes

- [`bbef469`](https://github.com/lisachandra/sandcastle/commit/bbef46964bf37a9d8b3eb05fdeb2bc5ee84f30e4) Thanks [@lisachandra](https://github.com/lisachandra)! - Review verdicts now come from the review's completion marker instead of GitHub issue comments. Individual, grouped, and integration reviewers write exactly `APPROVED` or `BLOCKED` (surrounding whitespace allowed) to their marker; anything else counts as a missing marker and gets the same-session reminder and bounded retry. The runner records the verdict and the reviewed commit in phase state (or in the group ledger and integration manifest), and voids the previous verdict before a new review starts. Approval, chaining, queue skips, `queue clean --landed`, and integration source checks all read that recorded verdict. Issue comments are now best-effort reports that are never parsed.

  A `BLOCKED` review is a finished decision, so it is not retried automatically. It runs again only after corrections move the branch (individual issues), the group head (grouped execution), or the branch tip (integrations). A grouped review gives one verdict for the combined branch, and a blocked group publishes no member.

  Breaking:

  - The `reviewMarker` config key is removed, and configs that still set it fail validation.
  - Reviews recorded before this release have no verdict and run again; no comment fallback exists.
  - New opt-in setting: `review.requireReviewedHead` (default `false`) makes an individual issue's `APPROVED` lapse once its branch moves past the reviewed commit.

### Minor Changes

- [`e708226`](https://github.com/lisachandra/sandcastle/commit/e708226aa219f4f5b25063827983d6e4e3e843bc) Thanks [@lisachandra](https://github.com/lisachandra)! - Add opt-in rolling execution groups within existing integration batches. A mandatory planner selects ordered groups (target 12, max 20 by default), sharing a worktree, resumable session, plan, final review, and chronological log. Persist per-issue checkpoints and reviewed-head compatibility refs for safe resume and integration; retain work on conflicts, blocked review, dirty state, or push failure.

  Append setup to execution logs, with one standalone setup.log, and restrict pre-removal delinking to configured paths outside node_modules. Prefer immediate reviewer corrections and current-batch-tail registration for unresolved executable findings without creating small integration batches.

### Patch Changes

- [`0c7c686`](https://github.com/lisachandra/sandcastle/commit/0c7c686f574403ca7d6a1f3813203bc7a6c2285c) Thanks [@lisachandra](https://github.com/lisachandra)! - Keep a marker-backed zcode phase alive when a clean turn ends without the completion marker. A
  headless wrapper has no host to deliver background-command notifications, so an agent that started a
  long verification detached and ended its turn waiting was treated as a finished phase: the runner
  failed it with `MissingCompletionMarkerError`, and one integration review retried the same
  conversation for about an hour while its test battery kept running. The zcode wrapper now sends a
  focused follow-up in the same session — background notifications never arrive; poll detached work
  before ending — until the marker exists or the continuation cap is reached. The cap is
  `ZCODE_SANDCASTLE_MAX_COMPLETION_CONTINUATIONS` (default 8, `0` restores one turn). The shared
  completion block and the integration-review prompt now state the one-turn contract too, so a model
  does not rely on a notification that no headless run can send.

- [`e708226`](https://github.com/lisachandra/sandcastle/commit/e708226aa219f4f5b25063827983d6e4e3e843bc) Thanks [@lisachandra](https://github.com/lisachandra)! - Recover clean agent exits that omit a completion marker with one immediate, same-session reminder before normal retry/backoff. Preserve the original phase requirements and remaining time budget, and never manufacture completion markers. Apply the shared recovery path to design, implementation, review, planners, grouped execution, and integration while retaining structured-output, approval, and checkpoint gates.

- [`ff4deb6`](https://github.com/lisachandra/sandcastle/commit/ff4deb6708722767e4b9b17d3889b8f5df01e7b6) Thanks [@lisachandra](https://github.com/lisachandra)! - Reclaim a published execution group's shared worktree when its only remaining dirt is setup-generated submodule content. `publishGroup` decided retention from full `git status`, so a lockfile written inside a submodule the superproject still records at an unchanged commit read as uncommitted work no branch could carry; every grouped run under `--push-and-delete` therefore stayed `published` with `cleanupPending` and kept its checkout forever. Retention now uses `dirtyPaths`, the tracked-only predicate `queue clean` and the per-member reclaim already share.

- [`1721c61`](https://github.com/lisachandra/sandcastle/commit/1721c611ac3991aa50912fe51f430020382dc790) Thanks [@lisachandra](https://github.com/lisachandra)! - Reconcile dirty execution-group worktrees in the existing agent session instead of aborting solely on uncommitted changes. Require exact path-level reasons tied to HEAD, diffs, untracked contents, and nested submodule state, or commit group-owned corrections. Keep checkpoints provisional until phase reconciliation and retain dirty published worktrees rather than deleting excluded work during push-and-delete.

- [`357aa36`](https://github.com/lisachandra/sandcastle/commit/357aa36c46ed1a5c0b4af0fdc3fc1ac1c10bc16e) Thanks [@lisachandra](https://github.com/lisachandra)! - Grouped execution now writes one ordinary per-issue plan for every member at `.sandcastle/plans/<issue>.md`, in the single-issue design format, instead of a combined JSON document under `.sandcastle-group-plans/`. The planner returns only a `<selection>` (ordered issues and the boundary), which the execution ledger stores as `selection`; acceptance criteria stay on the issues. Group design must leave a plan for every member before implementation starts.

- [`1721c61`](https://github.com/lisachandra/sandcastle/commit/1721c611ac3991aa50912fe51f430020382dc790) Thanks [@lisachandra](https://github.com/lisachandra)! - Allow grouped batches to resume a completed prefix after the initial base branch advances, validating the recorded original base against both histories. Preserve strict ancestry checks between completed members and refuse missing or invalid original-base evidence when the current base is not already contained.

- [`357aa36`](https://github.com/lisachandra/sandcastle/commit/357aa36c46ed1a5c0b4af0fdc3fc1ac1c10bc16e) Thanks [@lisachandra](https://github.com/lisachandra)! - A new commit no longer restarts finished work. The group planner keeps a valid selection when HEAD moves during planning, and reconciliation commits no longer force a replan. Commits after a group or integration review reopen only the review, which receives `{{REVIEW_SCOPE}}` pointing at `git diff <previous review head>..HEAD` instead of re-reviewing everything; published group member refs fast-forward to the newly reviewed head. Grouped members whose branch moved forward past the reviewed head stay complete, following `review.requireReviewedHead` like individual issues. `queue land` merges a member branch that only gained commits, or a new tail that carries every composed member, into the existing composition instead of demanding `--recompose`; only rewritten, rewound, or dropped members still require a rebuild. An open PR is pushed to when `--create-pr` re-lands a composition that gained commits.

- [`1721c61`](https://github.com/lisachandra/sandcastle/commit/1721c611ac3991aa50912fe51f430020382dc790) Thanks [@lisachandra](https://github.com/lisachandra)! - Align grouped planner instructions with the structured plan schema and preserve structured-output errors even when a completion marker exists. Route schema failures through bounded same-session planner corrections with actionable field diagnostics instead of accepting an empty phase result.

- [`05e0489`](https://github.com/lisachandra/sandcastle/commit/05e0489af9fb883c22beee333dc21677717c10a3) Thanks [@lisachandra](https://github.com/lisachandra)! - Back up grouped executions from their exact reviewed commit without rerunning integration-oriented push hooks.

- [`1721c61`](https://github.com/lisachandra/sandcastle/commit/1721c611ac3991aa50912fe51f430020382dc790) Thanks [@lisachandra](https://github.com/lisachandra)! - Expose bounded read-only local session evidence without Desktop project registration. Draft integration PR bodies through the repository PR skill before authorized publication, cache drafts against committed inputs and review evidence, and refuse publication if drafting changes the worktree. Keep deterministic issue-closing directives and existing merge-safety guards.

- [`e708226`](https://github.com/lisachandra/sandcastle/commit/e708226aa219f4f5b25063827983d6e4e3e843bc) Thanks [@lisachandra](https://github.com/lisachandra)! - Use writable setup log handles for Windows shell children while preserving previous output.

- [`87f4173`](https://github.com/lisachandra/sandcastle/commit/87f417300a974c1130b0fb2c20833093860275af) Thanks [@lisachandra](https://github.com/lisachandra)! - Keep a zcode phase from retrying forever on a reasoning effort its model does not register. `xhigh` is now lowered to `high` only for models that do not declare `xhigh`, so a model such as `claude-sonnet-5-5` (`xhigh|max`) keeps the effort it was configured with instead of failing `session/setModel` on every resume. The model preflight now also reads the levels installed configs declare under `config.modelConfigRules`, so it rejects an unsupported effort before a run starts. An "effort is not supported" or "level is required" error from zcode now ends the phase instead of being retried, and the retry log skips the wrapper's banner lines so it shows the cause.

## 2.0.0

### Major Changes

- [`483b515`](https://github.com/lisachandra/sandcastle/commit/483b515aa97a4e6e35f5a5ab93488c06dab3592d) Thanks [@lisachandra](https://github.com/lisachandra)! - refactor(queue)!: drop the queue manifest's `gated` and `human` parking buckets

  The manifest carried two buckets that duplicated state GitHub already holds. `gated[]` recorded
  issues waiting on something, with a free-text condition only a human could evaluate; `human[]`
  recorded issues needing a decision session. Neither was ever consulted by the dispatcher: a parked
  issue simply was not in a batch, and the reason was prose.

  Both are gone. The wait a parked issue recorded is not lost — it was already on GitHub as a
  `blocked-by` edge, and the queue now reads it:

  - **A blocked issue is gated by its edge.** It is excluded from unplaced drift while the edge is
    open, so the wait is quiet, and it surfaces as ordinary unplaced backlog the moment its last
    blocker closes. Closing an issue deletes its edges, so this self-clears. Blocker edges are now
    fetched for the whole ready backlog, not just referenced numbers, which is why the GraphQL query
    is chunked at 100 aliases.
  - **`queue bootstrap` skips a blocked issue** rather than reporting it as missing placement: it is
    waiting, not unplaced, and the next bootstrap picks it up once the blocker closes.

  The manifest is now version 3. A version 2 file with empty buckets reads as v3 and rewrites on the
  next write; a version 2 file that parks entries is refused by number, naming each issue and the
  `queue add --sequence` command that places it. `queue migrate` translates v1 to v3 and reports the
  parked entries it must drop, with their recorded reasons.

  Removed from the CLI: `queue add --gated`, `--human`, `--reason`, and `--joins`; `queue list
--include-human`; `queue run --strict-gates` and `--promote-gates`; and the whole `queue promote`
  subcommand. `queue add` now requires `--sequence`. `queue check` exits 0 or 1 only — exit 2 existed
  solely to distinguish a promotable gate, and nothing is promotable now.

  The queue graph drops its bucket sections from both the Markdown page and the ASCII preview, and the
  `gated`/`human` fields from its JSON payload. `queue prune` no longer special-cases human entries,
  because there are none.

  A `human` entry was never work the queue could run. Human-only work now lives where the human looks
  for it: it is filed on GitHub with a state label and never enters the manifest at all. The state
  labels are documented in `docs/agents/triage-labels.md`.

  Migrating a repository with a non-empty bucket: clear the blocker on GitHub, then place each issue
  with `pnpm sandcastle queue add --issue <n> --sequence <batch>`. A `human` entry becomes a GitHub
  issue label instead.

### Minor Changes

- [`ace705c`](https://github.com/lisachandra/sandcastle/commit/ace705ce8a735d9dca85b4c38f487b02b88409f7) Thanks [@lisachandra](https://github.com/lisachandra)! - Add `queue clean --push-and-delete`

  An issue worktree could only be removed, never handed off: nothing in the runner pushes
  `sandcastle/issue-<n>`, so deleting the worktree was the last copy of the branch's working tree and
  the branch stayed local.

  - `queue clean --push-and-delete` pushes each selected issue branch to `origin` (`git push -u
origin <branch>`) and only then removes its worktree, so a failed push leaves the worktree in
    place. The local branch survives unless `--drop-branch` is also given.
  - Issue worktrees only, deliberately. An integration branch is pushed by `queue land --create-pr`,
    and a landing is already the hand-off, so the flag is refused alongside `--integration-worktrees`
    rather than quietly doing nothing for integrations.
  - Reported in the plan and suppressed by `--dry-run`, like every other removal here.

- [`f98fd36`](https://github.com/lisachandra/sandcastle/commit/f98fd36fed83104adc2ae7b52916dd6b26aea1c0) Thanks [@lisachandra](https://github.com/lisachandra)! - Cross-machine dispatch lease so two checkouts can never work the same queue

  The run lock lives in `.sandcastle/`, so it only ever guarded one working tree: two machines running
  `queue run` against the same repository could both reserve the same batch, and `SKILL.md` said so
  outright ("Cross-machine runs are not guarded"). `queue run` now holds a lease ref on `origin` —
  `refs/sandcastle/dispatch-lease`, a root commit whose message is the holder's `{ at, host, pid,
branch }` — for as long as it dispatches, including the serial landing.

  - Acquisition is a compare-and-swap: `git push --force-with-lease` against the sha the checkout last
    read, so exactly one machine wins and the loser is refused by name, host, age, and expiry instead
    of dispatching beside a live run.
  - The lease expires 30 minutes after its last renewal and a live run renews every 10, so a crashed
    machine cannot wedge the queue. A renewal rejected by the CAS means another checkout now holds the
    lease: the run stops starting new batches at the next batch boundary and lets the batch already in
    flight finish.
  - `queue.lease` selects the mode. `auto` (the default) takes the lease and degrades to the previous
    local-lock behavior with a warning when `origin` is unreachable, so one-machine checkouts keep
    working offline; `strict` refuses to dispatch without it; `off` makes no network calls.
    `--no-lease` and `--lease-strict` override the mode for one invocation.
  - A `--dry-run` takes no lease, and neither does a `--parallel` lane child — the parent already holds
    it, so a child taking one would deadlock against its own run.
  - Lease pushes skip `pre-push` hooks. The ref points at an empty tree that no CI builds, but a hook
    cannot know that: a repository whose `pre-push` runs typecheck/lint/build would pay that cost on
    every acquisition, every 10-minute renewal, and the release — while a `lint:fix`-style hook rewrote
    the working tree an agent was editing.

  Clearing a dead machine's lease is one command: `git push origin :refs/sandcastle/dispatch-lease`.

- [`293feb3`](https://github.com/lisachandra/sandcastle/commit/293feb366c311113ae0ebb82e2524cecbb83fa56) Thanks [@lisachandra](https://github.com/lisachandra)! - Retry agent phases indefinitely on transient provider failures

  A provider hiccup used to fail the whole run: the phase retry layer only matched
  rate-limit errors (`429` / `rate limit` / `quota exceeded`), so an HTTP 500 or a
  connection reset from the model endpoint — e.g. thehive.ai's
  `wsarecv: An existing connection was forcibly closed by the remote host` during
  the issue [#398](https://github.com/lisachandra/sandcastle/issues/398) review run — marked the phase failed on the first occurrence and
  left the remaining phases unrun.

  - `runPhaseWithRetry` now retries every error indefinitely by default and is
    generic, so the planner (`runAll`) and the integration resolve/review phases
    get the same persistence as the design/implement/review phases. Backoff starts
    at 30s and doubles to a 5-minute cap; progress is logged every 10 attempts with
    elapsed time.
  - Only fatal errors propagate immediately: bad credentials (401/403, invalid API
    key), unknown model/config (「Provider Registry 中不存在 Model」, `无法定位`),
    and missing binaries — errors no retry can fix.
  - Set `SANDCASTLE_PHASE_MAX_RETRIES` to cap the retries per phase when
    persistence is unwanted; an explicit `maxRetries` argument still overrides it.
  - Each retry starts a fresh agent session: worktree contents, plan files, and
    commits carry continuity, but conversation context restarts (session resume
    via `session/resume` remains tracked in issue [#39](https://github.com/lisachandra/sandcastle/issues/39)).

- [`53e0e54`](https://github.com/lisachandra/sandcastle/commit/53e0e545c64567a519472c066eff5fc5fb98d9de) Thanks [@lisachandra](https://github.com/lisachandra)! - Land a composition whose review left uncommitted changes

  `queue land` failed the whole hand-off when the integration review left edits in the worktree —
  `Integration review left uncommitted changes; commit review corrections before handoff.` The review
  agent routinely leaves formatting and scratch edits behind, so the failure was routine, and it left
  the integration `review-failed` with no pull request. That is what `audio-seam-work` hit: composed,
  reviewed, and then stuck at `aborted` with nothing to merge.

  - Landing composes with drift tolerance on. The tracked leftovers are stashed through the existing
    `quarantineWorktreeDrift` helper and recorded on the manifest, so the hand-off completes and the
    changes are still recoverable with `git stash apply`. Untracked leftovers are reported, not fatal.
  - `manifest.drift` now accumulates instead of being overwritten. A composition can quarantine twice
    — once before a merge and again after the review — and each stash commit was the only pointer to
    the work it held, so the second quarantine used to drop the first one's location. Older manifests
    that carry a single `stashCommit` still read correctly.
  - `integration-status` prints every stash, oldest first, instead of only the newest.

- [`271c280`](https://github.com/lisachandra/sandcastle/commit/271c28094904bc788ca3c646d430b750d60041fd) Thanks [@lisachandra](https://github.com/lisachandra)! - Reload `sandcastle.config.ts` while a run is in flight

  A batch can hold a worktree for hours, so a model that stops being usable — a
  promotional window closing, an entitlement lapsing, a provider retiring an id —
  meant abandoning the run and losing the conversation each phase had accumulated.
  The config file is now the switch: a running run re-reads it every 30 seconds and
  continues on what it says.

  - A running phase checks `sandcastle.config.ts` on a 30-second tick
    (`SANDCASTLE_RELOAD_CHECK_SECONDS` to change it) and aborts its in-flight
    attempt when the effective selection moved. The retry loop restarts it at once
    on the new selection: a reload is not a failure, so it neither backs off nor
    counts against `SANDCASTLE_PHASE_MAX_RETRIES`. The phase resumes the same
    session, and both resumable backends re-assert the model and effort on it.
  - Precedence is "changed wins", per step. The file's own resolution is compared
    before and after, so a step the edit did not touch keeps an explicit
    `--implement-model`, while a step whose config value moved takes the new value
    even over a flag.
  - The comparison is semantic, not mtime-based: a comment or formatting save is
    reported as applied and kills nothing. The timestamp is read at nanosecond
    resolution, because a same-millisecond rewrite looked untouched.
  - A config that fails to load is reported once per distinct error and ignored;
    the last good configuration keeps running.
  - `dir` and any step's `backend` cannot move mid-run and are refused with a
    "start a new run" message, since every path this process created belongs to the
    old directory and a stored session is only resumable by its owning backend.
  - A catalog edit applies by profile name, so lanes keep their assignment and
    follow the profile's new model. A deleted or renamed profile keeps its
    last-known values for the rest of the run, with one warning.

  Two latent bugs the reload would have made reachable are fixed alongside it:
  `--profile` naming an unknown catalog entry silently fell back to lane 0, and
  `--profile` was a no-op for a serial `queue run`.

  A completed implement phase no longer re-runs when the resolved model differs
  from the recorded one. That rule made an unrelated config edit — or a model whose
  promotional window closed — redo work that had already passed review. Only
  `--force` re-runs a finished phase; `--status` now prints the selection a phase
  actually ran on when it differs from the current config.

  `loadConfig` no longer caches the evaluated config module (`jiti`'s
  `moduleCache: false`), which is what makes a re-read see the file as it now is.

- [`0a308d1`](https://github.com/lisachandra/sandcastle/commit/0a308d13b419d09ab80b428e0afdea28979910aa) Thanks [@lisachandra](https://github.com/lisachandra)! - Bound agent phases with a wall-clock budget and persist zcode sessions write-through

  The zcode implement run for the game repo's issue [#365](https://github.com/lisachandra/sandcastle/issues/365) hung for six hours: the
  agent got stuck repairing a Windows file-locked `pnpm install`, then polled the
  wedged install in 10-minute background blocks. Every poll emitted tool events
  and the zcode wrapper emits 120s keep-alives, so upstream's idle watchdog never
  fired; no wall-clock budget existed; and when the process tree was finally
  killed externally, the captured zcode session id died with it because
  persistence ran only at attempt end.

  - Every marker-backed phase attempt (design/implement/review, planner,
    integration resolve/review) now runs under `SANDCASTLE_PHASE_BUDGET_MINUTES`
    (default 120, `0` disables). On expiry upstream's abort signal kills the
    agent's whole process tree (`taskkill /T /F` on Windows) and the phase throws
    `PhaseBudgetError`, which the retry loop treats as transient — the next
    attempt resumes the captured session via `--resume-session`.
  - Session ids now persist write-through: `fileLogging` gained an
    `onSessionCaptured` sink that fires the moment the raw stream announces the
    id, so an externally killed attempt still leaves a resumable session.
  - zcode model/effort selections are validated at agent construction against the
    same provider configs the wrapper injects (`ZCODE_BUILTIN/PERSONAL_PROVIDER_CONFIG_FILE`,
    desktop-install and `~/.zcode` defaults). An unregistered model, a disabled
    provider, or an unsupported reasoning effort now fails fast with the
    available ids in the message instead of surfacing mid-phase as the fatal
    「Provider Registry 中不存在 Model」. Conservative by design: unknown
    providers, unreadable configs, or empty models never block dispatch.
  - The zcode wrapper's legacy `part.*` tool path called a helper that was
    referenced but never defined; a terminal legacy tool event would crash the
    readline handler. The helper now exists, pinned by a stub-driven test.

- [`5521198`](https://github.com/lisachandra/sandcastle/commit/5521198457d682f7288c2a7922caa6b3374aedd0) Thanks [@lisachandra](https://github.com/lisachandra)! - Commit an issue's plan onto its branch

  The plan was written into a gitignored directory, so it existed only on the machine that ran the
  design phase: a worktree removal took it with them (see the junction fix in this release), and a
  later batch member chaining the branch had nothing to read.

  - The design phase commits `dir/plans/<issue>.md` on the issue branch, best-effort and staged by its
    own path so an agent's unrelated dirty edits are never swept in. A repo that keeps plans gitignored
    no-ops silently, exactly as before.
  - `countNewCommits` now excludes the plans path. Without that, the design phase's own commit would
    make a plan-only branch read as implemented work and start a review of nothing — `has commits` has
    to keep meaning `has implementation`.
  - `evaluateDesign` / `evaluateImplement` prefer the worktree's plan over the primary checkout's. The
    branch copy is the authority on what the issue was designed to do; a leftover file in the main
    checkout must not shadow it. The repo-root copy still answers when no worktree copy exists yet.

- [`21fa1e4`](https://github.com/lisachandra/sandcastle/commit/21fa1e4f5b680ae1b95906a94790f14c6ed33272) Thanks [@lisachandra](https://github.com/lisachandra)! - feat(queue): place blocked issues from their GitHub edges, and flag contradictory state labels

  With the parking buckets gone, a blocked issue had nowhere to be recorded. `queue bootstrap` now
  places it from the edges GitHub already has: it resolves each open blocker to the batch that owns it,
  and appends the blocked issue to the tail of that batch when exactly one batch owns all of them. A
  blocker may itself be a blocked candidate, so resolution is post-order — the chain is appended
  blocker-first, and each append lands behind the member that justifies it. An issue whose blockers
  span more than one batch, whose blocker has no batch of its own, or that sits in a `blocked-by` cycle
  is left unplaced with the reason printed, because position inside a batch cannot satisfy an edge
  across batches.

  `queue add` places a blocked issue the same way, without refusing it: an edge whose blocker is an
  earlier member of the same batch is satisfied by position.

  The batch gate is untouched. `sequences[].after`, `queue/gates.ts`, the GATED status, and "a member
  lacking `ready-for-agent` reads GATED and stops the batch there" all behave as before.

  `config.labels.readyForHuman` names the label (default `ready-for-human`) so `queue check` can catch
  the one contradictory pairing: an issue carrying both `ready-for-agent` and `ready-for-human` is
  reported once as drift and kept out of the unplaced list, because the dispatcher cannot tell which
  label to believe.

- [`c5edbc5`](https://github.com/lisachandra/sandcastle/commit/c5edbc5ac2e3a143241740014b01c20263424bbc) Thanks [@lisachandra](https://github.com/lisachandra)! - Make `queue run` cancellable with `Ctrl+C`, and add `queue cancel` to clear a dead run's residue

  Refs [#72](https://github.com/lisachandra/sandcastle/issues/72).

  `Ctrl+C` on `queue run` used to kill Node outright, which skipped every `finally`: the run lock, the
  per-batch locks, and the dispatch lease all survived the run. The next invocation then waited ten
  minutes for the lock and thirty for the lease, or refused with "Another checkout is dispatching this
  queue" — the exact complaint this addresses. Nothing in sandcastle handled `SIGINT` or `SIGTERM`.

  - The first `Ctrl+C` now cancels cleanly. The in-flight agent is aborted through the same signal the
    phase budget already uses, no further batch starts, `--parallel` lane children are sent `SIGTERM`
    and given a bounded fifteen seconds to exit, and the run lock, batch locks, and lease are released
    on the way out. A cancelled run exits `130` and lands nothing, so re-running resumes where it
    stopped. A second signal hard-kills immediately for a wedged agent.
  - A cancellation is never retried: `runPhaseWithRetry` rethrows it before the fatal-error check and
    its backoff ends as soon as the signal fires, so `Ctrl+C` is not swallowed by a 30s–300s sleep.
  - Residue now reclaims itself. Lock and lease payloads already recorded `host` and `pid` but nothing
    ever probed them; a holder on this host whose pid no longer exists is taken over immediately. The
    age window and TTL still govern a holder on another host, whose pid says nothing here. An
    unreadable lock file — a lock caught between `open` and `write` — is no longer stolen instantly:
    it is left alone for five seconds so a live writer is not robbed.
  - `queue cancel` clears what a run that is already gone left behind (closed window, crashed editor):
    the dispatch lease and every queue lock. It exits `0` when the checkout is clean and `1` when it
    kept something because its owner is still running, matching `queue check`'s convention that a
    script should be able to tell the two apart. `--force` clears a live owner's residue as a
    documented last resort. It never signals a process — a live run is stopped from its own terminal.

- [`fc2d5e0`](https://github.com/lisachandra/sandcastle/commit/fc2d5e001759c65a775f0f9f766d3464dd3ae8fd) Thanks [@lisachandra](https://github.com/lisachandra)! - feat(sandcastle): queue graph shows parallel lanes, not one serial chain

  `queue run --parallel <n>` runs up to `n` batches at once, but `queue graph` drew the manifest as a
  single run order — so the artifact a human reasons about the queue with could not show what the
  dispatcher would do. Batches that share a lane and the `after` gate or `R<n>` rule that separates
  them were both invisible.

  The graph now ranks batches by the rule set `selectNextBatch` enforces: an unmet `after` gate and a
  serialization-rule conflict are barriers, and nothing else is. Run order, member position, and live
  blockers are not, because the dispatcher does not treat them as waits. Each rank names the
  `agents.catalog` profile its lane would draw, resolved through `profileForLane` — the same function
  the pool calls, so a catalog shorter than the parallel limit wraps the way the run does instead of
  claiming later slots run nothing.

  Only rank 1's lane pairing is fixed. Slots are handed out in fire order, so a later batch takes
  whichever lane frees first; the page says that rather than inventing a pairing.

  `queue lanes` appear in all three renderings: a `subgraph` per rank in the Mermaid diagram (the
  compact one — `--issues` is the composition view, and Mermaid nests badly), a **Parallel lanes**
  section on the Markdown page, and a block before the edge list in the terminal preview.

  `queue.parallel` of 1 renders byte-identically to before, and the JSON payload gains `lanes` only
  when the queue is actually parallel. A parallel queue with no `agents.catalog` says so instead of
  naming a profile, because `queue run --parallel` refuses in that state.

  An `after` cycle now ranks its members together in one rank instead of recursing: they wait on each
  other, so neither ever fires, and counting the back edge would shift every downstream rank.

- [`cb06c8d`](https://github.com/lisachandra/sandcastle/commit/cb06c8d8bd67717e0676becec1f0b10e27fe308a) Thanks [@lisachandra](https://github.com/lisachandra)! - Live queue dispatch: `queue run` re-reads the batch order before each member

  The dispatcher held the member list it fired with as a frozen snapshot, so a follow-up a review
  registered mid-batch was invisible until the batch re-fired — and the re-fire's reuse path chained
  the reused member's pre-insertion branch as the next base, silently bypassing the inserted member
  for every member after it.

  - `queue run` re-reads the batch's member order before each member and resumes from the last
    processed one, so a follow-up registered after the in-flight member dispatches next, chained
    from that member's branch — inside the same invocation. Reused members still chain inline
    without forcing a re-read (no agent runs during reuse, so the manifest cannot change).
  - `queue add --after <m>` from a member worktree now anchors only at the review's own issue; any
    other anchor is refused (omit `--after` to append to the tail). From the primary checkout the
    anchor stays unrestricted, but an insertion ahead of a member that already completed is refused:
    that member is reuse-chained on its pre-insertion branch, and the newcomer would never enter
    the chain. Insertions ahead of dispatched-but-unfinished members are now allowed — live dispatch
    picks them up in the same run.
  - Chain containment is drift: `queue check`/`queue list` report a member branch that does not
    contain its predecessor's tip (with the `queue remove` + `queue add --after` fix in the line),
    and `queue run` warns once on the same condition at reuse time. `--strict-chain` or
    `queue.strictChain: true` aborts instead of warning.
  - `--max-issues` stops a batch whose tail grew mid-run once its budget is spent, instead of
    running unbudgeted members to the new end.

- [`f98fd36`](https://github.com/lisachandra/sandcastle/commit/f98fd36fed83104adc2ae7b52916dd6b26aea1c0) Thanks [@lisachandra](https://github.com/lisachandra)! - Parallel batch dispatch: `queue run --parallel <n>` with an `agents.catalog` of model + harness profiles

  `queue run` was strictly serial: it held the run lock for its whole lifetime precisely so two
  dispatchers could never overlap, and the only concurrency in the package was the legacy
  `--issue all` worker pool. Parallelism is now available _between_ batches — never inside one, since
  each member's branch is the next member's base.

  - `agents.catalog` in `sandcastle.config.ts` lists selectable `{ name, backend, model, effort?,
steps? }` profiles. Lane `k` runs `catalog[k % length]`, so assignment is deterministic and
    reproducible; a serial `queue run` uses `catalog[0]`, so both paths start from the same model.
    A catalog is validated at load time: duplicate names and a `backend` outside `agents.enabled` are
    refused with the profile named.
  - `queue.parallel` is the repository's allowance (default `1`). `queue run --parallel <n>` may only
    narrow it — asking for more is refused with an error naming the key instead of being clamped —
    and `--parallel` above `1` requires a catalog.
  - `--profile <name>` pins one profile for a single batch. It is refused together with
    `--parallel > 1`, where "which lane?" has no answer.
  - Each lane is a child `sandcastle queue run --name <batch> --once --profile <name>` process: a
    failed or blocked member exits its process, which would otherwise take sibling lanes down and
    interleave every log into one unreadable stream. Lane output goes to
    `.sandcastle/logs/batch-<batch>.<profile>.log` and the parent prints one line per lane event.
  - A failed lane is reported and its siblings keep running; `--max-issues` still refuses an atomic
    batch that would overshoot. Landing stays in the parent and runs serially over the batches that
    finished cleanly, so two compositions never race. A batch whose lane failed is not landed: its
    composition would describe a partial chain.
  - `--once` is a lane's entry point. It runs one named batch, skips pruning, gate promotion, and the
    hand-off, and exits `0` on completion — the serial loop's exit `1` means "the queue is exhausted",
    which a lane must not report.
  - Exit codes now distinguish the two failure kinds: a failed batch exits `1`, a failed hand-off still
    exits `2`. Under `--json`, each failure carries `kind: "dispatch" | "handOff"`, and a `--dry-run`
    pool emits the lane object it predicts (`kind: "lane"`, `dryRun: true`) instead of writing only
    human text to stderr.
  - A lane child refuses to start a pool of its own, so a forwarded `--parallel` can never make a lane
    spawn grandchildren against the same manifest and worktrees.
  - A `queue-batch-<name>.lock` is taken by every batch execution, so a hand-run
    `queue run --name <batch>` cannot collide with a lane while the parent holds the run lock.
  - A free lane now says why it is free. When the scheduler cannot fill a slot, the pool prints
    `⏸ N lane(s) idle: <reason>` with the scheduler's own explanation, and it distinguishes "the
    remaining batches are already in flight" (full utilization, not reported) from a real obstruction.
    `selectNextBatch` gained an optional `saturated` flag for that distinction; its existing reason
    strings are unchanged.
  - A parallel run closes with a summary: total duration, the share of it with every lane busy, and
    each batch's own elapsed time. Under `--json` that is one
    `{ kind: "pool", elapsedMs, saturatedMs, utilization, idleReasons, lanes }` object. A pool that
    fires nothing now reports the exhaustion reason exactly as the serial loop does, instead of exiting
    1 silently.
  - `lanes` is a per-slot account: each lane's busy time, idle time, and the batches it ran with their
    profiles. Lanes are now genuine slots — a freed slot is reused, so a third batch across two lanes
    runs in slot 0 or 1 instead of being numbered "lane 3". Batch numbering had made the lane a batch
    counter, which is why a per-lane report needed this fixed first; the human summary prints the
    per-lane lines only when one slot ran more than one batch.
  - Batches are never split or moved between lanes to rebalance: members are strictly serial, and a
    lane is a dispatch slot rather than an identity, so the summary reports under-utilization instead of
    silently rewriting the manifest order.

- [`f609330`](https://github.com/lisachandra/sandcastle/commit/f609330433a3d4bcd724f4ff6cc6ea79acb341b5) Thanks [@lisachandra](https://github.com/lisachandra)! - Reclaim a finished member's worktree immediately, and clean `.git` on demand

  Worktrees accumulated with nothing to remove them: `queue clean` was repo-wide and manual, and
  nothing pushed a member's branch, so deleting a worktree could be the last copy of the work.

  - `queue run --push-and-delete` pushes each member's branch and removes its worktree **as that
    member finishes**, not at batch or land time. The chain base is the previous member's branch
    (`sequential.ts` chains `nextBase = branchName`) and `queue land` merges a source's commit into its
    own integration worktree, so nothing downstream reads a member's worktree — a 31-member batch
    otherwise holds 31 full checkouts, each carrying whatever `setupCommands` installed.
  - Two guards, both deliberate: a member with uncommitted tracked paths keeps its worktree, because a
    review can leave corrections that exist nowhere else, and a failed push keeps it, because the push
    is what makes the worktree disposable. Neither is fatal — the member already finished.
  - `queue clean --batch <name>` narrows the selection to one batch's members, which is how a batch run
    before this change gets reclaimed. A `--batch` naming no sequence fails loudly rather than cleaning
    nothing.
  - `queue clean --prune-git` sweeps worktree registrations whose directory is gone, the debris a
    hand-deleted worktree leaves in `.git/worktrees`. It removes no worktree, and git decides what is
    prunable: a locked worktree's registration is git's to keep, which a hand-rolled sweep would delete.
    Every removal now prunes, not just the Windows `rmdir` path.

- [`141ebea`](https://github.com/lisachandra/sandcastle/commit/141ebeabedc995fd708ff96e0ab6d790a4debf8c) Thanks [@lisachandra](https://github.com/lisachandra)! - Resume agent sessions across phase retries for dirac and zcode

  A phase that died mid-run used to restart the agent from scratch on every
  retry: the retry loop re-invoked the provider with no memory of the session it
  had just lost, so all conversation context (explored files, decisions, partial
  work) was gone exactly when the provider was flakiest (closes [#39](https://github.com/lisachandra/sandcastle/issues/39)).

  - Both resumable backends now announce their session id on the stream (dirac's
    `task_started` JSON line, the zcode wrapper's `session_id` event), and
    sandcastle persists the last captured id per phase scope under
    `<.sandcastle>/sessions/`. The id is recorded even when the run fails — the
    failure case is exactly when resume matters.
  - The next attempt of the same phase offers the stored id back: upstream
    prechecks it via the provider's new `sessionStorage` and forwards it into the
    command (dirac `-T <taskId>`, zcode `--resume-session <id>` → the app-server's
    `session/resume`). A resumed run keeps the full conversation history and the
    wrapper still streams `desktop-continuous` events unchanged.
  - A session id the backend rejects as stale (pruned store, wrong worktree) is
    cleared so the following retry starts fresh instead of failing the same way
    forever.
  - Set `SANDCASTLE_NO_SESSION_RESUME=1` to disable resume entirely (fresh
    sessions on every attempt); unset it to restore the default behavior.
  - Other backends (pi, codex, claude-code, cursor, copilot, opencode) keep their
    current fresh-session behavior; wiring their upstream session storage is a
    follow-up.

- [`de94721`](https://github.com/lisachandra/sandcastle/commit/de947215dab3293f09d6300c43b9df4c381e3daf) Thanks [@lisachandra](https://github.com/lisachandra)! - Log `setupCommands` output instead of inheriting it on agent runs

  `setupWorktree` ran the setup command with `stdio: "inherit"`, so every install line landed in
  whatever terminal or log the caller owned. On a repository whose setup fetches places, checks out
  submodules, or builds the world, that is thousands of lines before the first phase prints
  anything — and the run's own progress scrolls out of reach.

  - Agent paths (`issue`, `issue all`, `issue-sequence`, `merge`, `merge-integrations`,
    `integration-resume`, `queue run`, `queue land`) now append setup stdout and stderr to a
    per-worktree log: `.sandcastle/logs/setup-issue-<worktree>.log` or
    `setup-integration-<name>.log`, with a `--- Setup started ---` header carrying the command and
    cwd, and rotation to `.1` past 5 MiB. The terminal gets one announcing line before the command
    and one summary with the duration and path after it.
  - A failed hidden setup prints the last 30 log lines before rethrowing, and `--ignore-setup`'s
    `SETUP_NOTE` cites the log path. A redirected child's error carries only
    `Command failed: <cmd>`, so without the tail a failed setup would point at a file and stop
    there.
  - `stdin` is ignored in `log` mode: a setup command waiting on a prompt fails instead of hanging
    an unattended run.
  - `--setup-output <inherit|log>` on every command that can run setup, plus `setupOutput` in
    `sandcastle.config.ts`. Precedence is flag, then config, then the command default: `log` for
    agent runs, `inherit` for a standalone `sandcastle setup` where a human is waiting on the
    output.
  - If the log cannot be opened, the runner warns and falls back to `inherit` rather than failing
    an environment over logging.
  - Under `--json`, setup's human lines go to stderr, so `queue run --json` no longer has setup
    chatter mixed into its JSONL on stdout.

- [`5c66b39`](https://github.com/lisachandra/sandcastle/commit/5c66b397f091fb6bbe4aca81ab23ea19103614f9) Thanks [@lisachandra](https://github.com/lisachandra)! - Single-session mode: design → implement → review as one continuous agent conversation

  The three phases were always three separate conversations. The implementer received the plan as a
  file and the reviewer received the diff, so each reconstructed reasoning it never witnessed — the
  plan's "why" was compressed into prose for a stranger, and the reviewer had no access to the
  decisions that produced the code it was judging.

  `--single-session` (or `agents.singleSession: true` in `sandcastle.config.ts`) chains the three
  phases through one session instead: design runs, the implementer resumes that conversation, and the
  reviewer resumes it again.

  - Only the session scope moves. Each phase keeps its own prompt, completion marker, state slot,
    phase budget, retry loop, and per-phase model/effort selection, so `--phase`, `--force <phase>`,
    `--resume`, budget enforcement, failure attribution, and the review landing gate behave exactly as
    in split mode. Split mode remains the default.
  - Split mode stores one session per phase; single-session stores one under `<issue>.session`, which
    is what makes each phase resume the previous one's conversation.
  - A broken link in the chain (a cleared, expired, or unreachable session) degrades to a fresh
    conversation for that phase with a warning, rather than failing the phase: the marker requirements
    are what define phase success, and they are unchanged.
  - Resume is a per-backend capability, so the mode is too. An explicit `--single-session` on a
    backend that cannot resume (`claude-code`, `codex`, `copilot`, `cursor`, `opencode`, `pi`) is
    refused with the offending phases named instead of silently running three separate conversations.
    A repository-level `agents.singleSession: true` default only warns and falls back to split mode,
    because a config default should not make the tool unusable on the backend the repo actually uses.
  - `--phase` and `--single-session` are contradictory and refused together: `--phase` isolates one
    phase, single-session exists to chain all three.
  - `--no-single-session` overrides a repository default for one invocation and is forwarded to
    parallel lanes, so a lane behaves like a serial run.
  - The prompts gained a `{{SESSION_NOTE}}` variable: empty in split mode, and in single-session mode a
    paragraph telling each phase that the plan, diff, or review subject is its own earlier work (write
    the plan for your future self; do not re-litigate the plan you wrote; review your own work
    adversarially rather than restating your reasoning as justification).
  - `planner`, `resolve`, and `integrationReview` are unaffected — they are not part of the issue phase
    chain.
  - Single-session mode announces itself once, before the first phase:
    `▶ Single session: design → implement → review (#<n>)`.

- [`043a4c4`](https://github.com/lisachandra/sandcastle/commit/043a4c4210624fbb048e2fa3a83fdc05607834d5) Thanks [@lisachandra](https://github.com/lisachandra)! - Harden persistent worktrees against stale bases and silent setup failures

  Persistent issue worktrees are reused across runs without ever moving their
  branch, so a branch cut days ago can run its phases and setup commands against
  a base that has long moved on — [#498](https://github.com/lisachandra/sandcastle/issues/498) burned its whole phase budget on an
  install bug main had already fixed, three commits behind.

  - New `countStaleCommits` git helper measures the behind direction
    (`HEAD..base`), and `runSingleIssue` warns when a worktree lags its base.
  - `ensurePersistentWorktree` says what base it is actually reusing a branch
    against: reusing an existing branch as-is drops the requested base on the
    floor, so a reused stale member now logs how far it lags instead of only
    surfacing later as a failed install.
  - `prepareIssueWorktree` rebases a clean, registered worktree onto its base
    before setup runs (dirty trees, conflicts, and non-worktree paths are left
    untouched with a warning). Opt out with `SANDCASTLE_AUTO_REBASE=0`.
  - A setup failure continued past under `--ignore-setup` is no longer swallowed:
    `setupWorktree` returns the flattened error and the runner injects it into
    every phase prompt as `{{SETUP_NOTE}}`, so the agent is told the environment
    may be broken instead of rediscovering it by spending its budget on free
    diagnostic work.

- [`1ab1d47`](https://github.com/lisachandra/sandcastle/commit/1ab1d4736324f905fe79f4f4278f035f9b0d9089) Thanks [@lisachandra](https://github.com/lisachandra)! - feat(sandcastle): resume agent sessions on pi, codex, and claude-code

  The three upstream-backed adapters kept `captureSessions: false`, so a phase that died mid-run
  restarted the agent from scratch on every retry. `closes [#43](https://github.com/lisachandra/sandcastle/issues/43)` continues the work in [#39](https://github.com/lisachandra/sandcastle/issues/39), which did
  this for dirac and zcode.

  Nothing about upstream needed building: it already ships `sessionStorage`, the resume flag in each
  `buildPrintCommand`, and a `session_id` stream event. The adapters were simply turning it off.

  - `createSessionCapture` now recognises each CLI's own announcement shape: pi's
    `{"type":"session","id"}`, codex's `{"type":"thread.started","thread_id"}`, and claude-code's
    `{"type":"system","subtype":"init","session_id"}`. The backends that cannot resume are
    deliberately still absent — storing an id for one would turn its fresh start into a hard failure,
    because upstream's precheck refuses any `resumeSession` on a provider with no storage.
  - `isStaleSessionError` now matches upstream's own refusal, `resumeSession "<id>" not found`. It is
    what the precheck throws before spawning anything, in both sandbox modes. Without the pattern the
    retry loop offers the same pruned id forever: a "not found" reads as transient, so the phase never
    fails and never progresses. Bare "not found" is still not a pattern — a missing binary says nothing
    about the session.
  - Session ids resume as `pi --session <id>`, `codex exec resume <id>`, and `claude --resume <id>`.
    No `--fork-session`: the phase runner continues the same conversation rather than branching it.

  The two stores keep their separate jobs. Sandcastle's store is the ledger — which session belongs to
  this phase scope, and which backend produced it, so a scope that switched backend starts fresh.
  Upstream's `findByIdOnHost` is the existence precheck — the CLI wrote the file, so only it can say
  whether the id still resolves. Taking either over the other would lose the scope binding or offer ids
  the CLI has pruned; neither replaces the other.

  `SANDCASTLE_NO_SESSION_RESUME=1` still disables resume entirely.

- [`5fb390b`](https://github.com/lisachandra/sandcastle/commit/5fb390b20744a0f2149ecfe12e04f4e8be645ff5) Thanks [@lisachandra](https://github.com/lisachandra)! - Run the suite with vitest instead of node:test

  The suite outgrew the hand-maintained file list in the test scripts — a new test file had to be
  appended to two scripts or it silently never ran — and node:test kept the reporting and slow-test
  ergonomics awkward (`--experimental-test-coverage`, per-file argv plumbing).

  - `pnpm test` in the package still typechecks first (`tsc -p tsconfig.test.json`, unchanged) and
    then runs the suite with vitest, discovered by glob (`src/**/*.test.ts`): a new test file runs
    without touching any script.
  - Test files import `describe`/`test`/`afterEach` from `vitest` instead of `node:test`;
    semantics are unchanged, including the per-file io/env reset through `registerTestHooks`.
  - `vitest.config.ts` pins `testTimeout` to 120s — the suite has intentional real-time tests that
    trip vitest's 5s default — and scopes discovery to `src`, so compiled copies under `dist/`
    never run.
  - `test:coverage` uses `@vitest/coverage-v8` instead of `--experimental-test-coverage`.

- [`d1ba706`](https://github.com/lisachandra/sandcastle/commit/d1ba706856431d30dc5d2bc9c600785ce4c68d1f) Thanks [@lisachandra](https://github.com/lisachandra)! - Serve plan-mode zcode account providers headless via host delivery

  Selecting `account:zai-start-plan/GLM-5.3-Flash` passed the model preflight
  but died at session/create with 「Provider Registry 中不存在 Model」: the
  wrapper spawns a standalone `zcode app-server`, and entitlement for plan-mode
  `account:*` providers is host-supplied protocol state — the desktop app
  pushes an entitled account snapshot to the agent and answers a runtime-header
  request before each model call, while a bare app-server starts with every
  plan provider unentitled (and its standalone credential-store mode is
  unreachable from the protocol bootstrap).

  The wrapper now plays that host role: for an `account:*` model selection it
  delivers `provider/updateAccountConfig` — an entitled snapshot for the
  selected provider, keyed to the injected builtin catalog's revision string
  (`zcode-builtin:<n>:<sha256(abs path)>`, which the registry compares before
  accepting a snapshot) — and answers `interaction/requestProviderRuntimeHeaders`
  from the shared zcode credential store (`~/.zcode/v2/credentials.json`):
  `start-plan` reads `zcodejwttoken` (falling back to
  `oauth:<accountType>:access_token`, matching the desktop's answer),
  `individual-coding-plan` reads the per-provider
  `account-provider:coding-plan:<id>:account:<identity>:api-key` entry.
  Credential values are decrypted in memory only (same AES-256-GCM scheme and
  `ZCODE_CREDENTIAL_SECRET` override as the CLI) and never logged; a missing
  credential surfaces as an actionable -32031 turn error. Other plan modes
  (team-coding-plan, off-peak, highspeed) respond non-applied with a clear
  message. The answer also carries the CLI's source identity headers
  (`User-Agent`, `HTTP-Referer`, `X-Title`, `X-Platform`, `X-Device-Mid`
  from `~/.zcode/v2/telemetry-state.json`, client language/timezone, OS
  category/version, app version) — the plan gateway's edge WAF rejects
  apiKey-only requests with business code 3012 "request has been blocked
  due to unusual activity", which is exactly what the desktop never hits
  because it always sends them. When `ZCODE_APP_VERSION` is unset (runner
  environments, unlike the desktop, don't set it), the app version falls
  back to the newest runtime dir under
  `~/.zcode/v2/runtime/provider/<platform>-<arch>/` — `ZCode/unknown` as
  the user agent gets the same 3012 block.

  The zcode preflight's account check now verifies the credentials that answer
  needs (key names only — store values are never inspected) instead of
  rejecting plan modes as desktop-only, so a selection that will fail mid-turn
  fails at dispatch with the missing key named.

- [`5ee50dd`](https://github.com/lisachandra/sandcastle/commit/5ee50dd2218f8e7a13d75fba222774a4d4d4c513) Thanks [@lisachandra](https://github.com/lisachandra)! - Add a `zcode` agent backend and generalize the readable digest.

  `--agent zcode` drives the ZCode CLI headlessly through its `zcode app-server` stdio
  protocol (the same wire protocol paseo's zcode provider speaks). Binary discovery order:
  `ZCODE_SANDCASTLE_BIN`, `zcode` on `PATH`, then the ZCode desktop app's bundled
  `zcode.cjs` (run via `node`). Auth is zcode's own OAuth, so no API keys are needed in
  `.sandcastle/.env`. Model ids are `"<zcode-provider-id>/<modelId>"` pairs from zcode's
  registry; `--reasoning-effort` maps to zcode's per-model thought levels (`xhigh` becomes
  `high`, since zcode has no `xhigh`). The repo's `sandcastle.config.ts` now defaults to
  `zcode` with all phases on `…/th/glm-5.3-flash`; `dirac` and `pi` remain available.

  The per-phase readable log digest is now backend-neutral: `diracDigestPath` →
  `digestPath`, and `<name>.dirac.log` → `<name>.digest.log`, streamed for both `dirac`
  and `zcode` runs.

### Patch Changes

- [`bee9587`](https://github.com/lisachandra/sandcastle/commit/bee95871f05ec3f668a4047b8691e3f0bf1611c5) Thanks [@lisachandra](https://github.com/lisachandra)! - fix(sandcastle): fail loudly when an automated commit is created unsigned

  On 2026-10-27 `main` held 9 unsigned commits out of 158, all from the three automated commit paths,
  and removing them needed a rewrite of 18 commits and a force-push. Nothing stripped a signature
  deliberately: the host said `commit.gpgsign=true`, the agent context's git did not see it take
  effect, and an unsigned result was never detected.

  Both halves are now closed. Each site asks git to sign on its own argv (`--gpg-sign`), so the
  signature no longer depends on ambient configuration surviving into whatever shell ran git; and each
  verifies the commit it created with `%G?`, because a flag asks and does not prove.

  `%G?` rather than `git verify-commit` is deliberate: `verify-commit` exits non-zero for a good
  signature made with a key the machine does not trust, so it would refuse a commit that _is_ signed.
  `G` and `U` are accepted; `N`, `B`, `R`, `X`, `Y`, and `E` are refused with what git reported.

  The failure is a distinct `UnsignedCommitError`, and the commit sites rethrow it rather than warn.
  Every other failure there is best-effort — an operator can make the commit by hand — but this one is
  not: the commit exists and is missing what the host policy requires, so continuing leaves exactly the
  state that cost the history rewrite.

  The policy is read, never assumed, from the effective `commit.gpgsign` (no `--local`, so git resolves
  precedence). That is what keeps the suite's throwaway repositories working: they set
  `commit.gpgsign=false` locally, which overrides this host's global `true`, and a hardcoded
  `required: true` would have made every one of them fail trying to sign without a key.

- [`6f28892`](https://github.com/lisachandra/sandcastle/commit/6f28892666f76a948113d1c2fc09e4554610c97a) Thanks [@lisachandra](https://github.com/lisachandra)! - fix(sandcastle): exit 130 when a cancel reaches the serial dispatch, and release its lock

  The cancellation plumbing landed in `sandcastle-queue-cancel.md`; two paths through it still broke
  the promise. Both are the same mistake in different places: a `CancelError` was treated as a failure
  to propagate instead of a cancellation to report.

  `runSequentialIssues` throws `CancelError` out of the member the signal aborted. The serial loop did
  not catch it, so it reached `main`'s generic handler, printed a dispatch failure, and exited `1` — a
  `Ctrl+C` that looked to a script exactly like a broken batch, which is the one thing a cancellation
  is not. The loop now returns the cancelled summary, so the exit code is `130` and the hand-off is
  skipped. A real failure still propagates, so its exit stays `1`.

  `--parallel` lane children run `queue run --once`, which holds the per-batch lock. A cancelled lane
  had the same problem and left that lock behind, because the throw skipped the release. It now exits
  `130` from inside the `try`, so the `finally` returns the lock on the way out.

  Also asserted, because they were claimed and never tested: the first signal names the escape hatch
  (`Ctrl+C again to hard-kill`) on the signal that can still act on it, and a failed dispatch releases
  the run lock rather than leaking it.

  Reclaiming residue after a hard kill is unchanged: `queue cancel` remains the one-command cleanup,
  and a lock or lease whose holder is on this host with a dead pid is still reclaimed immediately.

- [`0baeb80`](https://github.com/lisachandra/sandcastle/commit/0baeb80777876716afa99236875a0285d7e9f6fa) Thanks [@lisachandra](https://github.com/lisachandra)! - Make `queue clean`'s selection testable without reading this checkout's state
  `selectIssueWorktrees` called `isIssueComplete` and `getLatestReviewMarker`
  directly. The first reads `.sandcastle/state/<n>.json` from the checkout the
  runner stands in; the second shells out to `gh issue view --json comments`.
  Both ran for every registered worktree under `--landed`, so a unit test of the
  selection arithmetic could not run hermetically: it inherited whatever state
  directory the host happened to have, and on CI — where no state exists but one
  spec had left `state/5.json` behind — it reached for `gh` with no token and
  failed on a command it was never meant to call.

  - `selectIssueWorktrees` takes `isComplete` and `reviewMarker` as reader seams,
    defaulting to the real implementations, mirroring `selectIntegrations`'
    existing `readManifest` seam. `runQueueClean` keeps its behavior.
  - The `queue clean` spec supplies both readers, so its verdicts depend only on
    what it passes in. Two new specs cover the `--landed` reason, which had no
    test: an approved, complete issue is selected as `review APPROVED`, and a
    `BLOCKED` review is not a landing.
  - `run.test.ts`'s `--once takes no lease` spec now removes the state it
    approves. It was the leak that turned the unrelated `queue clean` spec red:
    its two sibling approval tests already cleaned up and this one did not.

- [`b288124`](https://github.com/lisachandra/sandcastle/commit/b28812488d111d6722f045816a224bf3308211c4) Thanks [@lisachandra](https://github.com/lisachandra)! - fix(sandcastle): one containment seam for runner-owned paths

  The runner creates, merges, and recursively deletes directories, and it had no module that owned the
  question "which directories may I delete?". The question was answered — or not asked — at each call
  site, so one unchecked field could reach a recursive delete and a Windows command interpreter.

  **One predicate, two adapters.** `within(root, candidate)` answers containment: it resolves both
  paths, folds case on Windows, and compares by path segment so `/a/bc` is not inside `/a/b`. It never
  touches the filesystem, so the whole property is a table test with no repo, worktree, or git. On top
  of it: `assertWithin` refuses with a message naming both paths, and the delete guard refuses unless
  the path is inside the state directories of the repository that owns the removal.

  **The integration manifest is validated on read.** It was `JSON.parse(...) as IntegrationManifest`, so
  a missing field became `undefined` in a path and a hand-edited one became any path at all. It is now
  zod-validated, `name` must satisfy the same pattern the CLI argument already did, and `worktree` must
  be **relative** — an absolute value replaces the root in `path.resolve`, which put an arbitrary
  directory in reach of the delete. A mismatch throws the wording the reader already used,
  `Integration manifest is invalid`, now naming the field.

  The recorded `worktree` is also checked to be inside **that integration's own directory**, not merely
  somewhere under the integrations root: the wider root would let one integration's manifest point at a
  sibling's worktree, so cleaning `a` would delete `b`.

  **Path builders refuse.** `integrationManifestPath`, the new `integrationLogPath`, and `markerPath`
  validate the name and assert containment, so all four sinks a name reached are fixed once rather than
  four times.

  **Deletes refuse paths the runner does not own.** `removeWorktree` and `completeWorktreeRemoval` take
  the guard as a required precondition, not an option, because their callers arrive from manifest fields
  and queue state that an agent inside a worktree can write.

  **The Windows delete is quoted.** `cmd.exe` re-parses everything after `/c`, so a directory name
  containing `&` split the command and the remainder ran at the operator's privilege. The path is now
  wrapped in double quotes with `^` doubled, asserted on the argument (`rmdirArgs`) rather than on a
  spawned process, so the spec means the same on every host. The `rmdir /s` fast path is unchanged: it
  deletes a junction itself without walking into its target, which is why it exists.

  `PrintCommand` and every public signature are unchanged apart from the guard's new required
  precondition. An operator-authored manifest that was silently accepted can now throw; that is the
  fix, and it is why this is a patch rather than a silent behaviour change.

  The guard answers containment only, not ownership. "Did the runner place this worktree?" stays with
  the family that can answer it — `selectIssueWorktrees` by equality with `worktreePathForBranch`,
  `integrationBasePath` by the manifest it refuses without — because re-deriving it at the delete would
  make every hand-built fixture register with git first and still prove nothing the caller did not
  already know. `registeredWorktrees` gained an optional `cwd` so a caller acting on another checkout
  asks that checkout, which is the part of the ownership question the seam could cheaply own.

- [`e6edd92`](https://github.com/lisachandra/sandcastle/commit/e6edd9291e91c6de5dc1dfb53d6dc351235ef2ee) Thanks [@lisachandra](https://github.com/lisachandra)! - Make `ZCODE_SANDCASTLE_DISABLE_SUBAGENTS=1` actually stop subagents. The opt-out answered `subagents/readRuntimeConfig` with `built-in-fallback`, which drops host and plugin agent profiles but leaves the app-server's built-in `general-purpose` and `Explore` types callable — it seeds them itself after merging. A design phase ran 18 `Agent` calls with the flag set ([#549](https://github.com/lisachandra/sandcastle/issues/549)).

  The wrapper now also puts `Agent` and its Claude-Code-compatible `Task` alias on `toolDenylist` for `session/create`, `session/resume` and `session/send`, so the tool is filtered out of what the model sees and a resumed phase is denied exactly like a fresh one. It also emits a wrapper note naming the denial, so a run log records whether the opt-out took effect.

- [`a6b3b29`](https://github.com/lisachandra/sandcastle/commit/a6b3b29509b3cfe88fe124ac035e9865e0120d2e) Thanks [@lisachandra](https://github.com/lisachandra)! - Drop rules-context dumps from the dirac log digest

  dirac emits `{"rules":[…]}` as assistant markdown every time it loads rules, and the digest wrote
  each one as its own block: 806 of 7,521 blocks in one integration run, ~90 KB of JSON in a file
  meant to be read. The dirac provider already filtered these from the terminal stream, so the digest
  renderer now applies the same filter and the two stop disagreeing about what is worth showing.

- [`02def8c`](https://github.com/lisachandra/sandcastle/commit/02def8cb1673a8cec7e97bcb2648df67de9a2a2d) Thanks [@lisachandra](https://github.com/lisachandra)! - Judge an integration's hand-off by what the branch carries, not by raw `git status`

  A composition could not finish: `integration-resume` failed with "Integration review left uncommitted
  changes" on a worktree whose only dirt was an untracked `pnpm-lock.yaml` inside
  `submodules/nexus-sync`, a file `pnpm setup` itself creates. The review's correction was already
  committed, so every retry re-ran the whole review agent — a full budget each time — to fail on the same
  surviving path.

  The gate and the classifier disagreed by construction: the gate read raw `git status --porcelain`, while
  `partitionDrift` used `--untracked-files=no` and suppressed exactly that state, so one function said
  "block" and the other "clean".

  - `partitionDrift` is now the single definition of drift. It classifies tracked edits and moved
    submodule pointers as blocking, submodule content dirt as noise, and untracked paths as
    branch-invisible. The new `submodulePointerMoved` compares the recorded gitlink with the checked-out
    commit, so a branch that re-points a submodule still blocks.
  - The hand-off gate consumes it, and quarantines post-review dirt unconditionally: that dirt is agent
    churn by construction. `quarantineDrift` keeps its meaning where it belongs — the pre-merge phase,
    where the dirt may be a human's in-flight work.
  - `reviewHead` records the tip a review approved, so a resume that finds `HEAD` unchanged skips the
    agent pass instead of spending another budget to reach the same commit.
  - Both integration prompts now receive `SETUP_NOTE`. `continueIntegration` had discarded the error
    `prepareIntegrationWorktree` returns, so a review ran blind against a broken environment. The
    formatter moved to `prompts/setup-note.ts` so the issue and integration paths cannot drift apart.

- [`c5d28ea`](https://github.com/lisachandra/sandcastle/commit/c5d28ea3d16c7770bda8b17290d64e9662bf4d2f) Thanks [@lisachandra](https://github.com/lisachandra)! - Keep the junction backup when a preserved entry collided

  `replaceDirectoryWithJunction` renames a real directory aside, junctions the link into the target,
  then moves the backup's entries across. An entry that could not be moved — its name already existed
  in the target — was deliberately left in the backup, and the very next statement deleted the backup
  recursively. The comment and the code disagreed, and the code won: the entry was destroyed silently.

  - The backup is now deleted only once it is empty. When entries remain, `linkSymlinks` keeps them and
    names the backup path, so nothing is lost without a word.
  - Covered by a test that collides a file against a directory. A file-against-file collision does not
    actually fail — renaming a file over an existing file succeeds and overwrites it on both platforms
    — so only a type mismatch reaches this path.

- [`02bd514`](https://github.com/lisachandra/sandcastle/commit/02bd5147660094a9a1b8e1c5996de51bbec656ee) Thanks [@lisachandra](https://github.com/lisachandra)! - Unlink a worktree's linked dirs before removing it

  `git worktree remove` walks directory junctions instead of unlinking them, so removing a worktree
  emptied the **target** of every linked dir and then failed with `failed to delete '…': Directory not
empty`. In the wild that destroyed the primary checkout's `.sandcastle/plans` when an integration
  worktree was reset: the plans were gitignored, so there was no git copy to restore from.

  - New `removeWorktree` is the only removal path: `resetIntegration`, `cleanupIntegration`, and both
    `queue clean` sites. On Windows it deletes the directory with `rmdir /s /q` and then runs
    `git worktree prune`; everywhere else — and on Windows when `rmdir` leaves the directory behind —
    it falls back to the unlink sweep followed by git.
  - `rmdir /s` deletes a directory junction or a file symlink itself and never recurses into its
    target, verified against both link kinds, so it needs no sweep at all. That matters because the
    sweep is not cheap: a worktree carries roughly 12,000 links, and walking them takes minutes per
    worktree.
  - New `unlinkWorktreeLinks` sweeps the **whole tree** and unlinks every link it finds, never following
    one. A root-and-state-dir-only sweep found 3 of roughly 12,000 links in the field, and the ones it
    missed — under `.workspace-links/**`, `.vscode/**`, and `node_modules/**` — are exactly what a
    recursive removal follows out of the worktree. A partial sweep is not a smaller fix, it is an
    unfixed one. Symlinks are unlinked as links and never traversed, so vendored submodule links go
    with the worktree and their targets are untouched.
  - `resetIntegration` no longer writes `aborted` / "Reset so the composition can be rebuilt from its
    sources." before it has removed anything. A failed removal now records the real error instead of
    claiming a reset that did not happen — the message that made the original incident hard to read.
  - Covered by a real-repository regression test (real git, real junctions) — including links nested
    outside the runner's own surface — plus a baseline test that pins git's destructive behaviour, so
    the unlink sweep can be reconsidered if git ever changes.

- [`b18c88e`](https://github.com/lisachandra/sandcastle/commit/b18c88e20158bac2679cb409cb464d7251ba6c46) Thanks [@lisachandra](https://github.com/lisachandra)! - `queue run --parallel --land` now hands a batch off as soon as it finishes, instead of after the pool drains

  A parallel run deferred every hand-off until the lane pool returned. Since a freed lane is refilled
  immediately, the pool keeps running until the queue is exhausted — so a batch that finished early
  waited hours, or the rest of the backlog, before its integration was composed and its pull request
  opened. Observed in practice: two batches completed at 4h37m and 5h09m into a run that was still
  working through a 41-issue sequence.

  - `runParallelPool` gained `PoolHooks.onCompleted`, called once per batch whose lane exited zero, in
    completion order, at the moment its slot frees up (`PoolHooks`, `runParallelPool`).
  - `QueuePool` (the test seam) now receives those hooks, so a stub can announce completions the same
    way the real pool does.
  - `runQueueParallel` enqueues hand-offs on a promise chain rather than awaiting them in a loop: one
    composition runs at a time, in completion order, while the remaining lanes keep working. The chain
    is awaited after the pool returns, so the run still reports every hand-off result and its exit
    code.
  - Completions the hook did not announce — a lane that answered a cancel inside the grace window, or a
    pool implementation reporting only its final list — are queued after the pool, deduplicated against
    the hook's batches so no batch is composed twice.
  - The dispatch lease now spans the pool and every hand-off in one `finally`, so a pool that throws
    still releases it. The run lock stays narrower: it covers dispatch, and a composition no longer
    holds it.
  - Cancellation still starts no further hand-offs, but a composition already under way is allowed to
    finish rather than being abandoned half-composed.

- [`c5edbc5`](https://github.com/lisachandra/sandcastle/commit/c5edbc5ac2e3a143241740014b01c20263424bbc) Thanks [@lisachandra](https://github.com/lisachandra)! - Release the queue's locks and lease when a sequential batch fails, instead of exiting past them

  Refs [#72](https://github.com/lisachandra/sandcastle/issues/72).

  `runSequentialIssues` called `io.exit(1)` from inside the dispatch path when a member was blocked or
  failed. `io.exit` is `process.exit`, which does not unwind: `runQueueRun`'s `finally` was skipped, so
  an ordinary member failure leaked the run lock, the batch lock, and the dispatch lease exactly as
  `Ctrl+C` did. The next run then waited out the ten-minute lock window and the thirty-minute lease
  TTL. The failure is now thrown, so the locks and lease are released and `main`'s error handler prints
  the same message and exits `1` — the exit code is unchanged.

  A cancelled phase is also reported as a cancellation rather than as whatever error interrupted it: the
  operator asked for the run to stop, so the invocation must exit `130` and must not send them looking
  for a bug that is only the stop.

- [`043a4c4`](https://github.com/lisachandra/sandcastle/commit/043a4c4210624fbb048e2fa3a83fdc05607834d5) Thanks [@lisachandra](https://github.com/lisachandra)! - Treat a phase attempt as complete when its completion marker exists on disk

  A phase attempt that hit the wall-clock budget (or failed) after the agent had
  already written its completion marker was rejected into the retry loop, whose
  first act clears the marker — destroying the evidence that the phase had
  finished and re-running it. `runMarkerPhase` now checks the marker in the error
  path: cleared at attempt start, so its presence is proof this attempt completed,
  and the attempt resolves instead of retrying.

- [`e6edd92`](https://github.com/lisachandra/sandcastle/commit/e6edd9291e91c6de5dc1dfb53d6dc351235ef2ee) Thanks [@lisachandra](https://github.com/lisachandra)! - Validate ZCode reasoning effort against the selected model’s declared levels rather than a global list. Keep the requested level when resuming a session on a different model, so Codex can use `medium` even after a GLM run.

  Recognize standalone review markers wrapped in inline backticks. On resume, check for the committed plan after restoring the worktree and record phase failures against the phase that actually ran.

- [`bfb5342`](https://github.com/lisachandra/sandcastle/commit/bfb5342c0c5825b201eb27ae72976a18c5816d7d) Thanks [@lisachandra](https://github.com/lisachandra)! - Run every agent phase through one phase module

  Five places hand-assembled the same stack — clear the scoped marker, build the agent, run one attempt with
  file logging that carries the session id, retry transient failures while resuming the captured session, then
  refuse to call the attempt finished unless the marker exists: the three issue phases, the integration conflict
  resolver, and the integration review. They now share `runPhase`.

  The seam takes a _builder_ rather than an attempt object. `reloader.step("design")` and
  `watchStep(reloader, "design")` must be evaluated inside the retry closure: a config reload aborts the
  attempt, and the restart has to see the new selection with a watcher baselined on it. Reading them once would
  freeze the model at the first attempt, which is the exact failure the reload path exists to prevent.

  Two behaviour changes fall out of the shared contract:

  - The conflict resolver and the integration review now return their `SandboxRunResult` instead of
    `Promise<void>`. Nothing in the orchestrator reads it — a resolver's success is its marker and the clean
    merge that follows — but discarding the result was what let those two sites drift from the issue phases in
    the first place.
  - The issue phase table replaces three near-identical runners. Design's plan-handoff assertion and review's
    "no commits, nothing to review" gate are expressed as `after` and `shouldRun` on their rows, so the loop
    over phases carries no phase-specific branches.

  The planner is deliberately not a caller: it runs with `Output.object`, which changes what the attempt
  returns, so it is a different contract rather than a fifth instance of this one.

  `--phase`, `--force`, `--resume`, prompt files and args, marker naming, and the `PhaseState` on-disk shape are
  unchanged.

  The published `evaluateDesign`, `evaluateImplement`, and `evaluateReview` keep their signatures and now
  delegate to the one rule table. They are marked `@deprecated` in favour of `evaluatePhase` with an
  explicit `PhaseEvaluationInput`, because the new form takes one input object and returns the decision
  and its reason together instead of writing through a mutable `reasons` argument. Deprecating rather
  than dropping them keeps this a patch: the refactor's goal was one implementation of each rule, not a
  narrower public surface, and removing an export that reached consumers through `export * from
"./evaluate.js"` would be a breaking change that the refactor does not otherwise need.

- [`c5d28ea`](https://github.com/lisachandra/sandcastle/commit/c5d28ea3d16c7770bda8b17290d64e9662bf4d2f) Thanks [@lisachandra](https://github.com/lisachandra)! - Resolve the runner's state paths against the primary checkout

  Every state path — `logsDir`, `plansDir`, `stateDir`, `integrationsDir`, and the markers directory —
  derived from `process.cwd()`, while only the queue manifest redirected to the primary checkout. An
  agent whose cwd was a worktree therefore minted state inside that worktree. In the incident that
  surfaced this, a designer ran `mkdir -p .sandcastle/markers && touch
.sandcastle/markers/341.design.completed` with cwd set to the worktree, and the runner then failed
  with `completion marker not found at <primary checkout>/.sandcastle/markers/341.design.completed`: the
  worktree had the marker, the runner looked in the checkout that owned the run.

  - New `stateRoot` resolves through git: a linked worktree reports the same `.git` common directory as
    its primary checkout, and its own toplevel is not that directory's parent, so that difference is
    what redirects. A run from the checkout itself, or from a subdirectory of it, is unchanged —
    deliberately, since the runner is normally invoked from the repository root.
  - `repoRoot` still means the process working directory, so `inPrimaryWorktree()` keeps its meaning.

- [`f4775f5`](https://github.com/lisachandra/sandcastle/commit/f4775f5e939fa95da85ecba973ae5ff5af888634) Thanks [@lisachandra](https://github.com/lisachandra)! - Stop provider commands being assembled out of unescaped strings

  Every provider built its `PrintCommand.command` by interpolating values into one string. A model id,
  an effort, a wrapper path, and — the dangerous one — a session id resumed from disk all went in
  unguarded, and upstream spawns the result through `sh -c`. A session id is chosen by the agent on its
  own stdout, persisted, and interpolated again on the next retry, so a prompt-injected agent could put
  `; rm -rf …` there and it would run as a command.

  `src/child-process.ts` is now the one place commands are built:

  - `CommandSpec` is a program plus an argument list, never a pre-joined string.
  - `shellQuote` single-quotes one value for POSIX shells (`'` → `'\''`); `toShellCommand` quotes every
    argument by construction, so no call site formats a command itself. dirac, zcode, and the marker
    wrapper all go through it.
  - `runCommand` spawns argv with no shell at all, which is what `countNewCommits` now uses: it was the
    package's only remaining shell-string git call, and it interpolated a `--base`/config/state-file ref.
  - `assets/agent-wrapper.sh` evaluates exactly the one payload argument (`bash -c "$1"`) instead of
    re-joining `"$*"`, which destroyed the argument boundaries the quoting exists to preserve.

  Session ids are also validated at the boundary rather than trusted downstream. `isValidSessionId`
  accepts a bounded token (`^(?!-)[A-Za-z0-9._:-]{1,128}$`) and both capture and store reject anything
  else. The leading-dash exclusion is not cosmetic: a dash-prefixed value is read as an option before it
  ever reaches a shell, and zcode's `parseArgs` ignores unknown flags — so `--dangerously-skip-permissions`
  captured as a session id would have silently escalated the next attempt.

  `--base` and `--model` are likewise rejected at the CLI when they are not a ref or a model id, so an
  operator typo cannot become a command-shaped value in the first place.

- [`2aa32d3`](https://github.com/lisachandra/sandcastle/commit/2aa32d353fc190ed6ec95921623ec463f0455489) Thanks [@lisachandra](https://github.com/lisachandra)! - refactor(sandcastle): run every queue subcommand through one injected context

  `queue/commands.ts` and `queue/ops.ts` are the layer that composes the queue's modules, and it was
  the only layer that took nothing as a parameter: `readQueueManifest()`, `fetchLiveQueueState({ … })`,
  and `unmetIntegrationGates({ … })` ran at their module-global defaults, output went through
  `console.log`, and a halt went through `io.exit`. Nothing outside the process could make it behave
  and nothing inside could observe it, so the behaviors a human depends on had no suite at all.

  They now take a `QueueContext` — read, fetch, evaluate gates, transact, write, print, exit — built
  once at the CLI edge. `main.ts` passes it explicitly; `runQueueCommand`'s parameter is optional and
  defaults to the same constructor, so the published signature keeps working.

  No subcommand, flag, message, exit code, or byte on stdout changes. Two suites cross the new seam:
  `commands.test.ts` drives `queue check`'s 0/1/2 exit codes, `queue list --json`, and the
  disabled-queue split from canned live state; `ops.test.ts` asserts each mutation as the (message,
  manifest) pair the transaction settled on, replacing a fixture that relocated the manifest by
  mutating the global config and stubbing git.

  The `--json` shapes are pinned rather than assumed. `emitJson` gained a `pretty` flag so the document
  subcommands (`list`, `check`, `graph`, and the disabled-queue answer) keep their two-space indent, and
  the JSONL streams keep one compact record per line; the context fake mirrors `emitJson` exactly,
  because a fake that always emitted compact JSON would accept either shape and let the indent disappear
  unnoticed.

  Also fixes `queue promote --apply`, which `help.ts` documents and `ops.ts` implements but which
  `cli.ts` refused: the `--apply` guard written for `queue bootstrap` and `queue migrate` did not list
  `promote`, so the bulk form of a gate promotion was unreachable. The single-gate form was
  unaffected.

- [`cc20553`](https://github.com/lisachandra/sandcastle/commit/cc205531cd9989a9c24e88659abd45599c52da5b) Thanks [@lisachandra](https://github.com/lisachandra)! - Keep one batch in one lane, judge same-host locks by the process table, and let a non-queue command draw lane 0

  Three defects found by running the queue for real.

  - **A batch that grew mid-run could be re-fired into a second lane.** The scheduler reserved
    _issues_, so a batch whose review registered a follow-up still had an unseen member and read
    READY while its lane was still inside it. A freed slot then started a second child for the same
    batch, against the same worktrees and branch names — both raced the completion markers, the
    pushes, and each other's commits. `selectNextBatch` now takes the set of batches a pool is
    running and refuses to offer any of them to another lane; a serial run passes nothing, so its
    re-fire of a grown batch is unchanged.
  - **A same-host lock was stolen on age even when its owner was alive.** A batch lock is held for the
    whole batch and nothing renews it, so a long batch's lock passed the ten-minute window on every
    run. On this host the process table is the authority: a live pid is refused however old the lock
    is, a provably dead pid is reclaimed immediately, and only a lock from another host — which this
    checkout cannot probe — falls back to the age window.
  - **`integration-resume` and `merge` refused to start when models were declared only in
    `agents.catalog`.** Those commands have no lane to draw from, so they now fall back to lane 0's
    profile, the same one a serial `queue run` applies. An explicit `--model` still wins.

- [`f609330`](https://github.com/lisachandra/sandcastle/commit/f609330433a3d4bcd724f4ff6cc6ea79acb341b5) Thanks [@lisachandra](https://github.com/lisachandra)! - Let a member with nothing to review finish, and give each integration a unique worktree name

  Two ways a batch could never settle.

  - A member whose implementation produced no commits of its own had its review recorded `skipped`, and
    `skipped` was read as terminal nowhere: `isIssueComplete`, `evaluateReview`, the integration source
    resolver, and the hand-off guard all required exactly `done`. Such a member could never be complete,
    so `runSingleIssue` threw "implementation and review must both complete" and every `queue run`
    re-ran it. `runReviewPhase` now records `noCommits: true` with the skip, and the new
    `isReviewComplete` treats `done`, or `skipped` **with that flag**, as terminal. The flag is
    load-bearing: `skipped` is also the fresh-state value for every phase, so accepting it bare would
    let a run that died between implement and review pass as reviewed.
  - `git worktree add` registers a worktree under the **basename** of its path, and every integration
    used `<name>/worktree` — so they all registered as `worktree` and git disambiguated them into
    `worktree4`, `worktree5`, and so on. The directory is now named after the integration. A manifest's
    recorded path wins, and a `worktree` directory left by an earlier run still resolves, so an
    in-flight composition is not orphaned by the change.

- [`b1e7d71`](https://github.com/lisachandra/sandcastle/commit/b1e7d71399675bbbbb4b95c4e1c72ad977825451) Thanks [@lisachandra](https://github.com/lisachandra)! - Stop `rmdir`'s own output from killing a worktree removal mid-way

  `removeWithRmdir` piped `cmd /c rmdir /s /q` through `execFileSync`, which buffers a child's output
  against a 1 MiB `maxBuffer`. `rmdir` prints one line per path it cannot delete, and on a worktree with
  submodules that overflowed: the `ENOBUFS` kill arrived roughly two minutes in, with the tree
  half-deleted — `.git` gone, everything else still there — and the throw was swallowed by the
  deliberate `catch`, so nothing was reported.

  That state is unrecoverable through the old path. `removeWorktree` then fell through to
  `unlinkWorktreeLinks` and `git worktree remove`, and git refuses a path it cannot validate
  ("cannot remove working tree: '<path>/.git' does not exist"). The worktree could never be removed, and
  every retry repeated the same two minutes of silent work. To an operator it looked like a hang.

  - `rmdir`'s output is discarded rather than buffered (`stdio: "ignore"`), so a noisy delete can no
    longer be killed for talking. Nothing read that output; the existence check decides.
  - The delete is bounded by a timeout, turning an unbounded one into a reported failure.
  - A removal whose `.git` marker is already gone is completed as a plain recursive delete, since git
    will not remove a path it cannot validate — otherwise the half-deleted state is a dead end.
  - The slow fallback now says so before it starts, because walking a submodule worktree's links takes
    minutes and a silent command reads as a hung one.

- [`c534264`](https://github.com/lisachandra/sandcastle/commit/c534264aece5d2542edd805dc3166f68af2d2ad5) Thanks [@lisachandra](https://github.com/lisachandra)! - Gate every `queue serve` request, and refuse a malformed percent-escape instead of dying

  `startQueueServer` served the queue page and its two JSON endpoints on loopback with no request gate,
  and one branch could throw out of the HTTP handler:

  - `resolveStatic` called `decodeURIComponent` outside a `try`. `GET /%` throws `URIError`, the
    exception escaped the `createServer` callback, and the process died — reachable with no credentials
    from any page the developer visits, via a `no-cors` image request to `127.0.0.1:<port>`.
  - `request.method` was never inspected, so `POST /api/queue` was answered as a GET with a `200`.
    `Origin` and `Host` were unchecked, so a cross-origin `fetch` could read private issue titles and
    batch notes, force uncached `gh` calls through `?refresh=1` (spending the token budget the cache
    exists to protect), and a DNS-rebinding page was same-origin with the API.
  - `--host` accepted any non-empty string, so leaving loopback exposed the endpoints silently.

  One gate now runs before routing and before the view cache is touched:

  - A percent-escape that does not decode is a `400`; the server keeps running.
  - A non-`GET` method is a `405` with `Allow: GET`.
  - A present `Origin` must be this server's own (`http://<bound host>:<port>`), else `403`. A request
    with no `Origin` — a navigation, a `curl`, an image request — is still served, because browsers
    omit it for those.
  - A `Host` that is not the bound address is a `403`. That is the rebinding defence; a default-port
    client may omit the port, but the host itself must match.
  - No CORS header is ever sent, since one would undo the origin check.
  - `queue serve --host <non-loopback>` now prints one warning naming the exposure instead of leaving
    it to be inferred from the flag.

  The static containment check is unchanged and still refuses `..%2f`, `%2e%2e%5c`, `C:/…`, and
  `//server/share`; the crash was the decoder, not the guard.

- [`acdd0c7`](https://github.com/lisachandra/sandcastle/commit/acdd0c764e548707a9a8166abb3344c243dd9e7c) Thanks [@lisachandra](https://github.com/lisachandra)! - chore(sandcastle): adopt the shared lint preset, with a baseline for existing code

  `pnpm lint` ran oxlint with no configuration, so it applied oxlint's defaults and none of the rules
  the rest of the workspace enforces. This adds `oxlint.config.ts` built from `@isentinel/eslint-config`,
  scoped for a Node package rather than a Roblox game (`roblox: false`, `type: "package"`,
  `react: true` for the `web/` viewer, `test.vitest`).

  Two dependencies came with it. `eslint-plugin-n` is an optional peer the preset needs once the Node
  ruleset is active. The override on `@typescript-eslint/utils` is the same one the monorepo carries:
  `eslint-plugin-arrow-return-style-x` pins 8.39.0, whose flat-config wrapper reads `FlatESLint` off
  `eslint/use-at-your-own-risk` — a name ESLint 10 removed — so the plugin threw at load. 8.65.0 falls
  back to `ESLint` and loads.

  The source predates the preset, so `sandcastle/baseline` switches off the rules it violates instead
  of rewriting 154 files to satisfy them. That is a judgement about scope, not a claim the code is
  correct: the same rules stay enabled for new code, and each disabled entry names work that is still
  outstanding. Autofixing was tried first and rejected — the `vitest/consistent-test-it` fix rewrote
  `test` to `it` without the matching import, leaving 622 type errors.

  `assets/**` is ignored because those two scripts ship verbatim in the published tarball, and
  `oxfmt/oxfmt` is off because `pnpm lint` already runs the formatter CLI over the same tree.

- [`f609330`](https://github.com/lisachandra/sandcastle/commit/f609330433a3d4bcd724f4ff6cc6ea79acb341b5) Thanks [@lisachandra](https://github.com/lisachandra)! - Stop re-creating a skipped member's worktree, and let a cleaned branch resolve

  A batch re-fired after `queue clean` re-created a full checkout for **every** member it only meant to
  skip, which undid the cleanup that asked for it. The skip path needs the branch, not the worktree: the
  next member is cut from the branch, so nothing there reads the worktree. The recreation is gone.

  - A member whose branch survives only on `origin` now counts as landed. `branchTip` resolves
    `refs/heads/<b>` and then `refs/remotes/origin/<b>`, and `ensureLocalBranch` tracks the local branch
    from the remote before it is used as a chain base. This is the hole a cleanup opens itself: push the
    branch, drop the local copy, and a local-only check would re-run work that is safe on the remote.
    `queue land`'s drift check reads a branch head the same way, so a pushed-then-dropped member still
    resolves for `staleComposition`.
  - The issue worktree root now resolves against `stateRoot` like every other state path. It was the one
    path still rooted at `process.cwd()`, which made `queue clean` run from inside a linked worktree
    treat every registered worktree as foreign and silently keep all of them.

- [`bae4b8b`](https://github.com/lisachandra/sandcastle/commit/bae4b8bd6e13d871b944233c431d5818f3207a87) Thanks [@lisachandra](https://github.com/lisachandra)! - fix(queue): read a version 1 manifest instead of refusing it

  `readQueueManifest` threw on `version === 1` and told the reader to run `queue migrate --apply`. That
  is unusable from the one place it matters most: the manifest resolves against the **primary**
  checkout, so a worktree created from a pre-migration base reads the shared v2 file with its older
  compiled code — and that older code refused it. `queue list` and `queue check` therefore failed in
  exactly the worktrees that still needed to read the queue, and the failure named a command the old
  build does not have.

  The read now translates a v1 file through `migrateQueueManifest` — the same implementation
  `queue migrate` writes with, moved to `queue/translate.ts` so `manifest.ts` can call it without a
  module cycle, and re-exported from `queue/migrate.ts` so import sites are unchanged. There is still
  exactly one translation.

  A read never writes: `updatedAt` in the returned object is regenerated and the file is untouched until
  `queue migrate --apply`. A v1 batch with no `mergeName` cannot be translated without guessing which
  integration it becomes, so it is refused by name with the `--assign` instruction — the same refusal
  `queue migrate` gives.

  The schema version is unchanged at 2, and `queue migrate` remains the only write path. Fixing a fold so
  it no longer leaves an empty `roles: {}` on the folded batch is part of the same change: the empty
  record is schema-valid, so it would have been written into the committed manifest as if someone had
  cleared the roles deliberately.

- [`0baeb80`](https://github.com/lisachandra/sandcastle/commit/0baeb80777876716afa99236875a0285d7e9f6fa) Thanks [@lisachandra](https://github.com/lisachandra)! - Stop a single note latch from swallowing every later wrapper note
  The zcode wrapper's `emitNoteOnce` was gated by one process-wide flag, so the
  first note to fire muted all the rest for the run. On a host without the ZCode
  desktop app, `resolveProviderConfigEnv` fires first and unconditionally — it
  could not find a packaged catalog — which consumed the flag before anything
  else could speak.

  The note that mattered is the resume fix-up's: when a resumed session's model
  does not register the requested reasoning level, the wrapper keeps the
  session's own level and says so. Under the shared latch that explanation was
  dropped exactly when it was needed, so an operator saw a phase quietly ignore
  `--reasoning-effort` with no diagnostic. The same flag also muted the account
  provider-config notes, which are the only clue when plan-mode models fail to
  resolve.

  - The latch keys on the message instead of being a single boolean, so the
    "do not repeat this note" guarantee is per-note rather than global. Repeated
    setup notes still collapse; distinct notes all survive.
  - The `keeps the session's level when the model does not register it` spec now
    reproduces the Linux CI condition on every host: it removes
    `ZCODE_BUILTIN_PROVIDER_CONFIG_FILE`, `ZCODE_PERSONAL_PROVIDER_CONFIG_FILE`
    and `LocalAppData` so the setup note is guaranteed to fire first, then
    asserts both notes reach stderr. Removal folds case, because Windows treats
    the env as case-insensitive and deleting one spelling left the other in
    place — the reason this only failed on the Linux leg.

- [`62ec0a8`](https://github.com/lisachandra/sandcastle/commit/62ec0a8ad6ec61ecff662aa3fda9e993fa0402ee) Thanks [@lisachandra](https://github.com/lisachandra)! - Disable subagent spawning in headless zcode runs via `ZCODE_SANDCASTLE_DISABLE_SUBAGENTS=1`

  Sandcastle agents talk to the real zcode app-server, which loads subagent
  definitions from `~/.zcode/agents` and the worktree's `.zcode/agents` — so a
  headless issue run could spawn subagents (extra plan-quota spend, wandering
  runs nobody is watching). With the new env var the wrapper advertises
  `subagentRuntimeConfigEnabled` and answers `subagents/readRuntimeConfig` with
  the built-in-fallback snapshot: zero runtime profiles AND no plugin agent
  definitions, so the session has no subagent types at all. Behavior is
  unchanged unless the env var is set.

  The stub app-server now issues the client-bound preferences/definition
  requests up front and captures the wrapper's answers (`STUB_RUNTIME_PREFS_FILE`),
  with e2e tests pinning both branches.

- [`614fb32`](https://github.com/lisachandra/sandcastle/commit/614fb32276a8dc33501eb88fe296e6e89fb2ef39) Thanks [@lisachandra](https://github.com/lisachandra)! - Give zcode runs dirac-level log parity and desktop-app visibility

  Three gaps between a zcode issue run and a dirac one:

  - Tool calls were invisible. The wrapper reduced every tool part to
    `{name, state}` and dropped input/output, and neither the provider nor the
    digest renderer had a branch for those lines — so even a successful zcode
    run produced a near-empty `issue-N.digest.log` while dirac's showed
    `> Executed: <command>` with exit code and output. The wrapper now emits a
    `detail` excerpt (input/command, output, error, capped at 400 chars) on
    terminal tool states, the provider maps them to upstream's typed
    `tool_call` events, and the digest renders them dirac-card-style:
    `> bash (completed)` + the detail body.
  - Wrapper notices (permission auto-answers, user-input cancels) only went to
    stderr; they now also flow into the stream as `{type:"note"}` lines, which
    land in the raw `.log` via upstream's stdout tee.
  - Sessions were created with `persistence:"deferred"`, which zcode only
    persists after a completed turn — a crashed run left nothing in the store,
    so the session was invisible in the ZCode desktop app. The wrapper now
    creates sessions with `persistence:"immediate"` (and re-enables title
    generation), so runs appear under their workspace even when they die
    before the first turn completes.

- [`68d1e3f`](https://github.com/lisachandra/sandcastle/commit/68d1e3f94cc639a0f4e494347e9f5aafdeba6ae8) Thanks [@lisachandra](https://github.com/lisachandra)! - Inject ZCode's provider-config env when spawning the bundled CLI outside the desktop app

  `zcode app-server` aborts at startup with 「无法定位 CLI ZCode Built-in Provider Config」
  when it is launched from a bare shell: the CLI resolves its built-in provider catalog
  relative to its own entrypoint (`entry_dir/provider/zcode-builtin.json`), which only
  exists inside the desktop app layout, and the desktop app normally hands the CLI the
  real path via `ZCODE_BUILTIN_PROVIDER_CONFIG_FILE` / `ZCODE_PERSONAL_PROVIDER_CONFIG_FILE`
  env. Sandcastle runs hit this on the first design phase of every issue (e.g. game repo
  issue [#397](https://github.com/lisachandra/sandcastle/issues/397)).

  The zcode wrapper now mirrors the desktop app: when those env vars are not preset it
  points the bundled CLI at the packaged catalog
  (`<LocalAppData>/Programs/ZCode/resources/config/provider/zcode-builtin.json`, with
  platform equivalents) and at `~/.zcode/v2/provider_config.json`; preset values pass
  through untouched.

- [`258decf`](https://github.com/lisachandra/sandcastle/commit/258decffb1224a02978a23e2c1173e2755618573) Thanks [@lisachandra](https://github.com/lisachandra)! - Resume a zcode session on the configured model instead of the session's original one
  `session/resume` restores the selection persisted with the session and has no
  `model` param (`sandcastle-zcode-resume-schema`), and its `thoughtLevel` param —
  still forwarded until now — is never applied by the app-server's resume path.
  So every resumed attempt silently continued on whatever model and reasoning
  level created the session, no matter what the config asked for. With per-step
  models, `agents.catalog` profiles, or a `queue run --parallel` lane hand-off,
  that meant a phase could finish on a model nobody selected — a resumed retry of
  an unimplemented design step would run on lane 0's model, and a model change
  (`evaluateImplement` restarts implement when the model changes) could never take
  effect across a resume.

  - The wrapper now re-asserts the requested selection on a resumed session
    through the app-server's session-scoped mutators, after `session/subscribe`
    and before `session/send`, so the first turn already runs on it:
    `session/setModel` when the resumed `providerId/modelId` differs (it carries
    the reasoning level too), `session/setThoughtLevel` when only the effort
    differs. A matching selection sends nothing.
  - Both mutators pass `persistAsWorkspaceLastUsed: false`, so a sandcastle run
    never rewrites the ZCode desktop app's last-used model for the workspace.
  - The `thoughtLevel` key is dropped from the `session/resume` request: it was
    accepted by the schema but never applied, so it only suggested an effect it
    did not have.
  - The stub app-server now models the real behavior — a resume returns the
    session's own persisted selection and ignores the requested effort, and
    `session/setModel`/`session/setThoughtLevel` mutate the live selection — so
    wrapper tests cover the mismatch, effort-only, already-matching, and
    nothing-requested paths.

- [`2d5820c`](https://github.com/lisachandra/sandcastle/commit/2d5820c7cc83237786e10f514ac95c5f1c108f73) Thanks [@lisachandra](https://github.com/lisachandra)! - Fix zcode session/resume rejection that looped the review phase forever

  The zcode wrapper forwarded a root `model` key in its `session/resume` params,
  but the real app-server's resume schema rejects that key ("Invalid params —
  (root): Unrecognized key: \"model\"") — `session/create` accepts it, so only
  resumed attempts failed. When a phase failed after capturing a session (game
  repo issue [#398](https://github.com/lisachandra/sandcastle/issues/398)'s review phase), every retry then resumed the stored session,
  hit the rejection within ~2s, and repeated forever: the error matched neither
  the fatal-error patterns nor the stale-session patterns, so the store never
  dropped the id, and the retry log printed only the error's first line
  ("zcode exited with code 1:"), hiding the cause.

  - The wrapper's resume path no longer sends `model`. The resumed session's model
    is re-asserted afterwards through `session/setModel`, because the app-server's
    resume path restores the persisted selection and ignores the request's
    `thoughtLevel` — so the resumed run still ends up on the requested model and
    effort (the `thoughtLevel` key is no longer forwarded, since it had no
    effect).
  - The stub app-server mirrors the real resume schema (rejects `model`), and
    the wrapper test asserts the resume params carry no model.
  - A resume rejected as "invalid params" / "unrecognized key" now counts as a
    stale session: the store is cleared so the next attempt starts fresh.
  - Failing wrapper paths flush stderr before exiting (pipe writes are async;
    `process.exit` could drop the only copy of the real error) — this is what
    made the console error look empty.
  - The retry warning keeps up to four lines of the error instead of only the
    first, so "zcode exited with code 1:" is followed by the actual cause.

- [`293feb3`](https://github.com/lisachandra/sandcastle/commit/293feb366c311113ae0ebb82e2524cecbb83fa56) Thanks [@lisachandra](https://github.com/lisachandra)! - Give zcode runs a near-infinite in-turn retry budget

  The zcode app-server abandons a model request after 10 retries by default
  (~11 attempts with a 2s–60s backoff), so a flaky provider endpoint still failed
  the whole sandcastle phase once zcode gave up and emitted `turn.failed`.

  The wrapper now injects `ZCODE_MODEL_RETRY_MAX_RETRIES=100000` into the
  app-server environment when the variable is unset — at zcode's 60s backoff cap
  that budget spans years, and zcode still honors `Retry-After` for rate limits.
  Preset values pass through untouched (same pattern as the provider-config env
  injection), so a caller can dial the budget down per run.

- [`62ec0a8`](https://github.com/lisachandra/sandcastle/commit/62ec0a8ad6ec61ecff662aa3fda9e993fa0402ee) Thanks [@lisachandra](https://github.com/lisachandra)! - Keep zcode runs alive through long pure-thinking stretches

  The wrapper's keep-alive heartbeat (the line that feeds @ai-hero/sandcastle's
  600s idle watchdog) was re-armed by every `model.streaming` event — including
  `reasoning_delta`, which the wrapper deliberately drops from stdout. A model
  that thought in an unbroken reasoning stream (glm-5.3-flash at max effort
  thinks > 10 minutes) therefore emitted no stdout for the whole stretch, and
  upstream killed the phase with `AgentIdleTimeoutError: Agent idle for 600
seconds` mid-thought. This is the design-phase failure seen on
  rocket-powered-blox-cars [#174](https://github.com/lisachandra/sandcastle/issues/174): 32 minutes of healthy thinking, zero
  `keep-alive` lines, one 600s idle kill.

  Only stdout-producing events re-arm the heartbeat now: reasoning deltas and
  deduplicated tool snapshots keep the heartbeat live during thinking, so
  keep-alives reach upstream every 120s no matter how long a thinking stretch
  lasts. The interval is tunable via `ZCODE_SANDCASTLE_HEARTBEAT_MS` (min 100ms)
  for testing.

  Also pins, as an e2e test against the stub app-server, that a `/goal` prompt
  prefix is delivered to `session/send` verbatim: sandcastle drives zcode
  through the app-server protocol, which does not interpret slash commands
  (only `zcode -p` does), so `/goal` on sandcastle prompts is model-visible
  plain text — it does not activate zcode's goal system and does not affect the
  idle watchdog.

- [`da99174`](https://github.com/lisachandra/sandcastle/commit/da99174681ce69626a24faffc1e2d4a4acb09713) Thanks [@lisachandra](https://github.com/lisachandra)! - Read the zcode 3.18 credential-store format so plan-mode lanes authenticate

  zcode 3.18 migrated `~/.zcode/v2/credentials.json` to `enc:v2:<os|env>:<fingerprint>:`
  records under a random 32-byte key held in the OS keyring (or a managed secret for
  headless servers). The wrapper only understood `enc:v1:`, so it handed the _ciphertext_
  to the plan gateway as the api key; the gateway answered 401 with an empty body and
  every `account:zai-start-plan` lane died on its first model attempt.

  - Both schemes are read (the keyring binding is loaded from the installed desktop app's
    `app.asar.unpacked`, exactly where the CLI keeps it), and a v2 record's embedded
    fingerprint is cross-checked before decrypting, the way the CLI does.
  - A record that cannot be opened is now _skipped_, never offered as a credential: the
    header answer is `headersApplied: false` with an actionable message, so a turn fails
    loudly instead of sending ciphertext to the gateway. Diagnostics name credential
    _keys_ only, never values.
  - The runtime-header handler is async so the store can be resolved on demand; a handler
    rejection is still answered, so a turn cannot hang waiting on it.
  - The stub app-server gained an opt-in runtime-header probe (`STUB_REQUEST_RUNTIME_HEADERS`),
    and `src/providers/zcode-credentials.test.ts` pins the invariant end to end: decrypted
    plaintext is offered, v1 keeps working, undecryptable/absent stores are refused, and
    ciphertext never appears in a header answer.

## 1.1.0

### Minor Changes

- [`de50ea6`](https://github.com/lisachandra/rbxts/commit/de50ea642f54498e182028cb13f1438777bd8f29) Thanks [@lisachandra](https://github.com/lisachandra)! - Add `queue clean` to prune worktrees and integrations

  Nothing else in the command group removed `.sandcastle/worktrees/sandcastle-issue-<n>`, so issue and
  integration worktrees accumulated forever. `queue clean` is the one place that answers "what is safe
  to delete?", from live GitHub state plus the queue manifest rather than from file timestamps:

  - `--closed` an issue whose GitHub issue is closed, `--landed` a member whose review is APPROVED,
    `--stale` a worktree with no manifest placement and no live issue, `--integration-worktrees` a
    composition that reached a terminal status, `--all` every one of those.
  - `--drop-branch` also deletes the `sandcastle/issue-<n>` branch, `--reset` drops a terminal
    integration's worktree, branch, and manifest so it can be composed again, `--force` removes a
    worktree that is dirty or mid-merge, and `--dry-run` / `--json` report the plan first.

  It keeps any worktree that is still open and unapproved — cleaning is never a way to cancel work by
  accident — and never touches the primary checkout. Only `sandcastle/issue-<n>` branches at the
  runner's own worktree path are candidates, so a hand-made worktree is left alone.

- [`e134522`](https://github.com/lisachandra/rbxts/commit/e13452242e87121480310deebbe57a6bfb70d7b3) Thanks [@lisachandra](https://github.com/lisachandra)! - Make the integration merge commit hook-proof, stop a failed hand-off from pruning its own batch, and
  let a review continue the batch it came from.

  - `integration.mergeSubject` (default `chore(integration): integrate {source}`) and
    `integration.verifyHooks` (default `false`) own the merge commit that composes an integration. The
    subject is conventional by default and the merge passes `--no-verify`, because a consumer with
    commitlint refused the old `Integrate <source>` subject and left the merge uncommitted.
  - A merge that fails with no unmerged paths is abandoned (`git merge --abort`) and recorded as
    `blocked` with the real error, instead of surviving as `conflict-resolution-required` and sending a
    conflict-free merge to the resolver.
  - `queue run --land` prunes a batch only when its hand-off completed. A failed land no longer removes
    its members from the manifest — which was drift, and left `queue land --name <batch>` unable to
    resolve a batch whose integration still needed composing. The Land hint is read back after the
    prune, so it never names a batch that is gone.
  - `queue land` refuses a hand-off whose composition predates the batch's tail (`staleComposition`): a
    batch that grew a member after composition would otherwise open a PR that closes an issue whose
    commits it does not carry.
  - Review prompts now name the batch: `queueRulesForPrompt({ batch })` tells a review to continue a
    running batch with `--sequence <that batch>` — `queue run` re-fires the batch and chains the new
    member's branch — while the composed integration phases are told a follow-up cannot join an
    already-composed batch. Both prompt files also prefer fixing a small in-scope finding on the branch
    over filing it as a new issue.
  - `QUEUE_RULES` is injected only into the phases whose prompt references it, and the default review
    skills include `sandcastle`, so a review reads the queue contract rather than guessing at it.

- [`6b92c4d`](https://github.com/lisachandra/rbxts/commit/6b92c4d2e86230e1f066fc84a3447f8ef3cb8497) Thanks [@lisachandra](https://github.com/lisachandra)! - Rebuild a composition that no longer matches its batch with `queue land --recompose`.

  - `queue land` compares the integration manifest against the batch before handing it off, so
    divergence is caught before a resume re-merges the stale sources. Divergence is the batch's tail no
    longer being among the composed sources, a recorded source the batch no longer carries, or a member
    branch whose head moved after it was merged.
  - The refusal names the fix instead of `integration-abort`. That advice never worked: an aborted
    manifest was still resumed, so the same tail mismatch came straight back.
  - `--recompose` drops the composition (worktree, branch, manifest) and rebuilds it from the batch's
    current tail, in one command. A composition that did not finish — `blocked`, or any status short of
    landed — is rebuilt too, which is what made a failed merge unrecoverable.
  - `resetIntegration` is the new lifecycle command behind it: it marks the manifest `aborted` with a
    reason, removes the worktree and the integration branch, then deletes the manifest. Member branches
    are untouched, so resume still skips finished members.
  - `integration-status` prints the same comparison as a `Divergence:` block, so a batch that drifted
    says so when you inspect it rather than when you try to land it.

- [`ca61532`](https://github.com/lisachandra/rbxts/commit/ca6153228349442c8112314d8fcf69a43759cebc) Thanks [@lisachandra](https://github.com/lisachandra)! - Prompt contract: one injected completion block, and a review told what to fix

  Behaviour changes:

  - `{{COMPLETION}}` replaces the completion paragraph that was copied into all six prompt files. It
    is rendered by `src/prompts/completion.ts` with the marker path already interpolated, so no prompt
    has to carry a nested placeholder. `agent.test.ts` fails any prompt file that stops referencing
    it, and `{{MARKER_DIR}}`/`{{MARKER_PATH}}` are no longer prompt arguments.
  - The planner is passed only the arguments `plan-all.md` reads (`COMPLETION`, `READY_LABEL`).
    `BASE_REF`, `BRANCH`, `ISSUE_NUMBER`, `ISSUE_TITLE`, `PLAN_PATH`, and `SKILLS` were provided and
    never referenced, which the runner reported on every planning run.
  - `review-issue.md` no longer restates the follow-up contract. It named "missing tests" as
    follow-up material ten lines above the injected rule that calls a missing test a fix-here, so the
    file argued with `{{QUEUE_RULES}}`; the injected block is now the only owner of that rule.
  - `review-integration.md` gives `{{QUEUE_RULES}}` its own heading instead of indenting it under
    "Run relevant validation after corrections", and states the human-merge rule once.
  - `implement-issue.md` asks for the plan once instead of three times, and `plan-all.md` states its
    output rules once; the duplicated closing instructions are gone.
  - `docs/skills/sandcastle/SKILL.md` states the `after`-gate truth table's behaviour instead of
    reproducing it — `queue list` prints the state — and compresses the runner's dispatch guarantees.

- [`6ddba91`](https://github.com/lisachandra/rbxts/commit/6ddba91546434a64ca0df39db1f46786c607a3dd) Thanks [@lisachandra](https://github.com/lisachandra)! - Fail `queue run --land` when a hand-off failed, instead of reporting it only on stderr.

  - Exit 2 once a requested hand-off failed, after the loop has finished everything it can. Exit 1
    still means nothing could fire — an unknown `--name`, or no READY batch — so a scripted caller can
    tell the two apart. Dry runs and budget stops keep their current codes.
  - The failure is printed as a summary with a retry line: which batches failed, why, and
    `pnpm sandcastle queue land --name <batch>`. A failed land no longer exits 1 for the wrong reason,
    which hid "the queue needs a human" behind "there was nothing to run".
  - Under `--json`, every hand-off attempt emits `{ handOff: { batch, ok, error } }` alongside the
    per-decision object, and a failed invocation emits a `failures` summary.

- [`b40526e`](https://github.com/lisachandra/rbxts/commit/b40526e81a1cb0e6810192f67b98bf23b490766f) Thanks [@lisachandra](https://github.com/lisachandra)! - Review verdicts: what `BLOCKED` means, and where the full suite is owed

  Behaviour changes:

  - `review-issue.md` defines the two verdicts. `APPROVED` is a branch that is right; `BLOCKED` is a
    branch that is wrong — a failing test, an unmet criterion, a finding left unfixed. A check the
    reviewer cannot finish inside its budget is neither: it runs the largest honest part, reports the
    command, the wall time, and what stayed unverified, and lets the verdict follow the code. That gap is
    what turned a 1100-second suite meeting a 300-second tool budget into a batch-wide abort.
  - The same section says how to run a suite a repo documents as slow — detached, with a log, then poll —
    so a kill at the harness timeout reads as a missing run instead of a failing one.
  - A `missing validation` entry in the review comment now names the command it ran, its wall time, and
    what stayed unverified.
  - `review-integration.md` owns the full-suite run: once per batch, on the composed branch, detached and
    polled, with its wall time reported. The composed branch is what ships, so it is where the unbounded
    run belongs.
  - `plan-prompt.md` asks a plan to label every validation command `agent` or `operator`, so a manual
    Studio spot-check stops reading as something the branch owes.
  - `implement-issue.md` covers lint alongside build for pre-existing unrelated errors, and asks for the
    report rather than silence.

- [`f231346`](https://github.com/lisachandra/rbxts/commit/f231346b96ad7139813107b0a2f37b38e9e065e8) Thanks [@lisachandra](https://github.com/lisachandra)! - A follow-up goes to the batch that owns the seam, and a contract contradiction is filed as itself

  - `queueRulesForPrompt` now opens the registration contract with an ownership step: search the
    manifest for the files and modules the finding names, and register the work against the batch
    that already owns them instead of appending it to the running one. A finding that needs a
    subsystem the reviewed issue never touched is a new ticket, owned by the batch that owns that
    subsystem — not a follow-up to the issue that found it.
  - The contract also requires a contradiction to be filed as its own ticket naming the ticket it
    contradicts (and whether that ticket is being amended, with the ADR named), and a duplicate search
    before filing a second issue.
  - `--after <this-issue>` is now conditioned on this issue being the batch's **last** member:
    inserting before a member that already ran leaves that member's branch behind the insertion, and
    `queue land` then refuses a tail that moved. A tail growing faster than the head is named as the
    signal to prefer `--gated` over appending.
  - `plan-prompt.md` gains a Contracts obligation: read the **closed** decision tickets and ADRs the
    modules you will touch cite, name the queue batch that owns them, and stop at the readiness gate
    when the issue as written would contradict one.
  - `implement-issue.md` forbids building a second of anything that already exists — a ticket issuer,
    an admission barrier, a store adapter, an envelope validator — and asks the implementer to
    re-read the closed acceptance criteria its modules cite before the final commit.
  - `review-issue.md` gains a **Contract conformance** checklist section and a rule that `APPROVED` on
    a branch contradicting a closed contract is correct only when the contradiction is filed as its
    own ticket; `review-integration.md` checks the composed batch against the closed contracts its
    members cite and against every other batch's membership.
  - `docs/skills/sandcastle/SKILL.md` mirrors all of it, so a manual review reads the same contract as
    an agent.

- [`bf8fcc5`](https://github.com/lisachandra/rbxts/commit/bf8fcc541cfce23f0cee949687d8d4d74c2dd138) Thanks [@lisachandra](https://github.com/lisachandra)! - A deferred-by-design follow-up is APPROVED, not BLOCKED

  - `review-issue.md` verdict now says what [#442](https://github.com/lisachandra/rbxts/issues/442) taught us: a branch that is right for its scope is APPROVED once every deferred slice is filed as a follow-up issue, queue-registered, and listed — the batch continues and the next member chains this branch. BLOCKED is reserved for a branch that is itself wrong and must not chain, and the prompt says the batch stops at a BLOCKED member.
  - `queueRulesForPrompt` ties the verdict to placement: `--sequence <batch> --after <this-issue>` when the follow-up directly continues the reviewed issue, plus the APPROVED-vs-BLOCKED rule in the shared registration block. The running-batch paragraph carries the same `--after` hint.
  - `docs/skills/sandcastle/SKILL.md` mirrors both rules so manual reviews and agents read the same contract.

- [`c30ca17`](https://github.com/lisachandra/rbxts/commit/c30ca17ae24634fc02b1062b5d9be1e87e67df62) Thanks [@lisachandra](https://github.com/lisachandra)! - Registering a queue member ahead of an already-dispatched one is now refused

  `queue add --sequence <batch> --after <m>` throws when any later-position member of that batch
  has a `.sandcastle/state/<n>.json` — the marker the runner writes when it dispatches an issue —
  because each member's branch becomes the next member's base: an insertion ahead of a dispatched
  member leaves that branch behind the insertion and `queue land` refuses the moved tail. This is
  the harness-level guard behind the prose contract that already forbade it; the prompt text now
  says the harness enforces it.

  The refusal names the dispatched member, the batch, and the fix: append to the batch tail
  instead (omit `--after`), or register the work gated. Tail appends and gated/human placements
  are untouched, and dry-run reports the same refusal without writing.

- [`2b83228`](https://github.com/lisachandra/rbxts/commit/2b83228cf81324347b442057ee54ed0f1750743d) Thanks [@lisachandra](https://github.com/lisachandra)! - fix(sandcastle): prune a batch's members when GitHub closes them, not when the hand-off succeeds

  `queue run` pruned every member whose review was APPROVED as soon as a hand-off completed, so opening
  a pull request deleted the batch's record while that pull request was still open. Closing it without
  merging then lost the only list of what still had to land, and the still-open members reappeared as
  "not placed in the queue" drift.

  Pruning is now keyed on the merge. A member leaves the manifest when its issue is CLOSED, checked once
  per invocation before anything is selected, so a composed batch keeps its members — and its place in
  the queue — until the pull request actually lands. An emptied batch still has its `after` gates
  cleared in the same transaction, and `--keep-entries` still suppresses the whole pass.
  `mayPruneLanded` is gone with the hand-off gate it expressed.

- [`fab6357`](https://github.com/lisachandra/rbxts/commit/fab63570021d959f7ac8623e9086029bbbb284a7) Thanks [@lisachandra](https://github.com/lisachandra)! - Extend the mid-chain registration guard ([#503](https://github.com/lisachandra/rbxts/issues/503)) to batch redefinitions: `queue sequence --name X --issues ...` now refuses a redefinition that moves or drops a member which has already been dispatched. Dispatched members form the prefix the run already executed, and each member's branch is the next member's base, so a reorder leaves their branches behind the new order and `queue land` refuses the moved tail. The refusal names the first offending member and the fix — keep dispatched members first, in run order, and add new work after them (or register it gated). Refuses inside the manifest transaction, so a rejected redefinition writes nothing.

- [`c30ca17`](https://github.com/lisachandra/rbxts/commit/c30ca17ae24634fc02b1062b5d9be1e87e67df62) Thanks [@lisachandra](https://github.com/lisachandra)! - Serialization rules can now be retired, so a queue can be brought back to "no drift"

  `queue rule --delete --name <R#>` removes every rule carrying that name (one name may cover
  several issue sets), `--issues <a,b>` matches the rule whose sorted issue set is exactly that,
  and both together intersect. The command goes through the normal locked manifest write, prints
  each rule it retired, and exits non-zero naming the rule when nothing matches — it never
  silently no-ops. `--delete` is now accepted for `queue rule` (it stays reserved to `queue
sequence` otherwise), and the required-args gate only demands `--issues`/`--reason` when not
  deleting.

  The sorted issue set remains the add key, so narrowing a rule is retire-then-redeclare rather
  than an upsert: re-declaring a name with a narrower set still appends, which is exactly the
  append-only wart this unblocks cleaning up. A spec covers add → retire → re-declare narrower →
  drift zero.

### Patch Changes

- [`9a3acbc`](https://github.com/lisachandra/rbxts/commit/9a3acbc0e5ed4a7d72a86ed0cdc56c9fd2ebb41f) Thanks [@lisachandra](https://github.com/lisachandra)! - Stop a batch's own serialization rule from blocking its re-fire

  `queue run` re-read the manifest after every batch but could not act on what it read: `ruleConflicts`
  counted a rule whose already-dispatched issues were members of the candidate batch itself, so any
  batch holding two members of one `R<n>` rule conflicted with its own membership and could never
  re-fire. A review that registered a follow-up into the batch that had just run therefore never got to
  run it — the dispatcher silently fell through to the next READY batch. A rule now only conflicts when
  it couples the candidate with a _different_ batch.

  Two supporting changes:

  - `queue run` no longer falls through silently. When the batch it just ran grew members it cannot run,
    it stops and names that batch and the reason instead of starting unrelated work;
    `--continue-anyway` restores the old fall-through.
  - A landed member is skipped on a re-fire even when its worktree is gone, restoring the worktree from
    the branch. The branch is the durable artifact and the worktree is disposable, so pruning worktrees
    can no longer turn a re-fire into a full re-run of approved work.

  `queue check` now also reports a rule that couples two members of one batch, which position already
  serializes, so the rule is not mistaken for protection it does not provide.

- [`2b83228`](https://github.com/lisachandra/rbxts/commit/2b83228cf81324347b442057ee54ed0f1750743d) Thanks [@lisachandra](https://github.com/lisachandra)! - fix(sandcastle): keep an issue's commits when an implement re-run adds none

  The implement phase recorded only the commits the sandbox made during that single run, and replaced
  whatever the state already held. A re-run that found the work already on the branch therefore wrote
  an empty list over the record of the run that did it, and `isIssueComplete` — which required a
  non-empty list — reported a finished issue as unfinished. The phase evaluator disagreed, because it
  counts the same thing from git, so the issue was skipped by nothing, re-dispatched forever, and left
  its batch unable to empty.

  Recorded commits are now combined with the ones a run produces instead of replaced, and the phase logs
  when a run added nothing, so the log no longer reads "Commits: 0" over a branch that has three.
  `isIssueComplete` falls back to counting the branch's commits against the state's base ref when the
  recorded list is empty, which also repairs states that were already blanked without hand-editing them.

- [`06436c9`](https://github.com/lisachandra/rbxts/commit/06436c96029aac835871c8179d2134aca67da4a2) Thanks [@lisachandra](https://github.com/lisachandra)! - Fix [#504](https://github.com/lisachandra/rbxts/issues/504): `queue prune --closed` was unrunnable. The parser gate reserved `--closed` for `queue clean` and rejected every other subcommand, while prune's own contract requires `--closed` — the command could never parse. The gate now exempts exactly that shape; `queue prune --all` and every other flag-batch mismatch stay refused.

## 1.0.0

### Major Changes

- [`1e03696`](https://github.com/lisachandra/rbxts/commit/1e03696ad5a585ed11b19f199ec125e6d899e68b) Thanks [@lisachandra](https://github.com/lisachandra)! - Give the queue a landing step, and one name per batch. A batch's `name` is now its integration name
  (`sandcastle/integration/<name>`) — the v1 split between a short code and a separate `mergeName` was
  two namespaces for one thing — and `afterMerge` is now `after`, so the manifest schema is version 2
  and `readQueueManifest` refuses a v1 file by name. `sandcastle queue migrate` translates one: it
  prints every rename, fold, and remapped `after`/`joins` value as a proposal, writes it only with
  `--apply`, and refuses to guess at a batch v1 left unnamed unless `--assign <old>=<integration-name>`
  supplies it. Two v1 batches that claimed one integration now fold into a single batch (member order
  preserved, dropped notes reported) instead of being coordinated by prose.

  `sandcastle queue land --name <batch>` closes the seam between "the agents finished" and "it is on
  main": it composes the batch on its integration branch — conflict resolution and the integration
  review are agents, and an unfinished composition resumes rather than restarting — then prints the
  `git push` and `gh pr create` commands, or runs them under `--create-pr`. The PR body carries one
  `Closes #<n>` per member, so merging it closes the batch's issues natively, which in turn clears
  their `blocked-by` edges for later batches. The merge itself stays human: nothing in sandcastle runs
  `gh pr merge`. `queue run --land` lands each batch it dispatches, `queue land --finish` removes a
  batch whose members have closed and clears the `after` references pointing at it, and
  `queue sequence --delete` refuses while another batch still waits on the batch being deleted. Dangling
  `after` references are reported as drift by `queue list` / `queue check`.

  Every batch already branched from `--base`, so nothing stacks on an unlanded integration; the docs,
  help topics, and the bundled skill now say so in one place, and `queue bootstrap` proposes batch names
  in the `<scope>-work` shape an integration name needs.

  This is a breaking change for any existing `sandcastle.queue.json`: run `sandcastle queue migrate
--apply` (adding `--assign` for batches v1 left unnamed) before the next `queue list`.

### Minor Changes

- [`1f3808d`](https://github.com/lisachandra/rbxts/commit/1f3808d6a888aa53336ddeae0c926afb3a608417) Thanks [@lisachandra](https://github.com/lisachandra)! - Add a `sandcastle queue` command group (`add`, `sequence`, `rule`, `remove`, `list`, `check`) backed by a git-tracked `sandcastle.queue.json` manifest (path configurable via `queue.file` in `sandcastle.config.ts`). GitHub issues stay canonical for issue state; the manifest records batch composition/run order, serialization rules, and gates. `queue list` renders a live READY/GATED view with drift detection, and `queue check` exits non-zero when the queue and GitHub disagree. Review prompts now register follow-up issues via `sandcastle queue add` and verify with `sandcastle queue check` instead of hand-editing consumer markdown queue docs.

- [`961e488`](https://github.com/lisachandra/rbxts/commit/961e488799cffb34c21bd30a08f5ce56df085571) Thanks [@lisachandra](https://github.com/lisachandra)! - Add `sandcastle queue graph`, the queue rendered for a human: batches as nodes in run order, with edges for `afterMerge` gates, `serialized` rules, and live cross-batch blocked-by links. Mermaid is the default (GitHub draws it natively in files, issues, PRs, and comments), `--format json` prints the payload for tooling, `--format ascii` previews it in a terminal, `--write <path>` emits a timestamp-free Markdown page a CI drift check can diff, `--comment <n>` posts that page to a tracker issue and updates its own comment on re-run, and `--expand-issues` draws each batch as a subgraph of its members. The command is read-only and never writes the manifest.

- [`3478558`](https://github.com/lisachandra/rbxts/commit/347855819faadfa4ddbd90009657192a1cc3e8ac) Thanks [@lisachandra](https://github.com/lisachandra)! - Give every command its own `--help`: `sandcastle <command> --help` and `sandcastle queue <subcommand> --help` print that command's usage, flags, and exit codes instead of the shared global dump, and help is answered before argument validation, so `sandcastle queue add --help` no longer errors. `sandcastle queue run` exits 1 when nothing can fire (unknown `--name`, exhausted queue) so a scripted run fails loudly, `--json` reports each decision as one JSON object, and `sandcastle queue prune --closed` (`--dry-run` reports first) drops references to closed issues — the state that otherwise gates a batch forever.

- [`e60a032`](https://github.com/lisachandra/rbxts/commit/e60a0321ee1fc10fbe30fa9a18bf24f3e2e502b7) Thanks [@lisachandra](https://github.com/lisachandra)! - Add readable batch labels and enforceable run-order gates to the queue manifest.

  - `sequences[].title` and `sequences[].roles` label a batch and its members. `queue list` renders
    the title beside the batch name, a role phrase beside each issue number, and every `notes` line
    under the membership — the readable half of the queue used to be invisible in the live view.
  - `sequences[].afterMerge` is a declared run-order gate: the batch stays GATED until that
    integration has been composed **and** its head commit is an ancestor of the base branch. It is
    evaluated in `queue/gates.ts` with `git merge-base --is-ancestor`, it fails closed, and it
    replaces the prose "runs only after X merged" that `queue run` never read.
  - `gated[].joins` names the batch an issue moves into. `queue promote` prefers it over the issue
    title's conventional scope, and a re-gate keeps it instead of dropping the target.
  - `defineSequence` keeps `afterMerge`, `notes`, `roles`, and `title` when a redefinition omits the
    flag, so `queue sequence --issues <a,b,c>` no longer strips a batch's labels.
  - New flags: `queue sequence --title <label> --roles <n=role,...> --after-merge <integration>`, and
    `queue add --joins <batch>`.

- [`65add42`](https://github.com/lisachandra/rbxts/commit/65add421f4456f3e507929b4d18e20406a4adbfe) Thanks [@lisachandra](https://github.com/lisachandra)! - Give the queue the exits it was missing. Sequences can be deleted (`sandcastle queue sequence --name <batch> --delete`), `queue prune` drops sequences its removals emptied, and an empty sequence is now `EMPTY` in `queue list` and drift in `queue check` instead of reading as `READY` forever. Gated issues can be promoted once their conditions resolve: `sandcastle queue promote --issue <n> [--sequence <batch>]` promotes one gate into its title-scope batch, `sandcastle queue promote --apply` promotes every promotable gate, `queue bootstrap` proposes the same promotions under `--apply` (gated entries were previously ignored forever, so a gate could only be cleared by hand), and `queue run --promote-gates` applies them before selection. The manifest commit now verifies the primary checkout is on `queue.commitBranch` (default `baseBranch`) and reports the branch it committed to, leaving unrelated branches alone unless `--queue-commit-any` is passed.

- [`276fe80`](https://github.com/lisachandra/rbxts/commit/276fe801a2440552dc3f7080cb1d3ee5b49c7882) Thanks [@lisachandra](https://github.com/lisachandra)! - Make the queue workflow runnable end to end. `sandcastle queue run` dispatches the next READY sequence, re-reads the manifest after every batch (so a review that registered a follow-up changes what runs next inside the same invocation), prunes landed entries unless `--keep-entries`, and caps one invocation with `--max-issues <n>`. `sandcastle queue bootstrap [--apply]` proposes placements for the unplaced backlog grouped by title scope. Add a bypass for repositories that do not want the queue workflow — `queue.enabled: false` in `sandcastle.config.ts`, or `--no-queue` / `--queue` per invocation — backed by `queueRulesForPrompt()` instead of hard-coded queue instructions in the review prompts, and `queue.commit` (`--queue-commit`) so a review's registration is committed instead of dying with its worktree. The manifest now resolves against the primary checkout, `queue check --strict-gates` exits 2 when a gate is promotable, and the CLI accepts `--apply`, `--keep-entries`, `--max-issues`, `--queue`, `--no-queue`, `--queue-commit`, and `--strict-gates`.

- [`4a7bc5f`](https://github.com/lisachandra/rbxts/commit/4a7bc5f7e8a90d68e764ad1221b7ceede9fb2055) Thanks [@lisachandra](https://github.com/lisachandra)! - Let `queue sequence` delete a batch, keep a redefinition's run order, and move a batch on purpose.

  - `--delete` is reachable from the CLI. `ops.ts` supported it and needed no `--issues`, but the
    argument validator demanded `--issues` for every `queue sequence` call, so the flag could never be
    used — and the drift message that reported a memberless batch told you to run a positional form
    that never parsed. `pnpm sandcastle queue sequence --name <batch> --delete` now drops the batch,
    with `--issues` optional, and `--delete` is rejected outside `queue sequence`.
  - A redefinition keeps its position. `defineSequence` appended, so replacing a batch's membership or
    labels silently moved it to the tail of the run order; folding two batches re-ranked the schedule
    and flipped which side of a serialization rule had to wait. Only a new batch joins the tail now.
  - `--before <batch>` and `--last` move a batch explicitly, so run order can be edited without
    hand-writing the manifest: `--before` places it ahead of another batch, `--last` moves it to the
    end. They are mutually exclusive, `--before` rejects an unknown target and a batch that names
    itself, and `--last` is refused together with `--delete`.
  - `queue sequence --help` documents the flags, and the memberless-batch drift line prints the
    command that works.

- [`a7bd68c`](https://github.com/lisachandra/rbxts/commit/a7bd68ca3f0edafecf7972e049330b3a68f958b9) Thanks [@lisachandra](https://github.com/lisachandra)! - Add `sandcastle queue serve`, an interactive local view of the queue graph. The command starts a `node:http` server on `127.0.0.1:4321` (see `--port`, `--host`, `--open`) that serves a React + xyflow page from `dist/web` alongside two JSON endpoints, `/api/graph` and `/api/queue` — both built from the same `computeQueueView` the CLI renders, so the page and `queue list` cannot disagree. `?strict=1` reads the strict-gate view and `?refresh=1` bypasses the 30-second cache in front of the `gh` reads. The page lays batches out left to right with `@dagrejs/dagre`, draws gates, rules, blockers and the run-order spine as separately toggleable edge layers, filters batches by status, opens a per-batch panel with its members, roles, blockers, notes and merge branch, links GitHub issues, and deep-links a batch as `?batch=<name>`. Read-only, local-only, and gated behind `dist/web` having been built (`pnpm build`).

- [`65add42`](https://github.com/lisachandra/rbxts/commit/65add421f4456f3e507929b4d18e20406a4adbfe) Thanks [@lisachandra](https://github.com/lisachandra)! - Make queue dispatch safe to run unattended. `sandcastle queue run` now holds a run lock, so two dispatchers cannot overlap and a numbered serialization rule (`R<n>`) can no longer be broken by a second run starting mid-batch; every manifest mutation runs as one locked read-modify-write transaction, so a review registering a follow-up cannot lose a change made in another terminal, and the manifest is replaced atomically so a concurrent `queue list` never reads a half-written file. Dispatch resumes by default — a sequence that grew a new tail member re-fires the batch, and members that already completed with an APPROVED review are skipped while their branch still chains as the next base (`--no-resume` forces a clean re-run). `--max-issues <n>` no longer overshoots: a batch that would exceed the remaining budget is refused instead of partially run, because each member's branch is the next member's base. Add `--require-clean` to refuse a run while the queue reports drift (the default now warns), and make `--json` honest: stdout carries only JSON — one object for the single-shot subcommands, one per line for `queue run` — while progress, drift warnings, and commit notices move to stderr.

### Patch Changes

- [`0ad9a94`](https://github.com/lisachandra/rbxts/commit/0ad9a942c0ea54c246ee7e4fa41e0bd80f614e9e) Thanks [@lisachandra](https://github.com/lisachandra)! - Fix the queue page's edge routing and document dispatch priority: batch cards expose handles on all four sides with direction-aware attachment and alternating side channels for constraint edges, dagre spacing grows with roomier truncated labels, order edges fade in lanes mode, and the legend/README/skill state that run order is dispatch priority (every batch starts from `--base`) with gated batches skipped until READY.

- [`276fe80`](https://github.com/lisachandra/rbxts/commit/276fe801a2440552dc3f7080cb1d3ee5b49c7882) Thanks [@lisachandra](https://github.com/lisachandra)! - Fix queue registration defects: `sandcastle queue add --after <n>` silently moved the issue to the head of the batch when `<n>` named the issue being moved (it now throws), and a truncated `gh issue list` page was reported as "referenced but not found" drift instead of "not scanned", which made `queue check` fail on large repositories. `queue check` now exits 1 for drift and 2 when `--strict-gates` finds more, and the review prompts carry a `{{QUEUE_RULES}}` placeholder that must be kept when overriding `prompts.review` / `prompts.reviewIntegration`.

- [`65add42`](https://github.com/lisachandra/rbxts/commit/65add421f4456f3e507929b4d18e20406a4adbfe) Thanks [@lisachandra](https://github.com/lisachandra)! - Run every test in the package. `pnpm test` enumerates its files, so `src/help.test.ts`, `src/queue/persist.test.ts`, and `src/steps.test.ts` had never executed; all three now run and `src/test-suite.test.ts` fails the suite whenever a `src/**/*.test.ts` file is missing from the `test` or `test:coverage` script.

## 0.6.0

### Minor Changes

- [`8dc7e1e`](https://github.com/lisachandra/rbxts/commit/8dc7e1eb0f39d56bae7685945b962c76bbd2da2a) Thanks [@lisachandra](https://github.com/lisachandra)! - Add per-step agent/model/effort overrides for every agent-driven step
  (`design`, `implement`, `review`, `planner`, `resolve`, `integrationReview`).

  - `sandcastle.config.ts`: `agents.steps.<step>` accepts `{ backend, model, effort }`;
    missing fields inherit the workflow default (`--agent` / `--model` / `--effort`
    plus `agents.models`).
  - CLI: `--<step>-model`, `--<step>-agent`, `--<step>-effort` flags (for example
    `--design-model`, `--implement-agent`, `--review-effort`, `--planner-model`,
    `--resolve-model`, `--integration-review-model`).
  - Precedence is CLI flag over `agents.steps` config over the workflow default.
    When a step selects a different backend without its own model, the mapped
    `agents.models[backend]` wins over the workflow model.
  - Issue runs thread `steps.design` / `steps.implement` / `steps.review` through
    design, implement, and review, persist them as `phasesConfig` in
    `.sandcastle/state/<issue>.json`, and re-evaluate the implement phase against
    its own model. `runAll` uses `steps.planner`; integrations use `steps.resolve`
    and `steps.integrationReview`. `--dry-run` and `--status` report the resolved
    per-step map.

- [`8dc7e1e`](https://github.com/lisachandra/rbxts/commit/8dc7e1eb0f39d56bae7685945b962c76bbd2da2a) Thanks [@lisachandra](https://github.com/lisachandra)! - Stop integration composition from dying on uncommitted worktree drift

  Integration worktrees are long-lived and shared, so setup commands (`fetch-places`, submodule
  checkouts, generated files) and agent validation runs (`lint:fix`, builds, tests) regularly
  leave tracked files modified. When a source branch also touched one of those files, `git merge`
  aborted with "Your local changes to the following files would be overwritten by merge" —
  a message the conflict resolver cannot act on, and which the runner reported as
  `conflict-resolution-required`, so every resume replayed the same failure.

  - `integrateManifestSource` now pre-flights the worktree with `git status` before merging.
    Without the new flag it fails fast, naming the blocking paths and the remedy, and the manifest
    records the new `blocked` status (only genuine unmerged paths map to
    `conflict-resolution-required`).
  - New `--quarantine-drift` flag on `merge`, `merge-integrations`, and `integration-resume`
    stashes the blocking paths (`git stash push -m "sandcastle <name>: pre-merge drift"`) and
    records the resulting stash commit on the manifest (`.drift`), so nothing is lost and the
    operator can restore it with `git stash apply <commit>`.
  - `integration-status` prints the quarantined paths plus the restore command.
  - Submodule gitlinks are reported but never treated as blockers: git merges over them, as
    `pnpm setup` / `pnpm submodules` routinely leave them dirty.
  - Untracked files are ignored throughout, because worktree symlinks (`.agents`, `.diracrules`,
    `creator-docs`, `.sandcastle/plans`) must never be quarantined.

  New helpers: `dirtyPaths`, `changedSinceMergeBase`, and `isGitlink` in `git.ts`;
  `partitionDrift`, `quarantineWorktreeDrift`, and `prepareWorktreeForMerge` in `integrations.ts`.

- [`7fdcb7a`](https://github.com/lisachandra/rbxts/commit/7fdcb7aff7dd1e1dc814c70726a8c5c6b00e9646) Thanks [@lisachandra](https://github.com/lisachandra)! - Add a standalone `sandcastle setup` command that prepares a worktree for agent runs
  from `sandcastle.config.ts` without starting an agent. It creates the runner's state
  directories (`.sandcastle/{worktrees,logs,plans,state,integrations}`), copies the repo
  `.env` when present, runs the configured `setupCommands`, and links configured
  `symlinks` — the same preparation issue and integration runs perform implicitly.

  The command is config-driven and idempotent:

  - `sandcastle setup` — prepare the current directory (e.g. a clean paseo worktree)
  - `sandcastle setup --worktree <path>` — prepare an existing worktree path
  - `sandcastle setup --branch <name> [--base <ref>]` — create/reuse a registered worktree
    under `.sandcastle/worktrees/` and prepare it
  - `--ignore-setup` / `--skip-setup` / `--dry-run` behave like the issue workflow flags

  The `.env` copy and symlink linking moved into the shared `setupWorktree` helper, so
  supplied (`--worktree`) issue runs and integration worktrees get consistent preparation.

### Patch Changes

- [#22](https://github.com/lisachandra/rbxts/pull/22) [`199d306`](https://github.com/lisachandra/rbxts/commit/199d30653dab520eff1968ec7f54994c95233492) Thanks [@lisachandra](https://github.com/lisachandra)! - Internal refactor: split integration composition into deep, testable modules

  The integration subsystem previously lived as a single `integrations.ts` monolith mixing
  manifest CRUD, worktree preparation, git merge plumbing, conflict helpers, and the
  `continueIntegration` state machine. This change extracts three cohesive modules behind clean
  seams with zero wire-format, schema, branch-naming, marker, or CLI changes:

  - `integration/manifest.ts` owns the manifest lifecycle: path resolution, validation, JSON
    read/write, and creation, with an injectable `ManifestFs` and source-resolution helpers.
  - `integration/merger.ts` owns the git merge contract: clean-resolution assertions, drift
    handling (`quarantineWorktreeDrift`, `prepareWorktreeForMerge`), and the per-source merge
    loop (`integrateManifestSource`), gated behind an injectable `MergerDeps` seam.
  - `integration/orchestrator.ts` owns the state machine for `continueIntegration` plus the
    lifecycle commands (`runNewIntegration`, `resumeIntegration`, `printIntegrationStatus`,
    `abortIntegration`, `cleanupIntegration`) and the marker-backed agent phases, delegating
    worktree preparation to the shared `setupWorktree`.

  `integrations.ts` is now a thin backwards-compatible barrel re-exporting the three modules;
  `main.ts` and every existing caller keep the same import surface unchanged.

- [`5ab96f3`](https://github.com/lisachandra/rbxts/commit/5ab96f35ea20589bf4c3cc7965caf17e74d31877) Thanks [@lisachandra](https://github.com/lisachandra)! - Fix `linkSymlinks` failing to link junctions whose parent directory does not exist.

  On Windows, `symlinkSync(..., "junction")` throws `ENOENT` when the link's parent
  directory is missing. For `symlinks` entries nested under gitignored paths (e.g.
  `.sandcastle/plans`), `git worktree add` never creates the parent, so every fresh
  worktree failed to link the plans junction — the agent then wrote plan files into a
  real `<worktree>/.sandcastle/plans` directory that looked correct but was not shared
  with the repo.

  `linkSymlinks` now creates the parent directory before linking, and when a real
  directory already occupies the link path (a plan agent's drifted `plans/`), it
  replaces the directory with a junction while preserving its contents into the target.
  Re-running `sandcastle setup` on an affected worktree repairs the junction without
  losing any plans already written by agents.

- [`8dc7e1e`](https://github.com/lisachandra/rbxts/commit/8dc7e1eb0f39d56bae7685945b962c76bbd2da2a) Thanks [@lisachandra](https://github.com/lisachandra)! - Fix log timestamps and dirac effort handling.

  - Log `Run started` markers now pair the UTC timestamp with local wall-clock
    time (`2026-09-06T00:00:00.000Z (local: 2026-09-06 07:00:00 GMT+07:00)`), so
    operators in timezones like GMT+7 see their wall clock. Stored state
    timestamps stay UTC ISO for machine comparison.
  - Effort `max` is forwarded untouched to dirac (`--reasoning-effort max` —
    dirac natively supports it via `OPENAI_REASONING_EFFORT_OPTIONS`) instead of
    being downgraded to `xhigh` with a bogus warning. The `max` to `xhigh`
    mapping (and warning) is kept only for backends that genuinely cap at
    `xhigh` (`pi`, `codex`).

- [`8dc7e1e`](https://github.com/lisachandra/rbxts/commit/8dc7e1eb0f39d56bae7685945b962c76bbd2da2a) Thanks [@lisachandra](https://github.com/lisachandra)! - Simplify agent logs back to one live file, plus a dirac-only digest.

  - `.log` files are plain upstream file-mode logs again (`FileDisplay` output
    with `verbose: true`, matching pre-split behavior). The split-file
    machinery (`splitFileLogging`, `postProcessAgentLog`, `.raw.log`,
    `.readable.log`) is removed; leftover `.raw.log` / `.readable.log` files
    from earlier runs can be deleted.
  - Dirac runs additionally stream a clean markdown digest
    (`issue-<n>.dirac.log`, same rendering as the old `.readable.log`) live as
    agent events arrive, so the readable output exists from run start and
    survives failures — no more waiting for an end-of-run post-process step.

- [#22](https://github.com/lisachandra/rbxts/pull/22) [`199d306`](https://github.com/lisachandra/rbxts/commit/199d30653dab520eff1968ec7f54994c95233492) Thanks [@lisachandra](https://github.com/lisachandra)! - Modularize the agent-provider bundle and unify issue-metadata fetching.

  - Each agent backend (`pi`, `codex`, `dirac`, `cursor`, `copilot`, `opencode`,
    `claude-code`) is now an adapter module under `src/providers/`, keeping its
    argument mapping and effort constraints localized. `createAgent` and
    `resolveBackendEffort` remain the single public entry point and still wrap
    every provider with the marker-completion proxy.
  - `withMarkerCompletion` moved to `src/providers/marker.ts`; `skillsForPrompt`
    and `uniqueSkills` moved to `src/prompts/skills.ts`.
  - New `issueMetadata(issueNumber, gh?)` seam in `src/issue-metadata.ts` is the
    single owner of the `gh issue view` title/label fetch (injectable `gh` runner,
    defaulting to `io.execSync`). `issue.ts` and `status.ts` now call it directly
    instead of re-implementing the shell fetch. `issueView` and
    `fetchIssueLabels` remain exported for backwards compatibility.

  No CLI arguments, config schemas, prompt files, wrapper scripts, or the marker
  protocol line change.

## 0.5.0

### Minor Changes

- Run the same worktree preparation used by issue runs (`.env` copy, `setupCommands`, and
  `symlinks`) before integration merge/resume agents start. `--ignore-setup` and `--skip-setup`
  now apply to `merge`, `merge-integrations`, and `integration-resume` as well.

## 0.4.0

### Minor Changes

- Add `--skip-setup` to skip the configured setup commands for issue, issue-all, and
  issue-sequence runs while still linking configured symlinks.

### Patch Changes

- `--ignore-setup` now links configured symlinks even when the setup command fails, instead of
  skipping the remainder of the setup step.
