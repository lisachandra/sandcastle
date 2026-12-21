import assert from "node:assert/strict";
import { describe, test } from "vitest";

import { registerTestHooks } from "../test-helpers.js";
import { loadQueueState } from "./context.js";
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

function manifest(overrides: Partial<QueueManifest> = {}): QueueManifest {
	return {
		...emptyQueueManifest(),
		updatedAt: "2026-01-01T00:00:00.000Z",
		...overrides,
	};
}

describe("queue state derivation", () => {
	test("loadQueueState folds gate reasons and chain drift into one view", () => {
		const queueManifest = manifest({
			sequences: [{ after: "gate-work", issues: ["1", "2"], name: "A" }],
		});
		const liveState: LiveQueueState = {
			issues: new Map([
				["1", issue("1")],
				["2", issue("2", { state: "CLOSED" })],
			]),
			readyIssues: [],
			truncated: false,
		};
		const calls = { chainDrift: 0, fetchLive: 0, gates: 0, readManifest: 0 };
		const gateReason = 'waiting on integration "gate-work"';
		const chainLine = 'Chain break in batch "A": b (#2) does not contain a (#1)';
		const state = loadQueueState({
			chainDrift: (current) => {
				calls.chainDrift += 1;
				assert.equal(current, queueManifest);
				return [chainLine];
			},
			fetchLive: (current) => {
				calls.fetchLive += 1;
				assert.equal(current, queueManifest);
				return liveState;
			},
			gates: (current) => {
				calls.gates += 1;
				assert.equal(current, queueManifest);
				return new Map([["gate-work", gateReason]]);
			},
			readManifest: () => {
				calls.readManifest += 1;
				return queueManifest;
			},
		});

		assert.deepEqual(calls, { chainDrift: 1, fetchLive: 1, gates: 1, readManifest: 1 });
		assert.equal(state.manifest, queueManifest);
		assert.equal(state.live, liveState);
		const sequence = state.view.sequences[0];
		assert.ok(sequence !== undefined);
		assert.equal(sequence.status, "GATED");
		assert.deepEqual(sequence.reasons, [gateReason, "#2 closed"]);
		assert.ok(
			state.view.drift.includes('#2 is referenced (sequence "A") but CLOSED'),
			"structural drift stays in the view",
		);
		assert.ok(state.view.drift.includes(chainLine), "chain drift joins the same drift list");
	});
});
