import { StructuredOutputError } from "@ai-hero/sandcastle";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "vitest";

import { CancelError, cancellation } from "./cancel.js";
import {
	InvalidReviewVerdictError,
	MissingCompletionMarkerError,
	PhaseBudgetError,
	readReviewVerdict,
	resolvePhaseBudgetMs,
	runMarkerPhase,
} from "./markers.js";
import { ConfigReloadError } from "./reload.js";
import { isFatalProviderError } from "./retry.js";
import { registerTestHooks } from "./test-helpers.js";

registerTestHooks();

const tmpDirs: Array<string> = [];

afterEach(() => {
	for (const dir of tmpDirs.splice(0)) {
		rmSync(dir, { force: true, recursive: true });
	}
});

describe("phase budget", () => {
	const savedBudget = process.env.SANDCASTLE_PHASE_BUDGET_MINUTES;
	const savedReload = process.env.SANDCASTLE_RELOAD_CHECK_SECONDS;

	afterEach(() => {
		if (savedBudget === undefined) {
			delete process.env.SANDCASTLE_PHASE_BUDGET_MINUTES;
		} else {
			process.env.SANDCASTLE_PHASE_BUDGET_MINUTES = savedBudget;
		}

		if (savedReload === undefined) {
			delete process.env.SANDCASTLE_RELOAD_CHECK_SECONDS;
		} else {
			process.env.SANDCASTLE_RELOAD_CHECK_SECONDS = savedReload;
		}
	});

	function markerPathFor(): string {
		const dir = mkdtempSync(join(tmpdir(), "sandcastle-budget-"));
		tmpDirs.push(dir);
		return join(dir, "test-phase.completed");
	}

	test("resolvePhaseBudgetMs defaults to 120 minutes", () => {
		delete process.env.SANDCASTLE_PHASE_BUDGET_MINUTES;
		assert.equal(resolvePhaseBudgetMs(), 120 * 60_000);
	});

	test("resolvePhaseBudgetMs reads the env, 0 disables, invalid falls back", () => {
		process.env.SANDCASTLE_PHASE_BUDGET_MINUTES = "5";
		assert.equal(resolvePhaseBudgetMs(), 5 * 60_000);

		process.env.SANDCASTLE_PHASE_BUDGET_MINUTES = "0";
		assert.equal(resolvePhaseBudgetMs(), 0);

		process.env.SANDCASTLE_PHASE_BUDGET_MINUTES = "banana";
		assert.equal(resolvePhaseBudgetMs(), 120 * 60_000);
	});

	test("an attempt that outlives the budget is killed with PhaseBudgetError", async () => {
		process.env.SANDCASTLE_PHASE_BUDGET_MINUTES = "1";
		const marker = markerPathFor();
		/*
		 * A 1-minute real hang would slow the suite, so the run resolves on the
		 * abort event itself — the same rejection upstream's signal handling
		 * produces (`signal.throwIfAborted()` surfaces the reason).
		 */
		await assert.rejects(
			runMarkerPhase({
				agentBackend: "dirac",
				effort: "high",
				marker,
				model: "m",
				name: "budget test",
				promptArgs: {},
				promptFile: "unused.md",
				run: (options) =>
					new Promise<never>((_resolve, reject) => {
						options.signal?.addEventListener("abort", () => {
							reject(options.signal?.reason);
						});
					}),
			}),
			(error: unknown) => {
				assert.ok(
					error instanceof PhaseBudgetError,
					`expected PhaseBudgetError, got ${error}`,
				);
				assert.match(String(error), /Phase budget exceeded/);
				return true;
			},
		);
	});

	test("a completed attempt is unaffected by the budget timer", async () => {
		process.env.SANDCASTLE_PHASE_BUDGET_MINUTES = "1";
		const marker = markerPathFor();
		// runMarkerPhase fails without a marker; the point is the budget didn't fire first.
		await assert.rejects(
			runMarkerPhase({
				agentBackend: "dirac",
				effort: "high",
				marker,
				model: "m",
				name: "budget test",
				promptArgs: {},
				promptFile: "unused.md",
				run: async () => ({ commits: [] }) as never,
			}),
			/marker/,
		);
	});

	test("a budget kill after the marker was written counts as complete", async () => {
		process.env.SANDCASTLE_PHASE_BUDGET_MINUTES = "1";
		const marker = markerPathFor();
		/*
		 * The production race: the agent touches the marker, then the budget fires and upstream
		 * rejects with the abort reason before runMarkerPhase's own marker check runs. The marker
		 * was cleared at attempt start, so its presence is proof this attempt finished — the phase
		 * must resolve, not reject into a retry that deletes the marker.
		 */
		const result = await runMarkerPhase({
			agentBackend: "dirac",
			effort: "high",
			marker,
			model: "m",
			name: "budget test",
			promptArgs: {},
			promptFile: "unused.md",
			run: (options) => {
				writeFileSync(marker, "");
				// Never resolves: rejects only on the budget abort, exactly as upstream does.
				return new Promise<never>((_resolve, reject) => {
					options.signal?.addEventListener("abort", () => {
						reject(options.signal?.reason);
					});
				});
			},
		});
		assert.deepEqual(result.commits, []);
	});

	test("a non-budget failure after the marker was written also counts as complete", async () => {
		process.env.SANDCASTLE_PHASE_BUDGET_MINUTES = "0";
		const marker = markerPathFor();
		const result = await runMarkerPhase({
			agentBackend: "dirac",
			effort: "high",
			marker,
			model: "m",
			name: "budget test",
			promptArgs: {},
			promptFile: "unused.md",
			run: async () => {
				writeFileSync(marker, "");
				throw new Error("agent crashed after finishing");
			},
		});
		assert.deepEqual(result.commits, []);
	});

	test("a marker cannot replace structured output rejected by the provider", async () => {
		process.env.SANDCASTLE_PHASE_BUDGET_MINUTES = "0";
		const marker = markerPathFor();
		const error = new StructuredOutputError("plan failed schema validation", {
			tag: "plan",
			rawMatched: "{}",
			commits: [],
			branch: "test",
		});
		await assert.rejects(
			runMarkerPhase({
				agentBackend: "dirac",
				effort: "high",
				marker,
				model: "m",
				name: "planner test",
				promptArgs: {},
				promptFile: "unused.md",
				run: async () => {
					writeFileSync(marker, "");
					throw error;
				},
			}),
			(errorThrown) => errorThrown === error,
		);
	});

	test("a failure with no marker still rejects", async () => {
		process.env.SANDCASTLE_PHASE_BUDGET_MINUTES = "0";
		const marker = markerPathFor();
		await assert.rejects(
			runMarkerPhase({
				agentBackend: "dirac",
				effort: "high",
				marker,
				model: "m",
				name: "budget test",
				promptArgs: {},
				promptFile: "unused.md",
				run: async () => {
					throw new Error("agent crashed before finishing");
				},
			}),
			/agent crashed before finishing/,
		);
	});

	test("a verdict phase accepts APPROVED or BLOCKED with surrounding whitespace", async () => {
		process.env.SANDCASTLE_PHASE_BUDGET_MINUTES = "0";
		for (const content of ["APPROVED", "  BLOCKED\n", "\nAPPROVED\r\n"]) {
			const marker = markerPathFor();
			await runMarkerPhase({
				agentBackend: "dirac",
				completionContext: { verdict: true },
				effort: "high",
				marker,
				model: "m",
				name: "review test",
				promptArgs: {},
				promptFile: "unused.md",
				run: async () => {
					writeFileSync(marker, content);
					return { commits: [] } as never;
				},
			});
			assert.equal(readReviewVerdict(marker), content.trim());
		}
	});

	test("a verdict phase rejects an empty, prose, or unknown marker as missing", async () => {
		process.env.SANDCASTLE_PHASE_BUDGET_MINUTES = "0";
		for (const content of [
			"",
			"approved",
			"APPROVED with notes",
			"Sandcastle-Review: APPROVED",
		]) {
			const marker = markerPathFor();
			await assert.rejects(
				runMarkerPhase({
					agentBackend: "dirac",
					completionContext: { verdict: true },
					effort: "high",
					marker,
					model: "m",
					name: "review test",
					promptArgs: {},
					promptFile: "unused.md",
					run: async () => {
						writeFileSync(marker, content);
						return { commits: [] } as never;
					},
				}),
				(error: unknown) =>
					error instanceof InvalidReviewVerdictError &&
					error instanceof MissingCompletionMarkerError,
			);
		}
	});

	test("a kill after an invalid verdict is not rescued as complete", async () => {
		process.env.SANDCASTLE_PHASE_BUDGET_MINUTES = "0";
		const marker = markerPathFor();
		await assert.rejects(
			runMarkerPhase({
				agentBackend: "dirac",
				completionContext: { verdict: true },
				effort: "high",
				marker,
				model: "m",
				name: "review test",
				promptArgs: {},
				promptFile: "unused.md",
				run: async () => {
					writeFileSync(marker, "");
					throw new Error("agent crashed after touching");
				},
			}),
			InvalidReviewVerdictError,
		);
	});

	test("PhaseBudgetError is retryable, not fatal", () => {
		assert.equal(isFatalProviderError(new PhaseBudgetError(120)), false);
	});

	test("the config watcher aborts the attempt with ConfigReloadError", async () => {
		/*
		 * The tick is the only thing that can end an attempt when the selection moves, so it has to
		 * reach the same abort controller the budget and cancellation use — one way for an attempt to
		 * end, one error type per reason.
		 */
		process.env.SANDCASTLE_PHASE_BUDGET_MINUTES = "0";
		process.env.SANDCASTLE_RELOAD_CHECK_SECONDS = "1";
		const marker = markerPathFor();
		let ticks = 0;

		const phase = runMarkerPhase({
			agentBackend: "dirac",
			effort: "high",
			marker,
			model: "m",
			name: "reload test",
			promptArgs: {},
			promptFile: "unused.md",
			run: (options) =>
				new Promise<never>((_resolve, reject) => {
					options.signal?.addEventListener("abort", () => {
						reject(options.signal?.reason);
					});
				}),
			/* Answers "moved" whenever it is asked; the first ask is the tick at reloadCheckMs. */
			watchConfig: () => {
				ticks += 1;
				return "implement zcode/a → zcode/b";
			},
		});

		await assert.rejects(phase, (error: unknown) => {
			assert.ok(
				error instanceof ConfigReloadError,
				`expected ConfigReloadError, got ${error}`,
			);
			assert.match(String(error), /implement zcode\/a → zcode\/b/u);
			return true;
		});
		assert.equal(ticks, 1, "the abort must stop further ticks");
	});

	test("an operator cancel aborts the in-flight agent, even with the budget disabled", async () => {
		/*
		 * The budget is off in production by default, which is exactly why cancellation cannot ride
		 * on the budget controller's timer: the signal has to be passed unconditionally or `Ctrl+C`
		 * would do nothing to a phase that can run for hours.
		 */
		process.env.SANDCASTLE_PHASE_BUDGET_MINUTES = "0";
		const marker = markerPathFor();
		let seenAbort = false;

		const phase = runMarkerPhase({
			agentBackend: "dirac",
			effort: "high",
			marker,
			model: "m",
			name: "cancel test",
			promptArgs: {},
			promptFile: "unused.md",
			run: (options) =>
				// Never resolves on its own: only the abort can end it, as upstream does.
				new Promise<never>((_resolve, reject) => {
					options.signal?.addEventListener("abort", () => {
						seenAbort = true;
						reject(options.signal?.reason);
					});
				}),
		});

		/* Requesting on the next tick gives the phase time to subscribe first. */
		setTimeout(() => {
			cancellation.request();
		}, 0);

		await assert.rejects(phase, (err: unknown) => err instanceof CancelError);
		assert.equal(seenAbort, true, "the agent must have received the abort");
	});
});
