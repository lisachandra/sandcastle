import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test, vi } from "vitest";

import type { SandboxRunOptions } from "@ai-hero/sandcastle";
import { CancelError, cancellation } from "./cancel.js";
import { MissingCompletionMarkerError, PhaseBudgetError } from "./markers.js";
import { type PhaseAttempt, runPhase } from "./phase.js";
import { MISSING_MARKER_PROTOCOL_LINE } from "./providers/marker.js";
import { clearSession, saveSession } from "./providers/session-store.js";
import { ConfigReloadError } from "./reload.js";
import { io } from "./runtime.js";
import { emptyRun, registerTestHooks, tmpRoot, uniqueIssue } from "./test-helpers.js";

registerTestHooks();
const scopes: Array<string> = [];
const directories: Array<string> = [];

afterEach(() => {
	for (const scope of scopes.splice(0)) {
		clearSession(scope);
	}
	for (const directory of directories.splice(0)) {
		rmSync(directory, { force: true, recursive: true });
	}
});

function fixture(run: PhaseAttempt["run"], stored = true): PhaseAttempt {
	const scope = `marker-recovery-${uniqueIssue()}`;
	scopes.push(scope);
	const directory = join(tmpRoot, scope);
	directories.push(directory);
	mkdirSync(directory, { recursive: true });
	if (stored) {
		saveSession(scope, { backend: "dirac", sessionId: "session-recovery-test" });
	}
	return {
		logPath: join(directory, "execution.log"),
		digest: false,
		marker: join(directory, "phase.completed"),
		name: "review test",
		promptArgs: { REQUIREMENT: "preserve original acceptance" },
		promptFile: "unused.md",
		run,
		scope,
		selection: { agentBackend: "dirac", model: "m", effort: "high" },
	};
}

describe("completion reminder", () => {
	test.each(["design", "implement", "review", "planner", "integration"])(
		"%s recovers once in the same session with original requirements",
		async (phase) => {
			const calls: Array<SandboxRunOptions> = [];
			const attempt = fixture(async (options) => {
				calls.push(options);
				if (calls.length === 2) {
					writeFileSync(attempt.marker, "");
				}
				return emptyRun();
			});
			await runPhase(phase, () => attempt, 0);
			assert.equal(calls.length, 2);
			assert.equal(
				(calls[0] as SandboxRunOptions & { resumeSession?: string }).resumeSession,
				"session-recovery-test",
			);
			assert.equal(
				(calls[1] as SandboxRunOptions & { resumeSession?: string }).resumeSession,
				"session-recovery-test",
			);
			assert.equal(calls[1]?.promptArgs?.REQUIREMENT, "preserve original acceptance");
			assert.match(String(calls[1]?.promptArgs?.COMPLETION), /COMPLETION REMINDER/);
			assert.match(String(calls[1]?.promptArgs?.COMPLETION), /Do not repeat completed work/);
			assert.match(readFileSync(attempt.logPath, "utf8"), /one same-session reminder/);
		},
	);

	test("wrapper's clean-exit signal recovers even when upstream throws", async () => {
		let calls = 0;
		const attempt = fixture(async (options) => {
			calls++;
			if (calls === 1) {
				options.agent.parseStreamLine(MISSING_MARKER_PROTOCOL_LINE);
				throw new Error("provider exited with code 1");
			}
			writeFileSync(attempt.marker, "");
			return emptyRun();
		});
		await runPhase("review", () => attempt, 0);
		assert.equal(calls, 2);
	});

	test("a missing marker after the reminder falls back to ordinary retry and backoff", async () => {
		let calls = 0;
		const sleeps: Array<number> = [];
		io.sleep = async (ms) => {
			sleeps.push(ms);
		};
		const attempt = fixture(async () => {
			calls++;
			if (calls === 3) {
				writeFileSync(attempt.marker, "");
			}
			return emptyRun();
		});
		await runPhase("review", () => attempt, 1);
		assert.equal(calls, 3);
		assert.deepEqual(sleeps, [30_000]);
	});

	test("no resumable session means no immediate reminder", async () => {
		let calls = 0;
		const attempt = fixture(async () => {
			calls++;
			return emptyRun();
		}, false);
		await assert.rejects(
			runPhase("review", () => attempt, 0),
			MissingCompletionMarkerError,
		);
		assert.equal(calls, 1);
		assert.equal(existsSync(attempt.marker), false);
	});

	test.each([new Error("provider crashed"), new PhaseBudgetError(120), new CancelError()])(
		"does not remind on other failures: %s",
		async (failure) => {
			let calls = 0;
			const attempt = fixture(async () => {
				calls++;
				throw failure;
			});
			await assert.rejects(runPhase("review", () => attempt, 0));
			assert.equal(calls, 1);
		},
	);

	test("a session captured during the failed first turn is used by the reminder", async () => {
		let calls = 0;
		const attempt = fixture(async (options) => {
			calls++;
			if (calls === 1) {
				const { logging } = options;
				if (typeof logging === "object" && "onAgentStreamEvent" in logging) {
					logging.onAgentStreamEvent?.({
						type: "raw",
						iteration: 1,
						timestamp: new Date(),
						line: '{"type":"task_started","taskId":"new-captured-session"}',
					});
				}
			} else {
				assert.equal(
					(options as SandboxRunOptions & { resumeSession?: string }).resumeSession,
					"new-captured-session",
				);
				writeFileSync(attempt.marker, "");
			}
			return emptyRun();
		}, false);
		await runPhase("review", () => attempt, 0);
		assert.equal(calls, 2);
	});

	test("a reminder cannot reset the original attempt's time budget", async () => {
		const clock = vi.spyOn(Date, "now");
		let now = 1_000;
		clock.mockImplementation(() => now);
		process.env.SANDCASTLE_PHASE_BUDGET_MINUTES = "1";
		let calls = 0;
		const attempt = fixture(async () => {
			calls++;
			now += 60_001;
			return emptyRun();
		});
		try {
			await assert.rejects(
				runPhase("review", () => attempt, 0),
				PhaseBudgetError,
			);
			assert.equal(calls, 1);
		} finally {
			clock.mockRestore();
		}
	});

	test("disabled resume never sends a fresh-session reminder", async () => {
		process.env.SANDCASTLE_NO_SESSION_RESUME = "1";
		let calls = 0;
		const attempt = fixture(async () => {
			calls++;
			return emptyRun();
		});
		await assert.rejects(
			runPhase("review", () => attempt, 0),
			MissingCompletionMarkerError,
		);
		assert.equal(calls, 1);
	});

	test("a reload starts a normal attempt, not a completion reminder", async () => {
		let calls = 0;
		const attempt = fixture(async (options) => {
			calls++;
			if (calls === 1) {
				throw new ConfigReloadError("selection changed");
			}
			assert.doesNotMatch(String(options.promptArgs?.COMPLETION), /COMPLETION REMINDER/);
			writeFileSync(attempt.marker, "");
			return emptyRun();
		});
		await runPhase("review", () => attempt, 0);
		assert.equal(calls, 2);
	});

	test("operator cancellation prevents an immediate reminder", async () => {
		let calls = 0;
		const attempt = fixture(async () => {
			calls++;
			cancellation.request();
			return emptyRun();
		});
		await assert.rejects(
			runPhase("review", () => attempt, 0),
			CancelError,
		);
		assert.equal(calls, 1);
	});
});
