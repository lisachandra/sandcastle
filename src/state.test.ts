import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "vitest";

import {
	getLatestReviewMarker,
	isIssueBlocked,
	isIssueComplete,
	isReviewComplete,
	readState,
	recordedCommits,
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
	stubExecSync,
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

	test("isIssueComplete and review markers", () => {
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

		stubExecSync(
			JSON.stringify({
				comments: [
					{ body: "Sandcastle-Review: BLOCKED" },
					{ body: "noise" },
					{ body: "## Review\r\n\r\n`Sandcastle-Review: APPROVED`\r\n\r\nDetails" },
					{ body: "Quoting `Sandcastle-Review: BLOCKED` in prose" },
					{ body: "Sandcastle-Review: BLOCKED`" },
				],
			}),
		);
		assert.equal(getLatestReviewMarker(issue), "APPROVED");
		assert.equal(isIssueBlocked(issue), false);

		stubExecSync(
			JSON.stringify({
				comments: [{ body: "Sandcastle-Review: BLOCKED" }],
			}),
		);
		assert.equal(isIssueBlocked(issue), true);

		cleanupIssueArtifacts(issue);
	});

	test("standalone bold review markers are recognized without accepting prose or mismatched wrappers", () => {
		const issue = uniqueIssue();
		stubExecSync(
			JSON.stringify({
				comments: [
					{ body: "Sandcastle-Review: BLOCKED" },
					{ body: "**Sandcastle-Review: APPROVED**" },
					{ body: "Quoting **Sandcastle-Review: BLOCKED** in prose" },
					{ body: "**Sandcastle-Review: BLOCKED`" },
				],
			}),
		);
		assert.equal(getLatestReviewMarker(issue), "APPROVED");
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
