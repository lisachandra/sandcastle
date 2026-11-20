---
"@lisachandra/sandcastle": minor
---

feat(queue): place blocked issues from their GitHub edges, and flag contradictory state labels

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
