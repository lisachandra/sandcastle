---
"@lisachandra/sandcastle": major
---

Review verdicts now come from the review's completion marker instead of GitHub issue comments. Individual, grouped, and integration reviewers write exactly `APPROVED` or `BLOCKED` (surrounding whitespace allowed) to their marker; anything else counts as a missing marker and gets the same-session reminder and bounded retry. The runner records the verdict and the reviewed commit in phase state (or in the group ledger and integration manifest), and voids the previous verdict before a new review starts. Approval, chaining, queue skips, `queue clean --landed`, and integration source checks all read that recorded verdict. Issue comments are now best-effort reports that are never parsed.

A `BLOCKED` review is a finished decision, so it is not retried automatically. It runs again only after corrections move the branch (individual issues), the group head (grouped execution), or the branch tip (integrations). A grouped review gives one verdict for the combined branch, and a blocked group publishes no member.

Breaking:

- The `reviewMarker` config key is removed, and configs that still set it fail validation.
- Reviews recorded before this release have no verdict and run again; no comment fallback exists.
- New opt-in setting: `review.requireReviewedHead` (default `false`) makes an individual issue's `APPROVED` lapse once its branch moves past the reviewed commit.
