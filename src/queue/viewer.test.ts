import assert from "node:assert/strict";
import { test } from "vitest";
import { progress, QueueView, viewer } from "./viewer.js";

test("lane reuse does not steal integration progress or accept stale events", async () => {
	const lines: Array<string> = [];
	const view = new QueueView(
		2,
		(line) => {
			lines.push(line);
		},
		false,
	);
	await view.run(async () => {
		const old = view.start(0, "bots", "codex");
		view.start(1, "replay", "codex");
		old({ stage: "Design · #1" });
		view.finish(0, true);
		await view.land("bots", async () => {
			view.start(0, "shop", "codex")({ stage: "Implement · #3" });
			old({ stage: "Stale" });
			progress()?.({ stage: "Drafting PR", warning: "Setup failed · ignored · bots.log" });
			const frame = view.frame(100, 20).join("\n");
			assert.match(frame, /L1.*shop.*Implement/u);
			assert.match(frame, /L2.*replay/u);
			assert.match(frame, /PR.*bots.*Drafting PR/u);
			assert.doesNotMatch(frame, /Stale/u);
			return { ok: true };
		});
		view.idle("blocked by #4 · waiting for #5");
		view.stop("Lease expired");
		assert.match(view.frame(80, 24)[0]!, /Lease expired/u);
		assert.ok(view.frame(24, 6).every((line) => line.length < 24));
	});
	assert.equal(viewer(), undefined);
	assert.match(lines.join("\n"), /Setup failed · ignored/u);
	assert.ok(!lines.join("").includes(String.fromCharCode(27)));
});
