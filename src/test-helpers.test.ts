import assert from "node:assert/strict";
import { describe, test, vi } from "vitest";

import { isLaneChild } from "./queue/lane.js";
import { registerTestHooks } from "./test-helpers.js";

registerTestHooks();

describe("runner environment isolation", () => {
	test("loading the test hooks scrubs runner-only environment markers", async () => {
		process.env.SANDCASTLE_QUEUE_RUN_CHILD = "1";
		process.env.SANDCASTLE_MARKER_COMPLETED = ".tmp/sandcastle-tests/missing.marker";
		assert.equal(isLaneChild(), true, "precondition: the lane marker reads as a lane child");

		vi.resetModules();
		await import("./test-helpers.js");

		assert.equal(process.env.SANDCASTLE_QUEUE_RUN_CHILD, undefined);
		assert.equal(process.env.SANDCASTLE_MARKER_COMPLETED, undefined);
		assert.equal(process.env.SANDCASTLE_PHASE_MAX_RETRIES, "0");
		assert.equal(isLaneChild(), false);
	});
});
