import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "vitest";

import { saveSession, sessionFilePath } from "./providers/session-store.js";
import { logsDir } from "./runtime.js";
import { inspectSession } from "./session-inspect.js";
import { registerTestHooks, uniqueIssue } from "./test-helpers.js";

registerTestHooks();

test("session inspection resolves IDs and issue references with bounded local evidence", () => {
	const issue = uniqueIssue();
	const scope = `${issue}.session`;
	const sessionId = `sess_${issue}`;
	const log = resolve(logsDir, `issue-${issue}.log`);
	saveSession(scope, { backend: "zcode", sessionId });
	mkdirSync(logsDir, { recursive: true });
	writeFileSync(log, "first\nsecond\nthird");
	try {
		const result = inspectSession(sessionId, 1, 1) as {
			logs: Array<{ lines: Array<string>; nextOffset: number }>;
			sessions: Array<{ scope: string }>;
		};
		assert.equal(result.sessions[0]?.scope, scope);
		assert.deepEqual(result.logs[0]?.lines, ["second"]);
		assert.equal(result.logs[0]?.nextOffset, 2);
		assert.deepEqual(inspectSession(`#${issue}`, 1, 1), {
			...(inspectSession(sessionId, 1, 1) as object),
			reference: `#${issue}`,
		});
		assert.throws(() => inspectSession("../foreign"), /No recorded/);
		assert.throws(() => inspectSession(issue, 0, 201), /between 1 and 200/);
	} finally {
		rmSync(sessionFilePath(scope), { force: true });
		rmSync(log, { force: true });
	}
});
