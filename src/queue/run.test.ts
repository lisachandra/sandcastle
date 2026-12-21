import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "vitest";

import { CancelError, cancellation, cancelledExitCode } from "../cancel.js";
import { parseArgs } from "../cli.js";
import { config, io } from "../runtime.js";
import { writeState } from "../state.js";
import { cleanupIssueArtifacts, makeState, registerTestHooks, tmpRoot } from "../test-helpers.js";
import { createQueueContext, type QueueContext } from "./context.js";
import { batchLockName, queueLockPath, runLockName } from "./lock.js";
import {
	emptyQueueManifest,
	type QueueManifest,
	readQueueManifest,
	writeQueueManifest,
} from "./manifest.js";
import { type QueueDispatch, type QueueLand, runQueueBootstrap, runQueueRun } from "./run.js";

registerTestHooks();

const primary = join(tmpRoot, "run-primary");
const relativeManifest = "sandcastle.queue.run.json";
const manifestPath = join(primary, relativeManifest);

/** Thrown by the exit stub so a test can assert the dispatcher's exit code. */
class ExitError extends Error {}

interface GhIssue {
	labels: Array<{ name: string }>;
	number: number;
	state: string;
	title: string;
}

/**
 * Stubs the `gh` surfaces the dispatcher uses: the issue list (drives live state and drift) and the
 * batched GraphQL blocked-by query. Approval is read from recorded phase state, never from
 * comments. Every issue is READY and unblocked unless a test says so.
 */
function stubGh(issues: ReadonlyArray<GhIssue>): void {
	io.execSync = ((command: string) => {
		const text = String(command);
		if (text.startsWith("gh issue list")) {
			return JSON.stringify(issues);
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
					{
						blockedBy: { nodes: [] },
						number: entry.number,
						state: entry.state,
					},
				]),
			);
			return JSON.stringify({ data: { repository: nodes } });
		}

		throw new Error(`unexpected execFileSync: ${command} ${argv.join(" ")}`);
	}) as typeof io.execFileSync;
}

function makeIssue(number: number, extra: Partial<GhIssue> = {}): GhIssue {
	return {
		labels: [{ name: config.labels.readyForAgent }],
		number,
		state: "OPEN",
		title: `feat(queue): issue ${String(number)}`,
		...extra,
	};
}

/**
 * Writes complete phase state for an issue, so it reads as landed to anything keyed on approval.
 *
 * @remarks
 *   Pruning must ignore this and go by the live CLOSED state instead, which is what the tests below
 *   pin down: a regression back to an approval-keyed prune would drop the still-open member.
 */
function approve(issue: string): void {
	writeState(
		makeState(issue, {
			commits: ["abc"],
			design: "done",
			implement: "done",
			review: "done",
			reviewExtra: { verdict: "APPROVED" },
		}),
	);
}

/** Writes a manifest, stubs `gh`, and stubs `io.exit` so the loop's exits are observable. */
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
		throw new ExitError(`exit ${String(code)}`);
	};

	return { codes };
}

interface RunResult {
	calls: Array<{ issues: Array<string>; resume: boolean }>;
	output: string;
}

/**
 * - Runs the dispatcher with a dispatch stub, capturing calls and stdout.
 * - @param argv - CLI arguments, before the injected `--model`.
 * - @param options - `reject: true` swallows the dispatcher's exit; `chain` replaces the chain-drift
 *   walk (the default one consults git, which these stubs do not answer).
 * - @returns The dispatch calls and everything written to stdout.
 *
 * @rejects {Error} When the dispatcher exits and the test asked to observe the exit.
 */
