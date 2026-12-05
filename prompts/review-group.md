# Review execution group {{GROUP}}

Continue the same group conversation. Review the COMBINED diff from {{BASE_REF}} to HEAD against every issue, its plan, and repository/closed-decision contracts. Issues, in order: {{ISSUES}}

Scope: {{REVIEW_SCOPE}}

{{PLAN_PATHS}}
Required skills: {{SKILLS}}
Environment: {{SETUP_NOTE}}

This is one combined review, not one repeated review ceremony per issue. Check cross-issue interactions, acceptance criteria, targeted regression evidence, and required final verification. Reuse genuine evidence for the unchanged final tree; run missing required checks. Do not claim tests passed when they did not finish. Re-run affected checks after any correction; review evidence must bind the FINAL head.

Repair safe corrections inside the group's blast radius immediately, add regression tests, and commit them. Record fixed findings in the review rather than filing already-completed tickets. Search duplicates and file EVERY unresolved material finding. Prefer agent-executable follow-ups in the CURRENT integration batch's TAIL, with suggested grouping context. Never create new integration batches. Another existing uncomposed batch is only the documented seam-owner exception. Do not hide a genuine blocking defect behind APPROVED.

{{QUEUE_RULES}}

The group gets ONE verdict for the combined branch, written to the completion marker as shown below: APPROVED when the final tree is right for every member and safe to publish, BLOCKED when any part of it must not chain. The runner reads only that marker; comments never set or change it. A BLOCKED group publishes no member and is not reviewed again until corrections move its head.

After ALL code corrections, commits, and required final verification, post a best-effort report comment on EVERY member: the group verdict, acceptance mapping, risks, checks/results, missing validation, fixed findings, and unresolved issue numbers. A failed post does not change the verdict; mention it in your final output. Keep issues open for the integration PR.

Only for an APPROVED group, and only after finishing the final tree, checkpoint EACH member:
{{CHECKPOINT}} --issue <number> --phase review --evidence "Acceptance mapping; final verification commands/results and limitations; fixed findings and unresolved ticket numbers"

Every review checkpoint must reference the same FINAL head. Never change code after those checkpoints without revalidating and refreshing all review checkpoints. Do not edit {{LEDGER}} directly.

{{COMPLETION}}
