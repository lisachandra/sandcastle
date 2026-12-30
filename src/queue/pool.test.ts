import { QueueView } from "./viewer.js";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "vitest";

import { cancellation } from "../cancel.js";
import { parseArgs } from "../cli.js";
import type { AgentProfile } from "../config.js";
import { config, io } from "../runtime.js";
import { ExitError, registerTestHooks, tmpRoot } from "../test-helpers.js";
import { createQueueContext } from "./context.js";
import { laneArgs, type LaneOutcome, type LaneSpawnParams } from "./lane.js";
import { queueLockPath, runLockName } from "./lock.js";
import { emptyQueueManifest, type QueueManifest, writeQueueManifest } from "./manifest.js";
import { runParallelPool as runPool } from "./pool.js";
import { profileByName, profileForLane, resolveLaneAgents } from "./profile.js";

registerTestHooks();

/** Runs the context-driven pool with a stub lane starter replacing the production child spawner. */
function runParallelPool(
	parsed: ReturnType<typeof parseArgs>,
	spawnLane: (params: LaneSpawnParams) => Promise<LaneOutcome>,
) {
	return runPool(parsed, { ...createQueueContext(parsed), spawnLane });
}

const primary = join(tmpRoot, "pool-primary");
const relativeManifest = "sandcastle.queue.pool.json";
const manifestPath = join(primary, relativeManifest);

const flash: AgentProfile = {
	backend: "zcode",
	effort: "high",
	model: "flash-model",
	name: "flash",
};

const deep: AgentProfile = {
	backend: "dirac",
	effort: "max",
	model: "deep-model",
	name: "deep",
};

interface GhIssue {
	labels: Array<{ name: string }>;
	number: number;
	state: string;
	title: string;
}

function makeIssue(number: number): GhIssue {
	return {
		labels: [{ name: config.labels.readyForAgent }],
		number,
		state: "OPEN",
		title: `feat(queue): issue ${String(number)}`,
	};
}

/** Stubs the `gh` and `git` surfaces the pooled scheduler reads. */
function stubGh(issues: ReadonlyArray<GhIssue>): void {
	io.execSync = ((command: string) => {
		const text = String(command);
		if (text.startsWith("gh issue list")) {
			return JSON.stringify(issues);
		}

		if (text.startsWith("gh issue view")) {
			return JSON.stringify({ comments: [] });
		}

		if (text.startsWith("gh repo view")) {
			return "owner/repo";
		}

		throw new Error(`unexpected execSync: ${text}`);
	}) as typeof io.execSync;

	io.execFileSync = ((command: string, args?: string | ReadonlyArray<string>) => {
		const argv = Array.isArray(args) ? args.map(String) : [];
		if (command === "git" && argv[0] === "rev-parse") {
			return join(primary, ".git");
		}

		if (command === "gh" && argv[0] === "api") {
			const nodes = Object.fromEntries(
				issues.map((entry) => [
					`i${String(entry.number)}`,
					{ blockedBy: { nodes: [] }, number: entry.number, state: entry.state },
				]),
			);
			return JSON.stringify({ data: { repository: nodes } });
		}

		throw new Error(`unexpected execFileSync: ${command} ${argv.join(" ")}`);
	}) as typeof io.execFileSync;
}

/** Writes a manifest and stubs `gh`; returns the captured exit codes. */
function stage(
	sequences: QueueManifest["sequences"],
	live: ReadonlyArray<GhIssue>,
): { codes: Array<number> } {
	rmSync(manifestPath, { force: true });
	rmSync(queueLockPath(runLockName), { force: true });
	config.queue.file = relativeManifest;
	config.queue.commit = false;
	config.queue.lease = "off";
	writeQueueManifest({ ...emptyQueueManifest(), sequences }, manifestPath);
	stubGh(live);

	const codes: Array<number> = [];
	io.exit = (code: number): never => {
		codes.push(code);
		throw new ExitError(code);
	};

	return { codes };
}

/** Parses `queue run --parallel` argv against an explicit catalog. */
function options(
	catalog: Array<AgentProfile>,
	argv: ReadonlyArray<string>,
): ReturnType<typeof parseArgs> {
	config.agents.catalog = catalog;
	config.queue.parallel = 3;
	return parseArgs([...argv, "--model", "test-model"]);
}

