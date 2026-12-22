/*
 * Guards for the queue command layer's one-seam policy.
 *
 * The refactor's contract is structural as much as behavioural: every queue subcommand receives its
 * collaborators through `QueueContext`, and executor modules do not reach past it into config,
 * process state, locks, leases, cancellation, or output globals. These source checks are cheap and
 * catch a regression where a new branch reintroduces a direct read.
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, test } from "vitest";

const queueDir = dirname(fileURLToPath(import.meta.url));

function source(file: string): string {
	return readFileSync(join(queueDir, file), "utf-8");
}

function productionSources(): Array<string> {
	return readdirSync(queueDir).filter(
		(file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && file !== "test-helpers.ts",
	);
}

describe("queue one-seam policy", () => {
	test("no QueueRunDeps or LandDeps dependency bag remains in production queue sources", () => {
		for (const file of productionSources()) {
			const text = source(file);
			assert.doesNotMatch(text, /\bQueueRunDeps\b/u, `${file} still names QueueRunDeps`);
			assert.doesNotMatch(text, /\bLandDeps\b/u, `${file} still names LandDeps`);
		}
	});

	test("the context documents the one-seam policy and per-lane reconstruction", () => {
		const text = source("context.ts");
		assert.match(text, /only seam for the queue command layer/u);
		assert.match(text, /reconstructed in a fresh context/u);
	});

	test("run and pool executors keep config, process, lock, lease, and cancellation behind context", () => {
		const run = source("run.ts");
		assert.doesNotMatch(run, /from "\.\.\/runtime\.js"/u);
		assert.doesNotMatch(run, /from "\.\/lease\.js"/u);
		assert.doesNotMatch(run, /from "\.\/persist\.js"/u);
		assert.doesNotMatch(run, /from "\.\.\/state\.js"/u);
		assert.doesNotMatch(run, /from "\.\.\/sequential\.js"/u);
		assert.doesNotMatch(run, /from "\.\/output\.js"/u);
		assert.doesNotMatch(
			run,
			/import \{[^}]*\b(?:CancelError|cancellation|installCancelHandlers)\b[^}]*\} from "\.\.\/cancel\.js"/u,
		);
		assert.doesNotMatch(run, /import \{[^}]*\bacquireQueueLock\b[^}]*\} from "\.\/lock\.js"/u);
		assert.doesNotMatch(run, /\breadQueueManifest\(/u);
		assert.doesNotMatch(run, /\btransactQueueManifest\b/u);

		const pool = source("pool.ts");
		assert.doesNotMatch(pool, /from "\.\.\/runtime\.js"/u);
		assert.doesNotMatch(pool, /from "\.\.\/cancel\.js"/u);
		assert.doesNotMatch(pool, /node:child_process/u);
		assert.doesNotMatch(pool, /node:fs/u);
		assert.doesNotMatch(pool, /\bprocess\.[a-zA-Z]/u, "process access lives in lane.ts");
		assert.doesNotMatch(pool, /\bemitJson\b|\bemitText\b/u);
		assert.doesNotMatch(pool, /\breadQueueManifest\(/u);
		assert.doesNotMatch(pool, /\bfetchLiveQueueState\b/u);
	});

	test("cancel, ops, land, and clean executors cross the context instead of lower globals", () => {
		const cancel = source("cancel.ts");
		assert.doesNotMatch(cancel, /node:fs/u);
		assert.doesNotMatch(cancel, /from "\.\/lock\.js"/u);
		assert.doesNotMatch(cancel, /from "\.\/lease\.js"/u);
		assert.doesNotMatch(cancel, /\brmSync\b|\bclearStaleLease\b|\blistQueueLocks\b/u);

		const ops = source("ops.ts");
		assert.doesNotMatch(ops, /from "\.\.\/git\.js"/u);
		assert.doesNotMatch(ops, /from "\.\.\/state\.js"/u);
		assert.doesNotMatch(
			ops,
			/(?<!context\.)\b(?:currentSandcastleIssue|isIssueComplete|readState)\(/u,
		);

		const land = source("land.ts");
		assert.doesNotMatch(land, /\bdefaultRun\b|\btransactQueueManifest\b/u);
		assert.doesNotMatch(land, /\bfetchLiveQueueState\b|\bconfig\.|\bio\./u);

		const clean = source("clean.ts");
		assert.doesNotMatch(clean, /\bintegrationNamesOnDisk\b/u);
		assert.doesNotMatch(clean, /\bemitJson\b|\bemitText\b|\bfetchLiveQueueState\b/u);
	});

	test("command routing and serve remove the module-global bypasses", () => {
		const commands = source("commands.ts");
		assert.doesNotMatch(commands, /from "\.\/graph-write\.js"/u);
		assert.doesNotMatch(commands, /from "\.\/comment\.js"/u);
		assert.doesNotMatch(
			commands,
			/import[^;]*\b(?:openBrowser|startQueueServer|writeGraphPage|upsertGraphComment)\b[^;]*;/u,
		);

		const serve = source("serve.ts");
		assert.doesNotMatch(serve, /\bliveQueueView\b/u);
	});
});
