import assert from "node:assert/strict";
import { describe, test } from "vitest";

import { registerTestHooks } from "../test-helpers.js";
import type { LiveIssue, LiveQueueState } from "./live.js";
import { emptyQueueManifest, type QueueManifest } from "./manifest.js";
import { computeQueueView, renderQueueText } from "./render.js";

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

function live(...entries: Array<LiveIssue>): LiveQueueState {
	const issues = new Map<string, LiveIssue>();
	for (const entry of entries) {
		issues.set(entry.number, entry);
	}

	return { issues, readyIssues: [], truncated: false };
}

function liveTruncated(...entries: Array<LiveIssue>): LiveQueueState {
	return { ...live(...entries), truncated: true };
}

function manifest(overrides: Partial<QueueManifest> = {}): QueueManifest {
	return {
		...emptyQueueManifest(),
		updatedAt: "2026-01-01T00:00:00.000Z",
		...overrides,
	};
}

/** Sets the ready backlog on a state, which is what unplaced detection reads. */
function withBacklog(state: LiveQueueState, ...ready: Array<{ number: string; title: string }>) {
	state.readyIssues = ready;
	return state;
}

describe("queue view computation", () => {
	test("a sequence is READY when every member is open, ready, and unblocked", () => {
		const view = computeQueueView(
			manifest({ sequences: [{ issues: ["1", "2"], name: "U2" }] }),
			live(issue("1"), issue("2")),
		);

		const sequence = view.sequences[0];
		assert.ok(sequence !== undefined);
		assert.equal(sequence.status, "READY");
		assert.deepEqual(sequence.reasons, []);
	});

	test("a sequence is GATED with reasons for closed, unready, or externally blocked members", () => {
		const view = computeQueueView(
			manifest({ sequences: [{ issues: ["1", "2", "3"], name: "U2" }] }),
			live(
				issue("1", { state: "CLOSED" }),
				issue("2", { ready: false }),
				issue("3", { openBlockers: ["9"] }),
				issue("9"),
			),
		);

		const sequence = view.sequences[0];
		assert.ok(sequence !== undefined);
		assert.equal(sequence.status, "GATED");
		assert.deepEqual(sequence.reasons, [
			"#1 closed",
			"#2 missing ready-for-agent",
			"#3 blocked by open #9",
		]);
	});

	test("intra-sequence blockers do not gate a sequence", () => {
		const view = computeQueueView(
			manifest({ sequences: [{ issues: ["1", "2"], name: "U2" }] }),
			live(issue("1", { openBlockers: ["2"] }), issue("2")),
		);

		const sequence = view.sequences[0];
		assert.ok(sequence !== undefined);
		assert.equal(sequence.status, "READY");
	});

	test("flags unplaced ready issues as drift, ignoring wayfinder-labeled ones", () => {
		const state = withBacklog(
			live(issue("5"), issue("6", { wayfinder: true })),
			{ number: "5", title: "Five" },
			{ number: "6", title: "Six" },
		);

		const view = computeQueueView(manifest(), state);

		assert.deepEqual(view.unplaced, [{ number: "5", title: "Five" }]);
		assert.deepEqual(view.drift, [
			"#5 is open and ready-for-agent but not placed in the queue",
		]);
	});

	test("a blocked ready issue is not unplaced drift until its last blocker closes", () => {
		/*
		 * This is the replacement for the manifest's old `gated` bucket: the blocker edge on GitHub *is*
		 * the gate, so an issue that cannot start yet is quiet rather than drift. Once the blocker is
		 * closed the edge disappears from `openBlockers` and the issue surfaces as ordinary unplaced work.
		 */
		const state = withBacklog(
			live(issue("5", { openBlockers: ["7"] }), issue("7", { state: "CLOSED" })),
			{ number: "5", title: "Five" },
		);

		assert.deepEqual(computeQueueView(manifest(), state).drift, []);

		const unblocked = withBacklog(live(issue("5"), issue("7", { state: "CLOSED" })), {
			number: "5",
			title: "Five",
		});
		assert.deepEqual(computeQueueView(manifest(), unblocked).drift, [
			"#5 is open and ready-for-agent but not placed in the queue",
		]);
	});

	test("an issue carrying both state labels is drift, reported once", () => {
		/*
		 * The queue never places human work, but `ready-for-agent` is the dispatcher's pickup signal and
		 * it stops being trustworthy when `ready-for-human` contradicts it. Reporting the double state is
		 * the one place the human label reaches the queue at all — and the issue is kept out of `unplaced`
		 * so the contradiction is not also reported as ordinary backlog.
		 */
		const state = withBacklog(
			live(issue("5", { doubleState: true }), issue("6")),
			{ number: "5", title: "Five" },
			{ number: "6", title: "Six" },
		);

		const view = computeQueueView(manifest(), state);

		assert.deepEqual(view.unplaced, [{ number: "6", title: "Six" }]);
		assert.deepEqual(view.drift, [
			"#6 is open and ready-for-agent but not placed in the queue",
			"#5 carries both ready-for-agent and ready-for-human — pick one state label",
		]);
	});

	test("flags closed-but-referenced and missing issues as drift", () => {
		const view = computeQueueView(
			manifest({ sequences: [{ issues: ["1", "2", "3"], name: "U2" }] }),
			live(issue("1", { state: "CLOSED" }), issue("3", { state: "CLOSED" })),
		);

		assert.deepEqual(view.closed, [
			{ issue: "1", where: 'sequence "U2"' },
			{ issue: "3", where: 'sequence "U2"' },
		]);
		assert.deepEqual(view.missing, [{ issue: "2", where: 'sequence "U2"' }]);
		assert.equal(view.drift.length, 3);
	});

	test("a truncated issue list reports referenced issues as unscanned, not missing", () => {
		const view = computeQueueView(
			manifest({ sequences: [{ issues: ["1", "2"], name: "U2" }] }),
			liveTruncated(issue("1")),
		);

		assert.deepEqual(view.missing, []);
		assert.deepEqual(view.unscanned, [{ issue: "2", where: 'sequence "U2"' }]);
		assert.equal(view.drift.length, 1);
		assert.match(view.drift[0] ?? "", /not scanned/u);
		assert.match(renderQueueText(view), /Unscanned \(issue list truncated\):/u);
	});
});