async function run(
	argv: ReadonlyArray<string>,
	options: {
		chain?: (manifest: QueueManifest) => Array<string>;
		dispatch?: QueueDispatch;
		land?: QueueLand;
		reject?: boolean;
	} = {},
): Promise<RunResult> {
	const calls: RunResult["calls"] = [];
	// Records every call; an injected stub runs first so it can mutate the manifest mid-run.
	const dispatch: QueueContext["dispatch"] = async (
		runOptions,
		name,
		issues,
		resume,
		remaining,
	) => {
		const processed = await options.dispatch?.(name, issues, runOptions, resume, remaining);
		calls.push({ issues: [...issues], resume });
		return processed ?? [...issues];
	};

	const lines: Array<string> = [];
	const original = console.log;
	const originalError = console.error;
	console.log = ((...args: Array<unknown>) => {
		lines.push(args.map(String).join(" "));
	}) as typeof console.log;
	console.error = () => undefined;
	try {
		const parsed = parseArgs([...argv, "--model", "test-model"]);
		await runQueueRun(parsed, {
			...createQueueContext(parsed),
			...(options.chain !== undefined ? { chainDrift: options.chain } : {}),
			dispatch,
			...(options.land !== undefined ? { landBatch: options.land } : {}),
		});
	} catch (err) {
		if (options.reject !== true || !(err instanceof ExitError)) {
			throw err;
		}
	} finally {
		console.log = original;
		console.error = originalError;
	}

	return { calls, output: lines.join("\n") };
}

/**
 * - A dispatch stub that appends #7 to U2 the first time it is called.
 * - @returns A dispatch that rewrites the manifest once, then no-ops.
 * - @remarks This is what a review running inside a batch does: it registers a follow-up into the
 *   batch the dispatcher is still working through, so the next iteration sees a member it has not
 *   run yet.
 */
function registeringFollowUp(): QueueDispatch {
	let registered = false;
	return (_name, issues, _runOptions, _resume) => {
		if (!registered) {
			registered = true;
			writeQueueManifest(
				{
					...emptyQueueManifest(),
					sequences: [
						{ issues: ["5", "7"], name: "U2" },
						{ issues: ["6"], name: "U3" },
					],
				},
				manifestPath,
			);
		}

		// The stub processes the fire-time order; the manifest write stands in for the review's edit.
		return Promise.resolve(issues);
	};
}