/** Collects console output while a stub runs, so assertions can read the lane report. */
async function capture<T>(run: () => Promise<T>): Promise<{ output: string; value: T }> {
	const lines: Array<string> = [];
	const original = console.log;
	const originalError = console.error;
	console.log = ((...args: Array<unknown>) => {
		lines.push(args.map(String).join(" "));
	}) as typeof console.log;
	console.error = (...args: Array<unknown>) => {
		lines.push(args.map(String).join(" "));
	};

	try {
		/*
		 * Await before reading `lines`: an object literal evaluates its properties in order, so
		 * `output: lines.join()` beside `value: await run()` snapshots the output before the run has
		 * produced any.
		 */
		const value = await run();
		return { output: lines.join("\n"), value };
	} finally {
		console.log = original;
		console.error = originalError;
	}
}

describe("lane profiles", () => {
	test("lane N draws catalog[N % length]", () => {
		assert.equal(profileForLane([flash, deep], 0)?.name, "flash");
		assert.equal(profileForLane([flash, deep], 1)?.name, "deep");
		assert.equal(profileForLane([flash, deep], 2)?.name, "flash");
		assert.equal(profileForLane([flash, deep], 3)?.name, "deep");
	});

	test("an empty catalog yields no profile", () => {
		assert.equal(profileForLane([], 0), undefined);
	});

	test("profileByName ignores an absent name and rejects an unknown one", () => {
		assert.equal(profileByName([flash, deep], undefined), undefined);
		assert.equal(profileByName([flash, deep], ""), undefined);
		assert.equal(profileByName([flash, deep], "deep")?.name, "deep");
		/*
		 * An unknown name used to fall back to lane 0, which is how a renamed profile ran a different
		 * model than the one the parent printed. The caller named a profile, so an unresolvable name
		 * must fail rather than silently substitute one.
		 */
		assert.throws(() => profileByName([flash, deep], "nope"), /is not in agents\.catalog/u);
	});

	test("a profile replaces the workflow default and keeps its step overrides", () => {
		const lane = resolveLaneAgents(
			{
				...config,
				agents: {
					...config.agents,
					steps: { review: { effort: "low" } },
				},
			},
			{ ...flash, steps: { review: { effort: "medium" } } },
		);

		assert.equal(lane.agentBackend, "zcode");
		assert.equal(lane.model, "flash-model");
		assert.equal(lane.effort, "high");
		// The profile's own step override wins over the repository's.
		assert.equal(lane.steps.review.effort, "medium");
		assert.equal(lane.steps.design.effort, "high");
	});

	test("a CLI per-step flag still beats the profile", () => {
		const lane = resolveLaneAgents(config, flash, { implement: { model: "cli-model" } });

		assert.equal(lane.steps.implement.model, "cli-model");
		assert.equal(lane.steps.design.model, "flash-model");
	});
});

describe("lane argv", () => {
	test("forwards explicit grouped policy unchanged to queue children", () => {
		for (const flag of ["--grouped", "--no-grouped"]) {
			const parsed = options([flash], ["queue", "run", flag]);
			const args = laneArgs({
				batch: "U2",
				logPath: "unused.log",
				options: parsed,
				profile: flash,
			});
			assert.ok(args.includes(flag));
		}
	});

	test("forwards behavior and withholds scheduling inputs", () => {
		const base = options(
			[flash, deep],
			[
				"queue",
				"run",
				"--parallel",
				"2",
				"--ignore-setup",
				"--push-and-delete",
				"--land",
				"--create-pr",
				"--max-issues",
				"9",
			],
		);

		const args = laneArgs({
			batch: "U2",
			logPath: "unused.log",
			options: base,
			profile: flash,
		});

		assert.deepEqual(args, [
			"queue",
			"run",
			"--name",
			"U2",
			"--once",
			"--profile",
			"flash",
			"--base",
			"main",
			"--ignore-setup",
			"--push-and-delete",
		]);
		assert.ok(!args.includes("--land"));
		assert.ok(!args.includes("--create-pr"));
		assert.ok(!args.includes("--parallel"));
		assert.ok(!args.includes("--max-issues"));
	});

	test("forwards resume policy and the base ref", () => {
		const parsed = options([flash], ["queue", "run", "--no-resume"]);
		const args = laneArgs({
			batch: "U2",
			logPath: "unused.log",
			options: { ...parsed, base: "trunk" },
			profile: flash,
		});

		assert.ok(args.includes("--no-resume"));
		assert.deepEqual(args.slice(args.indexOf("--base"), args.indexOf("--base") + 2), [
			"--base",
			"trunk",
		]);
	});
});

