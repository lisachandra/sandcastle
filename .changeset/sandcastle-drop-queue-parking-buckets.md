---
"@lisachandra/sandcastle": major
---

refactor(queue)!: drop the queue manifest's `gated` and `human` parking buckets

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