describe("queue run dispatch", () => {
	test("bootstrap --apply writes a manifest readQueueManifest accepts for a slash-scoped title", () => {
		stage([], [makeIssue(5, { title: "fix(ui/button): square corners" })]);

		const options = parseArgs(["queue", "bootstrap", "--apply", "--model", "test-model"]);
		runQueueBootstrap(options, createQueueContext(options));

		const read = readQueueManifest(manifestPath);
		assert.deepEqual(
			read.sequences.map((sequence) => sequence.name),
			["ui-button-work"],
		);
		assert.deepEqual(read.sequences[0]?.issues, ["5"]);
	});

	test("exits 1 without dispatching when no sequence is ready", async () => {
		const { codes } = stage([], [makeIssue(5)]);

		const result = await run(["queue", "run"], { reject: true });

		assert.deepEqual(codes, [1]);
		assert.deepEqual(result.calls, []);
		assert.match(result.output, /Nothing to run/u);
	});

	test("fires a READY sequence and resumes by default", async () => {
		stage([{ issues: ["5"], name: "U2" }], [makeIssue(5)]);

		const result = await run(["queue", "run"], { reject: true });

		assert.deepEqual(result.calls, [{ issues: ["5"], resume: true }]);
		assert.match(result.output, /Firing sequence "U2"/u);
	});

	test("--no-resume asks for a clean re-run", async () => {
		stage([{ issues: ["5"], name: "U2" }], [makeIssue(5)]);

		const result = await run(["queue", "run", "--no-resume"], { reject: true });

		assert.deepEqual(result.calls, [{ issues: ["5"], resume: false }]);
	});

	test("refuses a batch that would exceed --max-issues instead of splitting it", async () => {
		stage([{ issues: ["5", "6"], name: "U2" }], [makeIssue(5), makeIssue(6)]);

		const result = await run(["queue", "run", "--max-issues", "1"], { reject: true });

		assert.deepEqual(result.calls, []);
		assert.match(result.output, /exceeds the remaining budget \(1\)/u);
	});

	test("fires a batch that fits the budget exactly, then stops", async () => {
		stage([{ issues: ["5", "6"], name: "U2" }], [makeIssue(5), makeIssue(6)]);

		const result = await run(["queue", "run", "--max-issues", "2"], { reject: true });

		assert.deepEqual(result.calls, [{ issues: ["5", "6"], resume: true }]);
		assert.match(result.output, /Reached --max-issues 2/u);
	});

	test("--require-clean refuses to fire while drift exists", async () => {
		const { codes } = stage([{ issues: ["5"], name: "U2" }], [makeIssue(5), makeIssue(9)]);

		const result = await run(["queue", "run", "--require-clean"], { reject: true });

		assert.deepEqual(codes, [1]);
		assert.deepEqual(result.calls, []);
		assert.match(result.output, /#9 is open and ready-for-agent but not placed/u);
	});

	test("drift alone does not stop a run", async () => {
		stage([{ issues: ["5"], name: "U2" }], [makeIssue(5), makeIssue(9)]);

		const result = await run(["queue", "run"], { reject: true });

		assert.deepEqual(result.calls, [{ issues: ["5"], resume: true }]);
		assert.match(result.output, /1 drift item/u);
	});

	test("--dry-run prints the decision and dispatches nothing", async () => {
		stage([{ issues: ["5"], name: "U2" }], [makeIssue(5)]);

		const result = await run(["queue", "run", "--dry-run"], { reject: true });

		assert.deepEqual(result.calls, []);
		assert.match(result.output, /dry run — nothing dispatched/u);
	});

	test("--json keeps stdout machine-readable", async () => {
		stage([{ issues: ["5"], name: "U2" }], [makeIssue(5), makeIssue(9)]);

		const result = await run(["queue", "run", "--json", "--dry-run"], { reject: true });

		for (const line of result.output.split("\n")) {
			assert.doesNotThrow(() => {
				JSON.parse(line) as unknown;
			});
		}
	});

	test("chain drift warns once like any other drift", async () => {
		stage([{ issues: ["5", "6"], name: "U2" }], [makeIssue(5), makeIssue(6)]);

		const result = await run(["queue", "run"], {
			chain: () => ['Chain break in batch "U2": artificial break for the test'],
			reject: true,
		});

		assert.deepEqual(result.calls, [{ issues: ["5", "6"], resume: true }]);
		/*
		 * The members are placed and ready, so GitHub contributes no drift: the one item is the chain
		 * break. The warn path prints the summary only — the individual line is named by queue check,
		 * and the --require-clean test below asserts it is in the drift list.
		 */
		assert.match(result.output, /1 drift item/u);
	});

	test("--require-clean refuses on chain drift", async () => {
		const { codes } = stage([{ issues: ["5", "6"], name: "U2" }], [makeIssue(5), makeIssue(6)]);

		const result = await run(["queue", "run", "--require-clean"], {
			chain: () => ['Chain break in batch "U2": artificial break for the test'],
			reject: true,
		});

		assert.deepEqual(codes, [1]);
		assert.deepEqual(result.calls, []);
		assert.match(result.output, /Chain break in batch "U2"/u);
	});

	test("keeps a batch whose members are approved but still open", async () => {
		stage([{ issues: ["5"], name: "U2" }], [makeIssue(5)]);
		approve("5");

		try {
			await run(["queue", "run"], { reject: true });

			assert.deepEqual(
				readQueueManifest().sequences.map((sequence) => sequence.issues),
				[["5"]],
				"an open member has not landed, so a pull request closed unmerged must leave it recoverable",
			);
		} finally {
			cleanupIssueArtifacts("5");
		}
	});

	test("prunes a member GitHub has closed and drops the emptied batch", async () => {
		stage([{ issues: ["5"], name: "U2" }], [makeIssue(5, { state: "CLOSED" })]);
		approve("5");

		try {
			await run(["queue", "run"], { reject: true });

			assert.deepEqual(readQueueManifest().sequences, [], "a landed batch leaves the queue");
		} finally {
			cleanupIssueArtifacts("5");
		}
	});

	test("releases the run lock", async () => {
		stage([{ issues: ["5"], name: "U2" }], [makeIssue(5)]);

		await run(["queue", "run", "--dry-run"], { reject: true });

		assert.equal(existsSync(queueLockPath(runLockName)), false);
	});

	test("a dry run takes no dispatch lease, so it never touches the remote", async () => {
		stage([{ issues: ["5"], name: "U2" }], [makeIssue(5)]);

		/*
		 * `stage` sets `lease: "off"`, so this flips it back to `auto` — the mode that would take a
		 * lease — and asserts no lease git command is ever issued. The CAS mechanics themselves are
		 * covered in `lease.test.ts`, which owns the fake remote.
		 */
		const config$ = config.queue.lease;
		const gitCalls: Array<string> = [];
		const execFileSync$ = io.execFileSync;
		config.queue.lease = "auto";
		io.execFileSync = ((command: string, args?: string | ReadonlyArray<string>) => {
			const argv = Array.isArray(args) ? args.map(String) : [];
			if (command === "git") {
				gitCalls.push(argv.join(" "));
			}

			return (execFileSync$ as (...callArgs: Array<unknown>) => unknown)(command, args);
		}) as typeof io.execFileSync;

		try {
			await run(["queue", "run", "--dry-run"], { reject: true });
		} finally {
			config.queue.lease = config$;
			io.execFileSync = execFileSync$;
		}

		assert.equal(
			gitCalls.some((call) => call.includes("dispatch-lease")),
			false,
			`a dry run must not touch the lease ref; saw: ${gitCalls.join(" | ")}`,
		);
	});

	test("--once takes no lease: its parent already holds one", async () => {
		stage([{ issues: ["5"], name: "U2" }], [makeIssue(5)]);
		await approve("5");

		const config$ = config.queue.lease;
		const gitCalls: Array<string> = [];
		const execFileSync$ = io.execFileSync;
		config.queue.lease = "auto";
		io.execFileSync = ((command: string, args?: string | ReadonlyArray<string>) => {
			const argv = Array.isArray(args) ? args.map(String) : [];
			if (command === "git") {
				gitCalls.push(argv.join(" "));
			}

			return (execFileSync$ as (...callArgs: Array<unknown>) => unknown)(command, args);
		}) as typeof io.execFileSync;

		try {
			await run(["queue", "run", "--name", "U2", "--once"], { reject: true });
		} finally {
			config.queue.lease = config$;
			io.execFileSync = execFileSync$;
			/*
			 * `approve` writes a real `.sandcastle/state/5.json`, which outlives the file: another
			 * spec reading issue 5's completion — `queue clean` does — would see this test's state
			 * and reach `gh`. Its sibling approval tests clean up the same way.
			 */
			cleanupIssueArtifacts("5");
		}

		assert.equal(
			gitCalls.some((call) => call.includes("dispatch-lease")),
			false,
			`a lane child must not take a second lease; saw: ${gitCalls.join(" | ")}`,
		);
	});

	test("finishes the batch it just ran when a review appended a member mid-run", async () => {
		stage(
			[
				{ issues: ["5"], name: "U2" },
				{ issues: ["6"], name: "U3" },
			],
			[makeIssue(5), makeIssue(6), makeIssue(7)],
		);

		const dispatch = registeringFollowUp();

		const result = await run(["queue", "run"], { dispatch, reject: true });

		assert.deepEqual(
			result.calls.map((call) => call.issues),
			[["5"], ["5", "7"], ["6"]],
			"U2 resumes with #7 instead of falling through to U3",
		);
		assert.match(result.output, /Firing sequence "U2"/u);
	});

	test("stops and names the batch when the grown member cannot run", async () => {
		const { codes } = stage(
			[
				{ issues: ["5"], name: "U2" },
				{ issues: ["6"], name: "U3" },
			],
			[makeIssue(5), makeIssue(6), makeIssue(7, { labels: [] })],
		);

		const dispatch = registeringFollowUp();

		const result = await run(["queue", "run"], { dispatch, reject: true });

		assert.deepEqual(
			result.calls.map((call) => call.issues),
			[["5"]],
			"U3 must not be fired ahead of the unfinished U2",
		);
		assert.match(result.output, /grew #7 mid-run but is GATED/u);
		assert.deepEqual(codes, [], "stopping is not a failure exit");
	});

	test("--land exits 2 when the hand-off failed, even with nothing else left to run", async () => {
		const { codes } = stage([{ issues: ["5"], name: "U2" }], [makeIssue(5)]);

		const result = await run(["queue", "run", "--land"], {
			land: () => Promise.resolve({ error: "integration has no manifest", ok: false }),
			reject: true,
		});

		assert.deepEqual(codes, [2]);
		assert.match(result.output, /1 hand-off failure\(s\): U2/u);
		assert.match(result.output, /U2: integration has no manifest/u);
	});

	test("--land exits 1 when the hand-off completed and nothing else is left to run", async () => {
		const { codes } = stage([{ issues: ["5"], name: "U2" }], [makeIssue(5)]);

		const result = await run(["queue", "run", "--land"], {
			land: () => Promise.resolve({ ok: true }),
			reject: true,
		});

		assert.deepEqual(codes, [1], "an exhausted queue is exit 1, not a hand-off failure");
		assert.doesNotMatch(result.output, /hand-off failure/u);
	});

	test("--json reports the hand-off outcome and the failing exit", async () => {
		const { codes } = stage([{ issues: ["5"], name: "U2" }], [makeIssue(5)]);

		const result = await run(["queue", "run", "--land", "--json"], {
			land: () => Promise.resolve({ error: "blocked", ok: false }),
			reject: true,
		});

		const entries = result.output
			.split("\n")
			.filter((line) => line !== "")
			.map((line) => JSON.parse(line) as Record<string, unknown>);
		const reported = entries
			.map((entry) => entry.handOff)
			.filter(
				(handOff): handOff is { batch: string; ok: boolean } =>
					typeof handOff === "object" && handOff !== null,
			);

		assert.deepEqual(codes, [2]);
		assert.deepEqual(reported, [{ batch: "U2", error: "blocked", ok: false }]);
	});

	test("--once runs its batch and exits 0 rather than reporting an exhausted queue", async () => {
		const { codes } = stage([{ issues: ["5", "6"], name: "U2" }], [makeIssue(5), makeIssue(6)]);

		const result = await run(["queue", "run", "--name", "U2", "--once"], {
			land: () => Promise.resolve({ ok: true }),
			reject: true,
		});

		assert.deepEqual(result.calls, [{ issues: ["5", "6"], resume: true }]);
		assert.deepEqual(
			codes,
			[],
			"a finished lane is success; the serial loop's exit 1 would fail every parallel run",
		);
		assert.doesNotMatch(result.output, /Nothing to run/u);
	});

	test("--once refuses a batch the manifest does not define", async () => {
		stage([], [makeIssue(5)]);

		await assert.rejects(
			run(["queue", "run", "--name", "ghost", "--once"], { reject: true }),
			/--once names batch "ghost"/u,
		);
	});

	test("--parallel reports a failed lane as exit 1 and lands nothing", async () => {
		const { codes } = stage([], []);

		config.queue.parallel = 2;
		config.agents.catalog = [
			{ backend: "zcode", model: "m1", name: "flash" },
			{ backend: "zcode", model: "m2", name: "deep" },
		];
		let landed = 0;
		const parsed = parseArgs(["queue", "run", "--parallel", "2", "--land"]);
		await assert.rejects(
			runQueueRun(parsed, {
				...createQueueContext(parsed),
				landBatch: () => {
					landed += 1;
					return Promise.resolve({ ok: true });
				},
				pool: () =>
					Promise.resolve({
						batches: ["U1"],
						completed: [],
						failures: [
							{ batch: "U1", elapsedMs: 1, error: "boom", lane: 0, profile: "flash" },
						],
						issues: ["5"],
					}),
			}),
			(err: unknown) => err instanceof ExitError,
		);
		config.queue.parallel = 1;
		config.agents.catalog = [];

		assert.deepEqual(codes, [1]);
		assert.equal(landed, 0, "a failed batch must not be landed");
	});

	test("--parallel lands each completed batch, serially, and exits 2 on a hand-off failure", async () => {
		const { codes } = stage([], []);

		config.queue.parallel = 2;
		config.agents.catalog = [{ backend: "zcode", model: "m1", name: "flash" }];
		const landed: Array<string> = [];
		const parsed = parseArgs(["queue", "run", "--parallel", "2", "--land"]);
		await assert.rejects(
			runQueueRun(parsed, {
				...createQueueContext(parsed),
				landBatch: (_options, name) => {
					landed.push(name);
					return Promise.resolve({ error: "no manifest", ok: false });
				},
				pool: () =>
					Promise.resolve({
						batches: ["U1", "U2"],
						completed: [
							{ batch: "U1", elapsedMs: 1, lane: 0, profile: "flash" },
							{ batch: "U2", elapsedMs: 2, lane: 0, profile: "flash" },
						],
						failures: [],
						issues: ["5", "6"],
					}),
			}),
			(err: unknown) => err instanceof ExitError,
		);
		config.queue.parallel = 1;
		config.agents.catalog = [];

		assert.deepEqual(landed, ["U1", "U2"], "landing stays serial, in completion order");
		assert.deepEqual(codes, [2]);
	});

	test("--parallel hands a batch off while the pool is still running", async () => {
		const { codes } = stage([], []);

		config.queue.parallel = 2;
		config.agents.catalog = [{ backend: "zcode", model: "m1", name: "flash" }];
		const landed: Array<string> = [];
		/** Batches already composed while a later lane was still working. */
		const composedEarly: Array<string> = [];
		let poolReturned = false;

		try {
			const parsed = parseArgs(["queue", "run", "--parallel", "2", "--land"]);
			await runQueueRun(parsed, {
				...createQueueContext(parsed),
				landBatch: (_options, name) => {
					landed.push(name);
					if (!poolReturned) {
						composedEarly.push(name);
					}

					return Promise.resolve({ ok: true });
				},
				/*
				 * A pool that finishes U1 long before U2. The hook fires at U1's own boundary, so its
				 * composition must be under way while U2's lane is still running — waiting for the pool
				 * to return is exactly the bug this pins down.
				 */
				pool: async (_options, hooks) => {
					hooks?.onCompleted?.({ batch: "U1", elapsedMs: 1, lane: 0, profile: "flash" });
					/* Let the drain reach `land` before the pool reports itself finished. */
					await Promise.resolve();
					await Promise.resolve();
					poolReturned = true;
					return {
						batches: ["U1", "U2"],
						completed: [
							{ batch: "U1", elapsedMs: 1, lane: 0, profile: "flash" },
							{ batch: "U2", elapsedMs: 2, lane: 1, profile: "flash" },
						],
						failures: [],
						issues: ["5", "6"],
					};
				},
			});
		} finally {
			config.queue.parallel = 1;
			config.agents.catalog = [];
		}

		assert.deepEqual(landed, ["U1", "U2"], "each batch lands exactly once, in order");
		assert.deepEqual(
			composedEarly,
			["U1"],
			"U1 is composed before the pool returns; U2 is queued from the completed list",
		);
		assert.deepEqual(codes, [], "a clean parallel run is success");
	});

	test("a lane child refuses to open a pool of its own", async () => {
		stage([], []);

		config.queue.parallel = 2;
		config.agents.catalog = [{ backend: "zcode", model: "m1", name: "flash" }];
		let pooled = 0;
		process.env.SANDCASTLE_QUEUE_RUN_CHILD = "1";

		try {
			const parsed = parseArgs(["queue", "run", "--parallel", "2"]);
			await assert.rejects(
				runQueueRun(parsed, {
					...createQueueContext(parsed),
					isLaneChild: () => true,
					pool: () => {
						pooled += 1;
						return Promise.resolve({
							batches: [],
							completed: [],
							failures: [],
							issues: [],
						});
					},
				}),
				/lane child and cannot run a pool of its own/u,
			);
		} finally {
			delete process.env.SANDCASTLE_QUEUE_RUN_CHILD;
			config.queue.parallel = 1;
			config.agents.catalog = [];
		}

		assert.equal(pooled, 0, "the pool must never start from inside a lane");
	});
});

/**
 * Cancellation is a process-wide request; `registerTestHooks` clears it around every test, so these
 * cases drive the shared singleton freely.
 */
describe("cancelling a run", () => {
	test("the first signal says how to hard-kill a wedged run", async () => {
		/*
		 * The message is the only place an operator learns the escape hatch exists, and it is printed on
		 * the *first* signal: the second exits immediately, so a hint printed there would race the exit
		 * it describes.
		 *
		 * Fired from inside the dispatch for two reasons: the handler is disposed when the run returns —
		 * that per-invocation lifetime is deliberate — and mid-batch is the one moment an operator can
		 * press it with work in flight. The signal goes through the installed listener rather than
		 * `process.emit`, so the run's own handler receives it and nothing else in the suite does.
		 */
		const { codes } = stage([{ issues: ["5"], name: "U2" }], [makeIssue(5)]);
		let fired = 0;

		/*
		 * `run` captures stdout itself, so the message is asserted from its `output`: stubbing
		 * `console.log` again here would replace that capture rather than add to it.
		 */
		const result = await run(["queue", "run"], {
			dispatch: () => {
				const handler = process.listeners("SIGINT").at(-1);
				if (typeof handler !== "function") {
					throw new Error("a run must install a SIGINT handler");
				}

				handler("SIGINT");
				fired += 1;
				return Promise.resolve(["5"]);
			},
			reject: true,
		});

		assert.equal(fired, 1, "the batch ran with a handler installed for it");
		assert.match(
			result.output,
			/Ctrl\+C again to hard-kill/u,
			`the first signal must name the escape hatch; saw ${JSON.stringify(result.output)}`,
		);
		assert.deepEqual(codes, [cancelledExitCode], "and the run still stops itself");
	});

	test("a cancel before the first batch exits 130 and dispatches nothing", async () => {
		const { codes } = stage([{ issues: ["5"], name: "U2" }], [makeIssue(5)]);
		cancellation.request();

		const result = await run(["queue", "run"], { reject: true });

		assert.deepEqual(result.calls, [], "the operator said stop before any work started");
		assert.deepEqual(codes, [cancelledExitCode]);
		assert.match(result.output, /Cancelled; locks and the dispatch lease were released/u);
	});

	test("a cancelled run still releases the run lock", async () => {
		stage([{ issues: ["5"], name: "U2" }], [makeIssue(5)]);
		cancellation.request();

		await run(["queue", "run"], { reject: true });

		/*
		 * This is the whole point of handling the signal rather than letting Node kill the process:
		 * `queue run`'s `finally` releases the run lock, the batch lock, and the lease. Before this,
		 * `Ctrl+C` skipped all three and the next run waited ten minutes for the lock and thirty for
		 * the lease.
		 */
		assert.equal(
			existsSync(queueLockPath(runLockName)),
			false,
			"a cancelled run must not leave its run lock behind",
		);
	});

	test("a cancel that lands mid-run stops the next batch from firing", async () => {
		stage(
			[
				{ issues: ["5"], name: "U2" },
				{ issues: ["6"], name: "U3" },
			],
			[makeIssue(5), makeIssue(6)],
		);

		/*
		 * The dispatch stands in for an operator cancelling during U2: the first batch starts (its
		 * agents are aborted by the phase pipeline), and the loop must not start U3 afterwards.
		 */
		let dispatched = 0;
		const result = await run(["queue", "run"], {
			dispatch: (_, issues) => {
				dispatched += 1;
				cancellation.request();
				return Promise.resolve([...issues]);
			},
			reject: true,
		});

		assert.equal(dispatched, 1, "only the batch already in flight may run");
		assert.deepEqual(
			result.calls.map((call) => call.issues),
			[["5"]],
		);
	});

	test("--json reports a cancellation as its own kind, not as a failure", async () => {
		const { codes } = stage([{ issues: ["5"], name: "U2" }], [makeIssue(5)]);
		cancellation.request();

		const result = await run(["queue", "run", "--json"], { reject: true });

		const entries = result.output
			.split("\n")
			.filter((line) => line !== "")
			.map((line) => JSON.parse(line) as Record<string, unknown>);

		assert.deepEqual(codes, [cancelledExitCode]);
		assert.ok(
			entries.some((entry) => entry.cancelled === true && entry.kind === "cancel"),
			`no cancellation object in ${result.output}`,
		);
	});

	test("a cancelled lane child exits 130 so its parent does not read the batch as finished", async () => {
		const { codes } = stage([{ issues: ["5"], name: "U2" }], [makeIssue(5)]);

		await run(["queue", "run", "--name", "U2", "--once"], {
			dispatch: (_, issues) => {
				cancellation.request();
				return Promise.resolve([...issues]);
			},
			reject: true,
		});

		/*
		 * A zero exit means "this batch is complete" to the pool, which would then land a batch the
		 * operator cancelled halfway through. 130 is the shell's SIGINT code and unmistakably not zero.
		 */
		assert.deepEqual(codes, [cancelledExitCode]);
	});

	test("--parallel lands nothing after a cancelled pool", async () => {
		const { codes } = stage([], []);

		config.queue.parallel = 2;
		config.agents.catalog = [{ backend: "zcode", model: "m1", name: "flash" }];
		let landed = 0;

		try {
			const parsed = parseArgs(["queue", "run", "--parallel", "2", "--land"]);
			await assert.rejects(
				runQueueRun(parsed, {
					...createQueueContext(parsed),
					landBatch: () => {
						landed += 1;
						return Promise.resolve({ ok: true });
					},
					pool: () =>
						Promise.resolve({
							batches: ["U1"],
							cancelled: true,
							completed: [{ batch: "U1", elapsedMs: 1, lane: 0, profile: "flash" }],
							failures: [],
							issues: ["5"],
						}),
				}),
				(err: unknown) => err instanceof ExitError,
			);
		} finally {
			config.queue.parallel = 1;
			config.agents.catalog = [];
		}

		assert.equal(landed, 0, "a cancelled run must not push branches or open pull requests");
		assert.deepEqual(codes, [cancelledExitCode]);
	});

	test("a cancelled dispatch exits 130, not 1 through the generic failure path", async () => {
		/*
		 * The production dispatch is `runSequentialIssues`, and a member cancelled mid-run throws
		 * `CancelError` out of it. Letting that reach the caller as an ordinary error exited 1 through
		 * `main`'s catch, which a script reads as "the queue failed" — the one thing a cancellation is
		 * not. The run must report the cancelled summary, so the exit code says "an operator stopped
		 * this", and no land may happen after it.
		 */
		const { codes } = stage([{ issues: ["5"], name: "U2" }], [makeIssue(5)]);
		let landed = 0;

		await run(["queue", "run", "--land"], {
			dispatch: () => {
				cancellation.request();
				return Promise.reject(new CancelError());
			},
			land: () => {
				landed += 1;
				return Promise.resolve({ ok: true });
			},
			reject: true,
		});

		assert.deepEqual(codes, [cancelledExitCode]);
		assert.equal(landed, 0, "a cancelled run lands nothing");
	});

	test("a failed dispatch still rejects, so the exit stays 1 rather than 130", async () => {
		/*
		 * The counter-case that keeps the one above honest: an ordinary failure must not be read as a
		 * cancellation, or a broken member would look like an operator's choice and stop the queue
		 * silently. It also proves the run lock came back — throwing rather than `io.exit` is what lets
		 * the `finally` release it.
		 */
		const { codes } = stage([{ issues: ["5"], name: "U2" }], [makeIssue(5)]);
		const failure = new Error("Sequential workflow failed: #5 (failed)");

		await assert.rejects(
			run(["queue", "run"], { dispatch: () => Promise.reject(failure), reject: false }),
			/Sequential workflow failed/u,
		);

		assert.deepEqual(codes, [], "the failure is the caller's to report, not this loop's exit");
		assert.equal(existsSync(queueLockPath(runLockName)), false);
	});

	test("a cancel that lands under --once still releases the batch lock", async () => {
		/*
		 * The batch lock is per-invocation and belongs to the `--once` path, so it is the one held while
		 * a cancelled dispatch unwinds. A `process.exit` in the cancel path would skip this `finally`,
		 * which is how a lock outlived its run for fourteen hours.
		 */
		const { codes } = stage([{ issues: ["5"], name: "U2" }], [makeIssue(5)]);

		await run(["queue", "run", "--name", "U2", "--once"], {
			dispatch: () => {
				cancellation.request();
				return Promise.reject(new CancelError());
			},
			reject: true,
		});

		assert.deepEqual(codes, [cancelledExitCode]);
		assert.equal(existsSync(queueLockPath(runLockName)), false);
		assert.equal(existsSync(queueLockPath(batchLockName("U2"))), false);
	});
});