describe("parallel pool", () => {
	test("grouped progress stays with the correct parallel slot", async () => {
		stage(
			[
				{ issues: ["5"], name: "U1" },
				{ issues: ["6"], name: "U2" },
			],
			[makeIssue(5), makeIssue(6)],
		);
		const parsed = options([flash, deep], ["queue", "run", "--parallel", "2"]);
		const lines: Array<string> = [];
		const view = new QueueView(
			2,
			(line) => {
				lines.push(line);
			},
			false,
		);
		await view.run(async () => {
			await runParallelPool({ ...parsed, grouped: true }, async (params) => {
				params.report?.({ stage: params.batch === "U1" ? "Implement #5" : "Review #6" });
				return { ok: true };
			});
		});
		assert.ok(lines.some((line) => line.includes("L1  U1  Implement #5")));
		assert.ok(lines.some((line) => line.includes("L2  U2  Review #6")));
	});

	test("runs independent batches concurrently, one profile per lane", async () => {
		stage(
			[
				{ issues: ["5"], name: "U1" },
				{ issues: ["6"], name: "U2" },
			],
			[makeIssue(5), makeIssue(6)],
		);
		const parsed = options([flash, deep], ["queue", "run", "--parallel", "2"]);

		const started: Array<string> = [];
		const { output } = await capture(async () => {
			const result = await runParallelPool(parsed, async (params: LaneSpawnParams) => {
				started.push(`${params.batch}:${params.profile.name}`);
				return { ok: true };
			});

			assert.deepEqual(result.batches.sort(), ["U1", "U2"]);
			assert.equal(result.failures.length, 0);
			assert.equal(result.completed.length, 2);
			return result;
		});

		assert.deepEqual(started, ["U1:flash", "U2:deep"]);
		assert.match(output, /Lane 1: "U1" \[flash\]/u);
		assert.match(output, /Lane 2: "U2" \[deep\]/u);
	});

	test("a batch that grew mid-run is never re-fired into a second lane", async () => {
		/*
		 * The matchmaking-session-work regression. U1 is long; while its lane runs, U1 grows a
		 * follow-up (#7) and an unrelated batch U2 becomes ready. Reserving only *issues* left U1
		 * looking READY with one unseen member, so the freed lane re-fired U1 against the very
		 * worktrees and branches lane 1 was still inside.
		 */
		stage(
			[
				{ issues: ["5"], name: "U1" },
				{ issues: ["6"], name: "U2" },
			],
			[makeIssue(5), makeIssue(6), makeIssue(7)],
		);

		const parsed = options([flash, deep], ["queue", "run", "--parallel", "2"]);
		/** Live instances of each batch, so a duplicate is measured as overlap rather than a count. */
		const live = new Map<string, number>();
		const started: Array<string> = [];
		let peakU1 = 0;
		let grown = false;

		const { value } = await capture(async () =>
			runParallelPool(parsed, async ({ batch }: LaneSpawnParams) => {
				started.push(batch);
				const now = (live.get(batch) ?? 0) + 1;
				live.set(batch, now);
				if (batch === "U1") {
					peakU1 = Math.max(peakU1, now);
				}

				try {
					if (batch === "U1") {
						if (!grown) {
							grown = true;
							/* A review inside U1 registered a follow-up into U1's tail. */
							writeQueueManifest(
								{
									...emptyQueueManifest(),
									sequences: [
										{ issues: ["5", "7"], name: "U1" },
										{ issues: ["6"], name: "U2" },
									],
								},
								manifestPath,
							);
						}

						/*
						 * Stay in flight across U2's completion, so the freed slot's refill sees U1
						 * still running. A timer rather than a gate: the pool must still terminate,
						 * whether it wrongly re-fires U1 or correctly leaves the slot idle.
						 */
						await new Promise((resolve) => setTimeout(resolve, 30));
					}

					return { ok: true };
				} finally {
					live.set(batch, (live.get(batch) ?? 1) - 1);
				}
			}),
		);

		assert.equal(peakU1, 1, `U1 ran concurrently with itself: ${started.join(",")}`);
		assert.ok(
			value.batches.length >= 2,
			`the pool must refill the free lane rather than idle: ${started.join(",")}`,
		);
		/*
		 * The growth is not lost: #7 is reserved once the first U1 run ends, so the batch continues
		 * rather than being abandoned. Only the *overlap* was the bug.
		 */
		assert.deepEqual([...value.issues].sort(), ["5", "6", "7"]);
	});

	test("a serialization rule keeps two batches out of the same pool slot", async () => {
		stage(
			[
				{ issues: ["5"], name: "U1" },
				{ issues: ["6"], name: "U2" },
			],
			[makeIssue(5), makeIssue(6)],
		);

		// R1 says #5 and #6 must never be in flight together.
		writeQueueManifest(
			{
				...emptyQueueManifest(),
				sequences: [
					{ issues: ["5"], name: "U1" },
					{ issues: ["6"], name: "U2" },
				],
				serialized: [{ issues: ["5", "6"], name: "R1", reason: "same file" }],
			},
			manifestPath,
		);

		const parsed = options([flash, deep], ["queue", "run", "--parallel", "2"]);
		const concurrent: Array<string> = [];
		let live = 0;
		let peak = 0;

		const { value } = await capture(async () =>
			runParallelPool(parsed, async (params) => {
				live += 1;
				peak = Math.max(peak, live);
				concurrent.push(params.batch);
				await Promise.resolve();
				live -= 1;
				return { ok: true };
			}),
		);

		assert.ok(value.batches.length >= 1);
		// Both may run, but never at the same time: the second waits for the first to be reserved.
		assert.equal(peak, 1, `peak concurrency should be 1, saw ${concurrent.join(",")}`);
	});

	test("keeps going after a failed lane and reports every failure", async () => {
		stage(
			[
				{ issues: ["5"], name: "U1" },
				{ issues: ["6"], name: "U2" },
				{ issues: ["7"], name: "U3" },
			],
			[makeIssue(5), makeIssue(6), makeIssue(7)],
		);
		const parsed = options([flash], ["queue", "run", "--parallel", "1"]);

		const { output, value } = await capture(async () =>
			runParallelPool(parsed, async (params) =>
				params.batch === "U2" ? { error: "boom", ok: false } : { ok: true },
			),
		);

		assert.deepEqual(value.batches, ["U1", "U2", "U3"]);
		assert.deepEqual(
			value.failures.map((failure) => failure.batch),
			["U2"],
		);
		assert.deepEqual(
			value.completed.map((run) => run.batch),
			["U1", "U3"],
		);
		assert.match(output, /"U2" \[flash\] failed/u);
	});

	test("refuses a batch that would overshoot the budget", async () => {
		stage(
			[
				{ issues: ["5", "6"], name: "U1" },
				{ issues: ["7"], name: "U2" },
			],
			[makeIssue(5), makeIssue(6), makeIssue(7)],
		);
		const parsed = options([flash], ["queue", "run", "--parallel", "2", "--max-issues", "2"]);

		const { value } = await capture(async () =>
			runParallelPool(parsed, async () => ({ ok: true })),
		);

		// U1 fits exactly; U2's single member would be the third dispatch.
		assert.deepEqual(value.batches, ["U1"]);
	});

	test("a dry run names each lane without spawning it", async () => {
		stage(
			[
				{ issues: ["5"], name: "U1" },
				{ issues: ["6"], name: "U2" },
			],
			[makeIssue(5), makeIssue(6)],
		);
		const parsed = options([flash, deep], ["queue", "run", "--parallel", "2", "--dry-run"]);
		let spawned = 0;

		const { output, value } = await capture(async () =>
			runParallelPool(parsed, async () => {
				spawned += 1;
				return { ok: true };
			}),
		);

		assert.equal(spawned, 0);
		assert.equal(value.failures.length, 0);
		assert.match(output, /\(dry run\) lane 1 would fire "U1" \[flash\]/u);
		assert.match(output, /\(dry run\) lane 2 would fire "U2" \[deep\]/u);
	});

	test("a dry run under --json emits one lane object per prediction", async () => {
		stage(
			[
				{ issues: ["5"], name: "U1" },
				{ issues: ["6"], name: "U2" },
			],
			[makeIssue(5), makeIssue(6)],
		);
		const parsed = options(
			[flash, deep],
			["queue", "run", "--parallel", "2", "--dry-run", "--json"],
		);

		const { output } = await capture(async () =>
			runParallelPool(parsed, async () => ({ ok: true })),
		);
		const objects = output
			.split(/\r?\n/u)
			.filter((line) => line.trim().startsWith("{"))
			.map((line) => JSON.parse(line) as Record<string, unknown>);

		assert.equal(objects.length, 2);
		assert.deepEqual(objects[0], {
			batch: "U1",
			dryRun: true,
			issues: ["5"],
			kind: "lane",
			lane: 1,
			profile: "flash",
		});
		assert.equal(objects[1]?.batch, "U2");
		assert.equal(objects[1]?.profile, "deep");
	});

	test("a free lane names why it stayed free", async () => {
		/* U2's member is not ready, so lane 2 has nothing to run once lane 1 starts. */
		stage(
			[
				{ issues: ["5"], name: "U1" },
				{ issues: ["6"], name: "U2" },
			],
			[makeIssue(5), { ...makeIssue(6), labels: [] }],
		);
		const parsed = options([flash, deep], ["queue", "run", "--parallel", "2"]);

		const { output, value } = await capture(async () =>
			runParallelPool(parsed, async () => ({ ok: true })),
		);

		assert.deepEqual(value.batches, ["U1"]);
		assert.equal(value.idleReasons?.length, 1);
		assert.match(value.idleReasons?.[0] ?? "", /U2.*GATED.*missing ready-for-agent/u);
		assert.match(output, /1 lane\(s\) idle: sequence "U2" is GATED/u);
	});

	test("a saturated pool reports no idle reason", async () => {
		stage(
			[
				{ issues: ["5"], name: "U1" },
				{ issues: ["6"], name: "U2" },
			],
			[makeIssue(5), makeIssue(6)],
		);
		const parsed = options([flash, deep], ["queue", "run", "--parallel", "2"]);

		const { value } = await capture(async () =>
			runParallelPool(parsed, async () => ({ ok: true })),
		);

		assert.deepEqual(value.idleReasons, []);
	});

	test("the pool reports its own duration, saturation, and per-batch timings", async () => {
		stage(
			[
				{ issues: ["5"], name: "U1" },
				{ issues: ["6"], name: "U2" },
			],
			[makeIssue(5), makeIssue(6)],
		);
		const parsed = options([flash, deep], ["queue", "run", "--parallel", "2"]);

		const { output, value } = await capture(async () =>
			runParallelPool(parsed, async () => {
				await new Promise((resolve) => setTimeout(resolve, 10));
				return { ok: true };
			}),
		);

		assert.ok((value.elapsedMs ?? 0) >= 10, "elapsed must cover the lanes' work");
		assert.ok((value.saturatedMs ?? 0) > 0, "both lanes were busy for part of the run");
		assert.match(output, /── 2 batch\(es\) in /u);
		assert.match(output, /\d+% of lanes busy/u);
		assert.match(output, /✓ U1 \[flash\]/u);
		assert.match(output, /✓ U2 \[deep\]/u);
	});

	test("the pool emits a JSON summary object when running, and not on a dry run", async () => {
		stage(
			[
				{ issues: ["5"], name: "U1" },
				{ issues: ["6"], name: "U2" },
			],
			[makeIssue(5), makeIssue(6)],
		);
		const parsed = options([flash, deep], ["queue", "run", "--parallel", "2", "--json"]);

		const { output } = await capture(async () =>
			runParallelPool(parsed, async () => {
				await new Promise((resolve) => setTimeout(resolve, 100));
				return { ok: true };
			}),
		);
		const pool = output
			.split(/\r?\n/u)
			.filter((line) => line.trim().startsWith("{"))
			.map((line) => JSON.parse(line) as Record<string, unknown>)
			.find((object) => object.kind === "pool");

		assert.ok(pool !== undefined, "a real run must emit one pool object");
		assert.deepEqual(pool.batches, ["U1", "U2"]);
		/*
		 * Both lanes are busy for essentially the whole run, so utilization should be near 100%. The
		 * 100 ms stubs make startup/fill jitter (and the full suite's concurrent load) a small share of
		 * the window; the bar stays loose for wall-clock variance rather than pinning a tight threshold
		 * that fails on scheduling jitter instead of a regression.
		 */
		assert.equal(typeof pool.utilization, "number");
		assert.ok(
			(pool.utilization as number) >= 60,
			`expected a mostly saturated pool, got ${String(pool.utilization)}`,
		);
		assert.deepEqual(pool.idleReasons, []);
	});

	test("a freed lane slot is reused rather than numbered as a new lane", async () => {
		/*
		 * Three batches across two lanes: the third must run in a *reused* slot, not in a fictional
		 * "lane 3". Numbering each batch afresh would make a lane a batch counter, and the per-lane
		 * utilization report built on it would describe nothing.
		 */
		stage(
			[
				{ issues: ["5"], name: "U1" },
				{ issues: ["6"], name: "U2" },
				{ issues: ["7"], name: "U3" },
			],
			[makeIssue(5), makeIssue(6), makeIssue(7)],
		);
		const parsed = options([flash, deep], ["queue", "run", "--parallel", "2"]);

		const { output, value } = await capture(async () =>
			runParallelPool(parsed, async ({ batch }) => {
				await new Promise((resolve) => setTimeout(resolve, batch === "U3" ? 40 : 5));
				return { ok: true };
			}),
		);

		const lanes = value.lanes ?? [];
		assert.equal(
			lanes.length,
			2,
			`two slots must be reused, not three lane numbers; output:\n${output}`,
		);
		assert.deepEqual(
			lanes.map((lane) => lane.lane),
			[0, 1],
			"lane indices must be slot numbers",
		);

		const busy = lanes.reduce((sum, lane) => sum + lane.busyMs, 0);
		assert.ok(busy > 0, "busy time must be measured");
		for (const lane of lanes) {
			assert.ok(lane.idleMs >= 0, "idle time can never be negative");
		}

		/* The slot that ran two batches must name both; the long batch's slot names one. */
		const twoBatches = lanes.find((lane) => lane.batches.length === 2);
		assert.ok(
			twoBatches !== undefined,
			`one slot must have run two batches; output:\n${output}`,
		);
		assert.deepEqual(
			twoBatches.batches.map((entry) => entry.batch),
			["U1", "U3"],
		);
		assert.match(output, /lane 0: .*2 batch\(es\): U1, U3/u);
	});

	test("a pool that fires nothing reports the exhaustion reason", async () => {
		stage([{ issues: ["5"], name: "U1" }], [{ ...makeIssue(5), labels: [] }]);
		const parsed = options([flash], ["queue", "run", "--parallel", "2"]);

		const { output, value } = await capture(async () =>
			runParallelPool(parsed, async () => ({ ok: true })),
		);

		assert.deepEqual(value.batches, []);
		assert.match(output, /⏹ Nothing to run: sequence "U1" is GATED/u);
	});
});

