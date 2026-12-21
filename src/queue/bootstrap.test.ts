import assert from "node:assert/strict";
import { describe, test } from "vitest";

import { registerTestHooks } from "../test-helpers.js";
import { integrationNamePattern } from "../integration/manifest.js";
import { applyBootstrap, batchNameForScope, proposeBootstrap, scopeOf } from "./bootstrap.js";
import type { LiveIssue, LiveQueueState } from "./live.js";
import { emptyQueueManifest, type QueueManifest } from "./manifest.js";

registerTestHooks();

function issue(number: string, overrides: Partial<LiveIssue> = {}): LiveIssue {
	return {
		doubleState: false,
		found: true,
		number,
		openBlockers: [],
		ready: true,
		state: "OPEN",
		title: `Issue ${number}`,
		wayfinder: false,
		...overrides,
	};
}

function live(
	entries: Array<LiveIssue>,
	ready: Array<{ number: string; title: string }>,
): LiveQueueState {
	const issues = new Map<string, LiveIssue>();
	for (const entry of entries) {
		issues.set(entry.number, entry);
	}

	return { issues, readyIssues: ready, truncated: false };
}

function manifest(overrides: Partial<QueueManifest> = {}): QueueManifest {
	return {
		...emptyQueueManifest(),
		updatedAt: "2026-01-01T00:00:00.000Z",
		...overrides,
	};
}