describe("queue text rendering", () => {
	test("renders sequences, rules, and drift sections", () => {
		const view = computeQueueView(
			manifest({
				sequences: [
					{
						issues: ["1"],
						name: "U2",
						notes: "first batch",
					},
				],
				serialized: [{ issues: ["1", "3"], name: "R1", reason: "same file" }],
			}),
			live(issue("1"), issue("3")),
		);

		const text = renderQueueText(view);
		assert.match(text, /Sandcastle queue \(live\)/u);
		assert.match(text, /Manifest updated: 2026-01-01T00:00:00\.000Z/u);
		assert.match(text, /✓ READY\s+U2 \(1 issue\(s\)\)/u);
		assert.match(text, /branch: sandcastle\/integration\/U2/u);
		assert.match(text, /· first batch/u);
		assert.match(text, /Serialization rules:/u);
		assert.match(text, /R1 \(1,3\) — same file/u);
		assert.ok(!text.includes("Gated:"), "the parking bucket section is gone");
		assert.ok(!text.includes("Human (never queued):"), "the human bucket section is gone");
	});

	test("renders a batch label, member roles, notes, and an unmet run-order gate", () => {
		const view = computeQueueView(
			manifest({
				sequences: [
					{
						after: "audio-seam-work",
						issues: ["1", "2"],
						name: "V",
						notes: "vfx surface · one chain",
						roles: { "1": "engine sounds", "2": "scoring id" },
						title: "vfx surface",
					},
				],
			}),
			live(issue("1"), issue("2")),
			{ gates: new Map([["audio-seam-work", 'waiting on integration "audio-seam-work"']]) },
		);

		const text = renderQueueText(view);
		assert.match(text, /V — vfx surface \(2 issue\(s\)\)/u);
		assert.match(text, /#1 engine sounds · #2 scoring id/u);
		assert.match(text, /⏸ GATED/u);
		assert.match(text, /waiting on integration "audio-seam-work"/u);
	});

	test("an empty queue renders a never-updated header with no drift", () => {
		const text = renderQueueText(computeQueueView(manifest({ updatedAt: "" }), live()));

		assert.match(text, /Manifest updated: never/u);
		assert.ok(!text.includes("Drift:"));
	});
});
