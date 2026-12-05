---
"@lisachandra/sandcastle": patch
---

A new commit no longer restarts finished work. The group planner keeps a valid selection when HEAD moves during planning, and reconciliation commits no longer force a replan. Commits after a group or integration review reopen only the review, which receives `{{REVIEW_SCOPE}}` pointing at `git diff <previous review head>..HEAD` instead of re-reviewing everything; published group member refs fast-forward to the newly reviewed head. Grouped members whose branch moved forward past the reviewed head stay complete, following `review.requireReviewedHead` like individual issues. `queue land` merges a member branch that only gained commits, or a new tail that carries every composed member, into the existing composition instead of demanding `--recompose`; only rewritten, rewound, or dropped members still require a rebuild. An open PR is pushed to when `--create-pr` re-lands a composition that gained commits.