/**
 * Cancellation is a process-wide request; `registerTestHooks` clears it around every test, so these
 * cases drive the shared singleton freely.
 */
describe("cancelling a pool", () => {
	test("a cancel before the first batch dispatches nothing and reports a cancellation", async () => {
		stage([{ issues: ["5"], name: "U1" }], [makeIssue(5)]);
		const parsed = options([flash], ["queue", "run", "--parallel", "2"]);
		cancellation.request();

		/*
		 * The schedule stops at the fill loop's cancellation check. Without `cancelled` on the result
		 * the caller would report an exhausted queue (exit 1) instead of a cancellation (exit 130).
		 */
		const { value } = await capture(async () =>
			runParallelPool(parsed, async () => ({ ok: true })),
		);

		assert.deepEqual(value.batches, []);
		assert.equal(value.cancelled, true);
	});

	test("a cancel while a lane is in flight kills it instead of waiting for it", async () => {
		stage([{ issues: ["5"], name: "U1" }], [makeIssue(5)]);
		const parsed = options([flash], ["queue", "run", "--parallel", "1"]);

		/*
		 * The stub stands in for a batch with hours left: without the kill it would never settle, so
		 * the test would hang rather than fail. It settles *when killed*, which is what a lane child
		 * does on `SIGTERM` — the parent must not need the grace window in that case.
		 */
		let killed = 0;
		const { output, value } = await capture(async () =>
			runParallelPool(
				parsed,
				({ registerKill }) =>
					new Promise((resolve) => {
						registerKill?.(() => {
							killed += 1;
							resolve({ error: "cancelled", ok: false });
						});

						setTimeout(() => {
							cancellation.request();
						}, 10);
					}),
			),
		);

		assert.equal(killed, 1, "every running lane must be asked to stop");
		assert.match(output, /⏹ Cancelling 1 running lane\(s\); waiting up to 15s/u);
		assert.equal(value.cancelled, true);
		assert.deepEqual(
			value.completed,
			[],
			"a lane that stopped because the operator cancelled did not finish its batch",
		);
	});

	test("a lane that outlives the grace window is reported and the pool stops waiting", async () => {
		stage([{ issues: ["5"], name: "U1" }], [makeIssue(5)]);
		const parsed = options([flash], ["queue", "run", "--parallel", "1"]);

		/*
		 * The stub ignores the kill, so only the grace window can end the wait. `io.sleep` is stubbed
		 * to expire immediately: the point is that the pool *bounds* the wait, not that it really
		 * spends fifteen seconds on it.
		 */
		const sleeps: Array<number> = [];
		const originalSleep = io.sleep;
		io.sleep = async (ms: number) => {
			sleeps.push(ms);
		};

		try {
			const { output, value } = await capture(async () =>
				runParallelPool(parsed, () => {
					setTimeout(() => {
						cancellation.request();
					}, 10);

					return new Promise(() => undefined);
				}),
			);

			assert.deepEqual(sleeps, [15_000], "the pool must bound how long it waits");
			assert.equal(value.cancelled, true);
			assert.deepEqual(
				value.failures.map((failure) => failure.batch),
				["U1"],
			);
			assert.match(value.failures[0]?.error ?? "", /did not exit within the grace window/u);
			assert.match(output, /"U1" \[flash\]/u);
		} finally {
			io.sleep = originalSleep;
		}
	});

	test("a cancelled pool keeps the lanes that had already finished", async () => {
		stage(
			[
				{ issues: ["5"], name: "U1" },
				{ issues: ["6"], name: "U2" },
			],
			[makeIssue(5), makeIssue(6)],
		);
		const parsed = options([flash, deep], ["queue", "run", "--parallel", "2"]);

		const originalSleep = io.sleep;
		/* U2 never settles, so the grace window is what ends the wait; it need not be real. */
		io.sleep = async () => {};

		try {
			const { value } = await capture(async () =>
				runParallelPool(parsed, ({ batch }) => {
					if (batch === "U1") {
						return Promise.resolve({ ok: true });
					}

					setTimeout(() => {
						cancellation.request();
					}, 5);

					return new Promise(() => undefined);
				}),
			);

			/*
			 * U1 finished before the cancel, so its work is real and the parent may land it. `cancelled`
			 * still stops the caller from landing anything: what the operator stopped was the run, not
			 * one lane's already-completed batch.
			 */
			assert.deepEqual(
				value.completed.map((run) => run.batch),
				["U1"],
			);
			assert.equal(value.cancelled, true);
		} finally {
			io.sleep = originalSleep;
		}
	});

	test("a lane that answers the kill inside the grace window is recorded, not dropped", async () => {
		stage([{ issues: ["5"], name: "U1" }], [makeIssue(5)]);
		const parsed = options([flash], ["queue", "run", "--parallel", "1"]);

		/*
		 * The exact shape a real lane child has: it does not exit the moment it is signalled, it
		 * unwinds — aborts its agent, releases its batch lock — and then reports failure. That report
		 * has to reach the summary, or the pool would claim the batch simply vanished.
		 */
		const { value } = await capture(async () =>
			runParallelPool(parsed, () => {
				const unwound = new Promise<LaneOutcome>((resolve) => {
					setTimeout(() => {
						resolve({ error: "cancelled by the lane's own handler", ok: false });
					}, 20);
				});

				setTimeout(() => {
					cancellation.request();
				}, 5);

				return unwound;
			}),
		);

		assert.equal(value.cancelled, true);
		assert.deepEqual(
			value.failures.map((failure) => failure.batch),
			["U1"],
		);
		assert.match(value.failures[0]?.error ?? "", /cancelled by the lane's own handler/u);
		assert.deepEqual(value.completed, [], "an unwound batch did not finish");
	});
});
