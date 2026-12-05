import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "vitest";

import { config, io } from "./runtime.js";
import {
	isIssueApproved,
	isIssueBlocked,
	isIssueComplete,
	isReviewComplete,
	readState,
	recordedCommits,
	recordedReviewVerdict,
	unionCommits,
	updatePhase,
	writeState,
} from "./state.js";
import {
	cleanupIssueArtifacts,
	gitStub,
	makeState,
	registerTestHooks,
	stateDir,
	uniqueIssue,
} from "./test-helpers.js";

registerTestHooks();

describe("phase state", () => {
	test("readState handles missing and invalid JSON; updatePhase writes", () => {
		const issue = uniqueIssue();
		assert.equal(readState(issue), undefined);

		mkdirSync(stateDir, { recursive: true });
		writeFileSync(join(stateDir, `${issue}.json`), "{not-json", "utf-8");
		assert.equal(readState(issue), undefined);

		const state = makeState(issue);
		writeState(state);
		updatePhase(state, "design", "done", { note: true });
		const loaded = readState(issue);
		assert.equal(loaded?.phases.design.status, "done");
		assert.equal((loaded?.phases.design.extra as { note?: boolean })?.note, true);

		cleanupIssueArtifacts(issue);
	});

	test("isIssueComplete reads recorded phase state", () => {
		const issue = uniqueIssue();
		assert.equal(isIssueComplete(issue), false);

		writeState(
			makeState(issue, {
				commits: ["abc"],
				design: "done",
				implement: "done",
				review: "done",
			}),
		);
		assert.equal(isIssueComplete(issue), true);

		cleanupIssueArtifacts(issue);
	});

	test("review verdicts come from recorded state, never from issue comments", () => {
		const issue = uniqueIssue();
		try {
			// Any comment read would throw: the verdict must not touch the network.
			io.execSync = (() => {
				throw new Error("comments must not be read");
			}) as unknown as typeof io.execSync;

			const reviewed = (reviewExtra?: Record<string, unknown>) =>
				makeState(issue, {
					commits: ["abc"],
					design: "done",
					implement: "done",
					review: "done",
					...(reviewExtra === undefined ? {} : { reviewExtra }),
				});

			writeState(reviewed({ head: "a".repeat(40), verdict: "APPROVED" }));
			assert.equal(recordedReviewVerdict(readState(issue)), "APPROVED");
			assert.equal(isIssueApproved(issue), true);
			assert.equal(isIssueBlocked(issue), false);

			writeState(reviewed({ head: "a".repeat(40), verdict: "BLOCKED" }));
			assert.equal(isIssueApproved(issue), false);
			assert.equal(isIssueBlocked(issue), true);

			writeState(reviewed({ commentPosted: true }));
			assert.equal(recordedReviewVerdict(readState(issue)), undefined);
			assert.equal(
				isIssueApproved(issue),
				false,
				"a legacy review without a verdict must rerun",
			);
			assert.equal(isIssueBlocked(issue), false);

			const failed = reviewed({ verdict: "APPROVED" });
			failed.phases.review.status = "failed";
			writeState(failed);
			assert.equal(isIssueApproved(issue), false, "a voided review authorizes nothing");
		} finally {
			cleanupIssueArtifacts(issue);
		}
	});

	test("requireReviewedHead binds approval to the commit it was given at", () => {
		const issue = uniqueIssue();
		const head = "a".repeat(40);
		let tip = head;
		try {
			gitStub({
				file: (argv) =>
					argv[0] === "show-ref" ? "" : argv[0] === "rev-parse" ? tip : undefined,
			});
			writeState(
				makeState(issue, {
					commits: ["abc"],
					design: "done",
					implement: "done",
					review: "done",
					reviewExtra: { head, verdict: "APPROVED" },
				}),
			);

			assert.equal(
				isIssueApproved(issue),
				true,
				"off by default: a moved branch stays approved",
			);
			tip = "b".repeat(40);
			assert.equal(isIssueApproved(issue), true);

			config.review.requireReviewedHead = true;
			assert.equal(isIssueApproved(issue), false, "opted in: the moved branch needs review");
			tip = head;
			assert.equal(isIssueApproved(issue), true);
		} finally {
			cleanupIssueArtifacts(issue);
		}
	});

	test("recorded commits are combined, never replaced", () => {
		assert.deepEqual(
			unionCommits(["a"], []),
			["a"],
			"a re-run that added nothing keeps the record",
		);
		assert.deepEqual(unionCommits(["a", "b"], ["b", "c"]), ["a", "b", "c"], "deduplicated");
	});

	test("recordedCommits reads the implement phase and tolerates its absence", () => {
		assert.deepEqual(recordedCommits(undefined), [], "no state records nothing");
		assert.deepEqual(
			recordedCommits(
				makeState(uniqueIssue(), {
					commits: [],
					design: "done",
					implement: "done",
					review: "done",
				}),
			),
			[],
			"a blanked list stays blank",
		);
	});

	test("isIssueComplete falls back to the branch when a re-run recorded no commits", () => {
		const issue = uniqueIssue();
		writeState(
			makeState(issue, {
				base: { commit: "f66704f5", ref: "sandcastle/issue-485" },
				commits: [],
				design: "done",
				implement: "done",
				review: "done",
			}),
		);

		try {
			gitStub({ file: (argv) => (argv[0] === "rev-list" ? "3" : undefined) });
			assert.equal(
				isIssueComplete(issue),
				true,
				"the branch carries the work the run did not report",
			);

			gitStub({ file: (argv) => (argv[0] === "rev-list" ? "0" : undefined) });
			assert.equal(
				isIssueComplete(issue),
				false,
				"a branch with nothing on it is unfinished",
			);
		} finally {
			cleanupIssueArtifacts(issue);
		}
	});

	test("isReviewComplete accepts a skip only when it recorded there was nothing to review", () => {
		assert.equal(
			isReviewComplete(makeState("1", { review: "done" }) as never),
			true,
			"a completed review is terminal",
		);
		assert.equal(
			isReviewComplete(makeState("1", { review: "skipped" }) as never),
			false,
			"a bare skip is the fresh-state value, not a verdict",
		);

		const skipped = makeState("1", { review: "skipped", reviewExtra: { noCommits: true } });
		assert.equal(
			isReviewComplete(skipped as never),
			true,
			"a review skipped for lack of commits is terminal",
		);
	});

	test("isIssueComplete treats a no-commit member as finished", () => {
		const issue = uniqueIssue();
		writeState(
			makeState(issue, {
				base: { commit: "f66704f5", ref: "main" },
				commits: [],
				design: "done",
				implement: "done",
				review: "skipped",
				// The design phase commits the plan onto the branch, so the branch is never empty here.
				reviewExtra: { noCommits: true },
			}) as never,
		);

		try {
			gitStub({ file: (argv) => (argv[0] === "rev-list" ? "1" : undefined) });
			assert.equal(
				isIssueComplete(issue),
				true,
				"a member with nothing to review must not re-run forever",
			);
		} finally {
			cleanupIssueArtifacts(issue);
		}
	});
});
