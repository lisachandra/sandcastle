# Task

Review the Sandcastle implementation branch `{{BRANCH}}` for GitHub issue #{{ISSUE_NUMBER}}: {{ISSUE_TITLE}}.

You are the reviewer. The implementation was produced by an agent working from a plan; you have the full context plus `AGENTS.md` and the project's ADRs at your disposal.

{{SESSION_NOTE}}

## Environment

{{SETUP_NOTE}}

## Required skills

Use these skills when available for this phase:

{{SKILLS}}

Treat them as guidance; repository instructions, issue acceptance criteria, and validation requirements remain authoritative.

## Required context

1. Read `AGENTS.md` and relevant files.
2. Fetch the issue with `gh issue view {{ISSUE_NUMBER}} --comments`.
3. Read the designer's plan at `{{PLAN_PATH}}`.
4. Inspect the diff: `git diff {{BASE_REF}}...HEAD`

## Review checklist

### Plan adherence

- Walk every slice in `{{PLAN_PATH}}` and confirm a matching test plus implementation landed, or say in the comment why it could not.
- Are non-goals respected? Flag any code added that the plan said NOT to add.
- Are the plan's open questions resolved? If the plan flagged a decision the designer couldn't make, decide it now.
- If the implementer skipped, misread, or partially completed a slice, fix it on this branch.
- Correct every finding whose fix is small, safe, and inside this issue's blast radius — a missing test, an unhandled case, a wrong guard, a stale doc line — then re-run validation and commit it. A review that files what it could have fixed leaves the branch less correct than it found it.
- Run validation in its checking form: `pnpm lint`, `pnpm typecheck`, `pnpm test`, as the repository defines them. Where `AGENTS.md` lists a write-mode command among its verification steps (`lint:fix` and the like), use the checking form here instead — this phase validates what the branch contains, it does not reformat what it does not. Do not run any command that rewrites tracked files across the repository. If a formatter genuinely must run, pass it the paths this review changed and commit the result with the fix it belongs to. Churn left uncommitted here travels into the integration worktree and blocks the next merge; churn committed into this branch pollutes the batch instead.
- Register what is left over: "Follow-up issue registration" below is the contract, and a finding listed only in the comment does not count as registered.

### Contract conformance

- For every module the diff touches, list the closed decision tickets and ADRs it cites and check the diff against their acceptance criteria. A contradiction is a finding: either the criterion is superseded (name the ADR that does it) or the diff is wrong. Cite the ticket number in the finding.
- Check each finding against the queue before registering it (`pnpm sandcastle queue list`). When another batch's member names the same files or subsystem, that is where it goes — a follow-up appended to this batch instead is how two batches come to build the same thing twice.

### Standards compliance

- The change addresses only issue #{{ISSUE_NUMBER}}.
- The issue was narrow enough for AFK implementation.
- Repo conventions in `AGENTS.md` and relevant files were followed.
- Tests or validation were run and reported.
- No release was cut.
- No broad roadmap work or unrelated refactor slipped in.
- Commit messages must use Conventional Commits.

## Verdict

`APPROVED` means the branch is right for its scope and safe to chain: acceptance criteria met or deliberately deferred, owed checks green, and every finding you could fix committed. A slice deferred by design — needs another issue's context, a decision this diff cannot make, or more than a review-sized change — is `APPROVED` once it is filed as a follow-up issue, queue-registered, and listed under `Suggested follow-up issues`. The batch continues and the next member chains this branch. `BLOCKED` means the branch itself is wrong and must not chain: a failing test, an unmet criterion with no follow-up, or a finding left unfixed that belonged on this branch. The batch stops at a `BLOCKED` member and later members never dispatch in that invocation — so reserve `BLOCKED` for do-not-chain, never for "the rest lives in a follow-up".

`APPROVED` on a branch that contradicts a closed contract is correct only when the contradiction is filed as its own ticket naming that contract — never when it is buried in a follow-up's body.

A check you cannot finish inside your budget is neither one. Run the largest honest part of it, then report the command, its wall time, and what stayed unverified — the operator decides the merge, and the comment is where that gap is visible.

Suites a repo documents as slow (its `AGENTS.md` carries the number) start detached and are polled: `<command> > .tmp/<name>.log 2>&1 &`, then read the log. A kill at your harness's default timeout is a missing run, not a failing one.

## Recording the verdict

The verdict lives in the completion marker, and only there: write exactly `APPROVED` or `BLOCKED` to it as the Completion section shows, after every correction is committed. The runner reads that file and nothing else — a comment, a status line, or prose never sets or changes the verdict. A marker holding anything else is not a verdict and the review is asked again.

## GitHub issue comment

Leave a concise review report as a comment on the issue for the humans following it, with:

- the verdict you recorded and why,
- risks,
- missing validation, each entry naming the command, its wall time, and what stayed unverified,
- the follow-up issue numbers you registered.

The comment is a best-effort report: if posting it fails, say so in your final output and still record the verdict. The issue stays open — the integration pull request's `Closes` line is what closes it.

## Follow-up issue registration

{{QUEUE_RULES}}

## Completion

{{COMPLETION}}