describe("queue bootstrap proposal", () => {
	test("scopeOf reads the conventional-commit scope and defaults to unscoped", () => {
		assert.equal(scopeOf("feat(sandcastle): add queue run"), "sandcastle");
		assert.equal(scopeOf("fix(ui/button): square corners"), "ui/button");
		assert.equal(scopeOf("Chore without a scope"), "unscoped");
	});

	test("batchNameForScope derives a valid integration name from a scope with punctuation", () => {
		assert.equal(scopeOf("fix(ui/button): square corners"), "ui/button");
		assert.equal(batchNameForScope("ui/button"), "ui-button-work");
		const title = "fix(ui/button.v2: layout): square corners";
		assert.equal(scopeOf(title), "ui/button.v2: layout");
		const derived = batchNameForScope(scopeOf(title));
		assert.equal(derived, "ui-button.v2-layout-work");
		assert.equal(integrationNamePattern.test(derived), true);
		assert.equal(batchNameForScope("core"), "core-work");
		assert.equal(batchNameForScope("ui-button-work"), "ui-button-work");
		assert.equal(batchNameForScope("!!!"), "unscoped-work");
	});

	test("groups the backlog by scope, sorted by issue number", () => {
		const proposal = proposeBootstrap({
			live: live(
				[issue("12"), issue("3"), issue("9")],
				[
					{ number: "3", title: "feat(core): three" },
					{ number: "9", title: "feat(core): nine" },
					{ number: "12", title: "fix(sandcastle): twelve" },
				],
			),
			manifest: manifest(),
		});

		assert.deepEqual(proposal.sequences, [
			{ issues: ["3", "9"], name: "core-work", notes: "bootstrap proposal" },
			{ issues: ["12"], name: "sandcastle-work", notes: "bootstrap proposal" },
		]);
		assert.deepEqual(proposal.placements, []);
		assert.deepEqual(proposal.deferrals, []);
	});

	test("places a blocked issue behind its blocker, and skips wayfinder and placed issues", () => {
		const proposal = proposeBootstrap({
			live: live(
				[issue("1", { openBlockers: ["4"] }), issue("2", { wayfinder: true }), issue("3")],
				[
					{ number: "1", title: "feat(core): blocked" },
					{ number: "2", title: "wayfinder(sandcastle): decide" },
					{ number: "3", title: "feat(core): placed already" },
				],
			),
			manifest: manifest({ sequences: [{ issues: ["3", "4"], name: "core" }] }),
		});

		assert.deepEqual(proposal.placements, [{ blockers: ["4"], issue: "1", sequence: "core" }]);
		assert.deepEqual(proposal.deferrals, []);
		assert.deepEqual(proposal.sequences, []);
	});

	test("places a blocked issue behind a blocker the same proposal is batching", () => {
		const proposal = proposeBootstrap({
			live: live(
				[issue("1", { openBlockers: ["2"] }), issue("2")],
				[
					{ number: "1", title: "feat(core): blocked" },
					{ number: "2", title: "feat(core): the blocker" },
				],
			),
			manifest: manifest(),
		});

		// The blocker has no blockers of its own, so it joins the scope batch; the blocked issue follows it.
		assert.deepEqual(proposal.sequences, [
			{ issues: ["2"], name: "core-work", notes: "bootstrap proposal" },
		]);
		assert.deepEqual(proposal.placements, [
			{ blockers: ["2"], issue: "1", sequence: "core-work" },
		]);
		assert.deepEqual(proposal.deferrals, []);
	});

	test("nests a blocked chain blocker-first", () => {
		const proposal = proposeBootstrap({
			live: live(
				[
					issue("1", { openBlockers: ["2"] }),
					issue("2", { openBlockers: ["3"] }),
					issue("3"),
				],
				[
					{ number: "1", title: "feat(core): third" },
					{ number: "2", title: "feat(core): second" },
					{ number: "3", title: "feat(core): first" },
				],
			),
			manifest: manifest(),
		});

		assert.deepEqual(
			proposal.placements.map((placement) => placement.issue),
			["2", "1"],
			"post-order, so each append lands behind the member that justifies it",
		);
	});

	test("defers an issue whose blockers span more than one batch", () => {
		const proposal = proposeBootstrap({
			live: live(
				[issue("9", { openBlockers: ["1", "2"] })],
				[{ number: "9", title: "feat(core): split blocker" }],
			),
			manifest: manifest({
				sequences: [
					{ issues: ["1"], name: "core" },
					{ issues: ["2"], name: "ui" },
				],
			}),
		});

		assert.deepEqual(proposal.placements, []);
		assert.deepEqual(proposal.deferrals, [
			{
				issue: "9",
				reason: 'its blockers span "core", "ui" — position cannot satisfy an edge across batches',
			},
		]);
	});

	test("defers an issue whose blocker owns no batch", () => {
		/*
		 * The blocker is open but carries no `ready-for-agent` label, so it is neither in the ready
		 * backlog nor in a batch: there is nothing to position the issue behind.
		 */
		const proposal = proposeBootstrap({
			live: live(
				[issue("8", { ready: false }), issue("9", { openBlockers: ["8"] })],
				[{ number: "9", title: "feat(core): blocked" }],
			),
			manifest: manifest(),
		});

		assert.deepEqual(proposal.placements, []);
		assert.deepEqual(proposal.deferrals, [
			{
				issue: "9",
				reason: "#8 blocks it but has no batch of its own — place or unblock #8 first",
			},
		]);
	});

	test("defers a blocked-by cycle instead of recursing", () => {
		const proposal = proposeBootstrap({
			live: live(
				[issue("5", { openBlockers: ["6"] }), issue("6", { openBlockers: ["5"] })],
				[
					{ number: "5", title: "feat(core): five" },
					{ number: "6", title: "feat(core): six" },
				],
			),
			manifest: manifest(),
		});

		assert.deepEqual(proposal.placements, []);
		assert.deepEqual(
			proposal.deferrals.map((deferral) => [deferral.issue, deferral.reason]),
			[
				["5", "it is part of a blocked-by cycle"],
				["6", "it is part of a blocked-by cycle"],
			],
		);
	});

	test("applyBootstrap merges sequences, then appends each placement to its batch", () => {
		const start = manifest({ sequences: [{ issues: ["1"], name: "core" }] });
		const next = applyBootstrap(start, {
			deferrals: [],
			placements: [{ blockers: ["1"], issue: "7", sequence: "core" }],
			sequences: [{ issues: ["5"], name: "sandcastle-work" }],
		});

		assert.deepEqual(next.sequences, [
			{ issues: ["1", "7"], name: "core" },
			{ issues: ["5"], name: "sandcastle-work" },
		]);
		assert.equal(next.updatedAt, start.updatedAt);
	});

	test("applyBootstrap can place into a batch the same proposal creates", () => {
		const next = applyBootstrap(manifest(), {
			deferrals: [],
			placements: [{ blockers: ["2"], issue: "1", sequence: "core-work" }],
			sequences: [{ issues: ["2"], name: "core-work" }],
		});

		assert.deepEqual(next.sequences, [{ issues: ["2", "1"], name: "core-work" }]);
	});
});
