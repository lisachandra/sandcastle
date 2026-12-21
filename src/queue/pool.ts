/*
 * Parallel batch dispatch: `queue run --parallel <n>`.
 *
 * Members inside a batch are strictly serial — each member's branch is the next member's base — so
 * parallelism exists only *between* batches. That is already safe by construction: every batch
 * branches from the base ref, `after` gates encode the real dependencies, and an `R<n>` rule is the
 * repository's own statement that two issues must never be in flight together.
 *
 * Each lane runs its batch in a child `sandcastle queue run --name <batch> --once` process. A child
 * rather than a promise because dispatch is fatal on failure (`sequential.ts` exits the process when a
 * member fails or blocks) and because the phase pipeline owns stdout: in one process, one blocked
 * batch would take its siblings down and every log would interleave into an unreadable stream.
 *
 * The parent keeps three things the child cannot: the run lock, the schedule, and the hand-off.
 * Landing stays serial in the parent so two compositions never race on an integration manifest, and an
 * over-budget batch is refused before it starts because a batch is atomic. The parent learns a batch
 * finished through {@link PoolHooks.onCompleted}, so a hand-off starts as soon as that batch settles
 * instead of waiting for the whole pool to drain.
 */

import type { CliOptions } from "../cli.js";
import type { AgentProfile } from "../config.js";
import { loadQueueState, type QueueContext } from "./context.js";
import type { LaneOutcome, LaneSpawnParams } from "./lane.js";
import { profileByName } from "./profile.js";
import { selectNextBatch } from "./schedule.js";

/** How long a cancelled pool waits for its lanes to exit before it stops waiting. */
const laneKillGraceMs = 15_000;

/** One batch's run in a lane. */
export interface LaneRun {
	/** The batch this lane fired. */
	batch: string;
	/** Wall-clock milliseconds the child was alive. */
	elapsedMs: number;
	/** Human-readable failure, absent when the child exited zero. */
	error?: string;
	/** Lane index, i.e. the slot this batch took. */
	lane: number;
	/** Catalog profile the lane ran. */
	profile: string;
}

/**
 * One lane's own account of its work, for the completion summary.
 *
 * A batch's elapsed time says how long a unit of work took; a lane's says whether a _slot_ was
 * worth having. Since a lane runs several batches over a pool, the interesting number is the sum of
 * its batches against the pool's duration — the gap is the time that slot sat empty.
 */
export interface LaneSummary {
	/** Batches this lane ran, in fire order, with the profile each used. */
	batches: Array<{ batch: string; elapsedMs: number; profile: string }>;
	/** Milliseconds this lane spent running batches. */
	busyMs: number;
	/** Milliseconds this lane was idle: the pool's duration minus its busy time. */
	idleMs: number;
	/** Lane index, i.e. the slot. */
	lane: number;
}

/** Everything the pool reports back to `runQueueRun`. */
export interface PoolResult {
	/** Batches fired, in fire order. */
	batches: Array<string>;
	/**
	 * Whether an operator cancelled the pool.
	 *
	 * The lanes it killed are reported as failures with a cancellation reason, but the caller must
	 * not treat them as batch failures: nothing went wrong, and no landing may happen.
	 */
	cancelled?: boolean;
	/** Batches that completed successfully, in completion order. */
	completed: Array<LaneRun>;
	/**
	 * Wall-clock milliseconds from the first spawn to the last completion, or 0 when nothing fired.
	 * A dry run reports 0: it measures work, and a prediction is not work.
	 */
	elapsedMs?: number;
	/** Lanes that failed, in completion order. */
	failures: Array<LaneRun>;
	/**
	 * Distinct reasons a free lane could not be filled, in first-seen order.
	 *
	 * Empty means the pool stayed full until it ran out of work. A non-empty list with a short
	 * `elapsedMs` is the signature of a pool that was never really parallel.
	 */
	idleReasons?: Array<string>;
	/** Issues committed to a lane, for the caller's budget and `seen` set. */
	issues: Array<string>;
	/** Per-slot account of what each lane ran and how much of the pool it was busy for. */
	lanes?: Array<LaneSummary>;
	/**
	 * Milliseconds during which every lane was busy.
	 *
	 * Sampled at each completion, not measured per slot, so it is the pool's own view of its
	 * occupancy rather than an exact integral. Good enough to tell a well-fed pool from a starved
	 * one.
	 */
	saturatedMs?: number;
}

/**
 * Everything a lane needs to run one batch is declared in `lane.ts`; the pool receives it via
 * context.
 */
export type { LaneOutcome, LaneSpawnParams } from "./lane.js";

/** Starts one lane; production spawns a child process, tests inject a stub through the context. */
export type SpawnLane = (params: LaneSpawnParams) => Promise<LaneOutcome>;

/**
 * What the pool tells its caller while it is still running.
 *
 * A batch's hand-off is the parent's job (a lane child must never compose its own integration), and
 * it must not wait for the rest of the pool: a pool that refills lanes until the queue is exhausted
 * can run for many more hours after the first batch finishes. `onCompleted` is called once per
 * batch that finished cleanly, in completion order, at the moment its lane frees up — so the caller
 * can compose it while the remaining lanes keep working.
 */
export interface PoolHooks {
	/**
	 * Called for every batch whose lane exited zero, in completion order.
	 *
	 * Synchronous on purpose: the pool calls it from its own event loop, so a callback that awaited
	 * a composition would idle the lane slot it is reacting to. The caller enqueues the hand-off
	 * and returns.
	 */
	onCompleted?: (run: LaneRun) => void;
}

/** One in-flight lane. */
interface RunningLane {
	batch: string;
	/** Stops the lane's child, when the starter supplied a way to. */
	kill?: () => void;
	lane: number;
	profile: AgentProfile;
	settled: Promise<LaneRun>;
	/** When the child was spawned, so a killed lane reports its own duration. */
	startedAt: number;
}

/**
 * - Waits for the first lane to settle, or for an operator to cancel, whichever comes first.
 * - @param running - Lanes currently in flight.
 * - @returns The lane that settled, or `"cancelled"` when the signal fired first.
 * - @remarks Without this the pool waits for a whole batch before it notices a cancellation, because
 *   the request would otherwise only be seen at the next fill. A batch can run for hours, so that
 *   would make the first `Ctrl+C` look ignored — and in `--parallel` each lane is a separate
 *   process that nothing else in this one is going to stop.
 */
async function nextEvent(
	running: Iterable<RunningLane>,
	context: QueueContext,
): Promise<LaneRun | "cancelled"> {
	if (context.cancelled()) {
		return "cancelled";
	}

	const lanes = Promise.race([...running].map((lane) => lane.settled));
	let unsubscribe = (): void => undefined;
	const cancelled = new Promise<"cancelled">((resolve) => {
		unsubscribe = context.onCancel(() => {
			resolve("cancelled");
		});
	});

	try {
		return await Promise.race([lanes, cancelled]);
	} finally {
		/* One listener per wait, removed on every path: a pool waits once per lane completion. */
		unsubscribe();
	}
}

/**
 * - Files lanes that settled during the cancel grace window under the right outcome.
 * - @param settled - `Promise.allSettled` results for the lanes that were running.
 * - @param completed - Lanes that finished their batch, appended to.
 * - @param failures - Lanes that did not, appended to.
 * - @remarks A lane that answered the cancel by unwinding reports failure, so it belongs in
 *   `failures`; a lane that finished its batch before the kill landed did real work and belongs in
 *   `completed`. A rejection is impossible here — `settled` is created from `lane.settled`, which
 *   never rejects — so those are skipped rather than invented as failures.
 */
function recordSettled(
	settled: ReadonlyArray<PromiseSettledResult<LaneRun>>,
	completed: Array<LaneRun>,
	failures: Array<LaneRun>,
): void {
	for (const outcome of settled) {
		if (outcome.status !== "fulfilled") {
			continue;
		}

		if (outcome.value.error === undefined) {
			completed.push(outcome.value);
		} else {
			failures.push(outcome.value);
		}
	}
}

/**
 * - Runs ready batches, up to `parallel` at a time, each in its own child process.
 * - @param options - Parsed CLI options; `--parallel`, `--name`, and `--max-issues` are read here.
 * - @param context - The injected state, profiles, lanes, cancellation, output, and sleep
 *   collaborators.
 * - @param hooks - Completion callbacks; `onCompleted` fires per finished batch, before the slot is
 *   refilled, without holding the fill loop up.
 * - @param leaseLost - Whether the cross-machine lease was lost; checked at each batch boundary.
 * - @returns Every batch fired, every issue committed, and every failure.
 * - @remarks Greedy fill in manifest order: whenever a lane frees up, the next READY batch that no
 *   rule excludes starts. There is no lookahead, so a long batch can idle a lane that a shorter
 *   later batch would have filled — that is the cost of a schedule a human can still read off the
 *   manifest.
 */
export async function runParallelPool(
	options: CliOptions,
	context: QueueContext,
	hooks: PoolHooks = {},
	leaseLost: () => boolean = () => false,
): Promise<PoolResult> {
	const parallel = context.parallelLimit(options);
	const pinned = profileByName(context.profiles(), options.queueProfile);
	/** Issues committed to a lane: the reservation set the scheduler reads as "in flight". */
	const reserved = new Set<string>();
	const batches: Array<string> = [];
	const failures: Array<LaneRun> = [];
	const completed: Array<LaneRun> = [];
	const running = new Map<number, RunningLane>();
	const maxIssues = options.maxIssues ?? Number.POSITIVE_INFINITY;
	/** Reasons a free lane had nowhere to put its next batch; deduplicated, first-seen order. */
	const idleReasons: Array<string> = [];
	const noteIdle = (reason: string): void => {
		if (!idleReasons.includes(reason)) {
			idleReasons.push(reason);
		}
	};

	/** Lanes ever used, so a dry run's lane numbers still count up. */
	let nextLane = 0;
	/** Slots currently free; a freed slot is reused before a new one is numbered. */
	const freeSlots: Array<number> = [];

	/**
	 * - Reserves a lane slot for a batch.
	 * - @returns The slot index, reusing the lowest freed one.
	 * - @remarks A lane is a dispatch _slot_, not an identity: with `--parallel 2` the third batch
	 *   must run in slot 0 or 1, not in a "slot 3". Numbering every batch afresh would make the
	 *   lane a batch counter, and a per-lane busy/idle report built on it would describe nothing —
	 *   which is why #62's utilization summary needs real slots underneath it.
	 */
	const takeSlot = (): number => {
		const reused = freeSlots.shift();
		if (reused !== undefined) {
			return reused;
		}

		const fresh = nextLane;
		nextLane += 1;
		return fresh;
	};

	let stopped = false;
	/** Whether an operator cancelled the pool; reported to the caller so it lands nothing. */
	let cancelled = false;
	/** Whether the running lanes have already been signalled, so the kill is sent once per pool. */
	let killed = false;
	let startedAt: number | undefined;
	let saturatedMs = 0;
	/** When the current full-occupancy stretch began, if one is in progress. */
	let fullSince: number | undefined;

	const start = (batch: string, lane: number, issues: ReadonlyArray<string>): void => {
		const profile = pinned ?? context.profileForLane(lane);
		if (profile === undefined) {
			throw new Error(
				"queue run --parallel needs agents.catalog in sandcastle.config.ts: each lane draws one model + harness profile from it.",
			);
		}

		for (const issue of issues) {
			reserved.add(issue);
		}

		batches.push(batch);
		/*
		 * Registered before the spawn returns, so a cancellation that arrives while this lane is
		 * still starting can already reach it.
		 */
		let kill: undefined | (() => void);
		const params: LaneSpawnParams = {
			batch,
			logPath: context.laneLogPath(batch, profile.name),
			options,
			profile,
			registerKill: (stop) => {
				kill = stop;
			},
		};

		const startedAtLane = Date.now();
		startedAt ??= startedAtLane;
		context.output.line(`\n▶ Lane ${String(lane + 1)}: "${batch}" [${profile.name}]`);
		context.output.line(`  log: ${params.logPath}`);
		if (options.jsonOut === true) {
			context.output.json({
				batch,
				issues: [...issues],
				kind: "lane",
				lane: lane + 1,
				profile: profile.name,
			});
		}

		const settled = context.spawnLane(params).then(
			(outcome): LaneRun => ({
				batch,
				elapsedMs: Date.now() - startedAtLane,
				lane,
				profile: profile.name,
				...(outcome.error === undefined ? {} : { error: outcome.error }),
			}),
		);
		running.set(lane, { batch, kill, lane, profile, settled, startedAt: startedAtLane });

		/* The pool became full as a result of this start: open a new saturated stretch. */
		if (running.size >= parallel) {
			fullSince = Date.now();
		}
	};

	/** Accumulates the full-occupancy stretch that ends now, if one was in progress. */
	const closeFullStretch = (): void => {
		if (fullSince === undefined) {
			return;
		}

		saturatedMs += Date.now() - fullSince;
		fullSince = undefined;
	};

	for (;;) {
		/*
		 * A member's review committing to the manifest, and a lane finishing, both change what is
		 * runnable, so the view is rebuilt before every fill.
		 */
		while (!stopped && running.size < parallel) {
			/*
			 * Cancellation stops the *schedule* here; the lanes already running are killed by the wait
			 * below, so a request does not have to wait for a multi-hour batch to finish before it
			 * does anything. It is recorded here as well as in the wait, because a cancel that arrives
			 * with no lane running must still be reported as a cancellation (exit 130), not as an
			 * exhausted queue (exit 1).
			 */
			if (context.cancelled()) {
				cancelled = true;
				stopped = true;
				break;
			}

			/*
			 * Checked here rather than mid-phase: a lane that already started is allowed to finish, so
			 * losing the lease stops the *schedule* without corrupting work in flight.
			 */
			if (leaseLost()) {
				context.output.line(
					"  ⏹ Another checkout took the dispatch lease; not starting further batches.",
				);
				stopped = true;
				break;
			}

			const { manifest, view } = loadQueueState(context);

			const decision = selectNextBatch({
				batch: options.integrationName,
				/*
				 * Every batch a lane is running right now. A batch that grew a member mid-run still has
				 * unseen issues, so `reserved` alone would let a second lane re-fire it against the same
				 * worktrees — the duplicate that raced markers and pushes on matchmaking-session-work.
				 */
				inFlight: new Set([...running.values()].map((lane) => lane.batch)),
				manifest,
				seen: reserved,
				view,
			});
			if (decision.kind === "done") {
				/*
				 * A free lane with nothing to put in it is the one thing a parallel run must explain:
				 * otherwise "two lanes, four hours" looks the same whether the queue was starved or
				 * the work was never there. `saturated` says the remaining batches are already in
				 * flight, which is not a problem to report.
				 */
				if (running.size > 0 && running.size < parallel && decision.saturated !== true) {
					const idle = parallel - running.size;
					context.output.line(`  ⏸ ${String(idle)} lane(s) idle: ${decision.reason}`);
					noteIdle(decision.reason);
				}

				/* Nothing fired at all: report the exhaustion exactly as the serial loop does. */
				if (batches.length === 0) {
					reportExhausted(options, decision.reason, context);
				}

				break;
			}

			/*
			 * A batch is atomic: trimming it to fit would break the chain each member's branch forms,
			 * so an over-budget batch stops the pool exactly as it stops the serial loop.
			 */
			if (reserved.size + decision.issues.length > maxIssues) {
				context.output.line(
					`  ⏹ --max-issues ${String(maxIssues)}: sequence "${decision.name}" (${String(decision.issues.length)} issue(s)) exceeds the remaining budget (${String(maxIssues - reserved.size)}); stopping.`,
				);
				stopped = true;
				break;
			}

			if (options.dryRun === true) {
				const preview = pinned ?? context.profileForLane(nextLane);
				const members = decision.issues.map((issue) => `#${issue}`).join(" → ");
				context.output.line(
					`  (dry run) lane ${String(nextLane + 1)} would fire "${decision.name}" [${preview?.name ?? "?"}]: ${members}`,
				);

				/*
				 * The decision a dry run predicts is still a decision: `--json` promises one object per
				 * lane, and a consumer that has to scrape stderr to learn the plan would be reading
				 * human text. `dryRun` marks it as a prediction of the same shape a real lane emits.
				 */
				if (options.jsonOut === true) {
					context.output.json({
						batch: decision.name,
						dryRun: true,
						issues: decision.issues,
						kind: "lane",
						lane: nextLane + 1,
						profile: preview?.name,
					});
				}

				for (const issue of decision.issues) {
					reserved.add(issue);
				}

				batches.push(decision.name);
				nextLane += 1;
				continue;
			}

			start(decision.name, takeSlot(), decision.issues);
		}

		/* Nothing in flight: the invocation is over. */
		if (running.size === 0) {
			break;
		}

		/*
		 * Wait for whichever comes first: a lane finishing, or an operator cancelling. Racing the signal
		 * is what makes the first `Ctrl+C` act on a lane that has hours left — checking cancellation only
		 * between fills would wait for a whole batch first.
		 */
		const first = await nextEvent(running.values(), context);
		if (first === "cancelled") {
			cancelled = true;
			if (!killed) {
				killed = true;
				/*
				 * Each child is asked to cancel gracefully — its own handlers abort the agent tree and
				 * release the batch lock — and the pool waits only a bounded time for them: a lane that
				 * ignores the signal must not keep the operator's terminal hostage.
				 */
				context.output.line(
					`  ⏹ Cancelling ${String(running.size)} running lane(s); waiting up to ${String(laneKillGraceMs / 1000)}s.`,
				);
				for (const lane of running.values()) {
					lane.kill?.();
				}
			}

			/*
			 * Wait for whatever the lanes do within the grace window, then stop waiting. A lane that
			 * answered the signal is recorded for what it actually did: one that finished its batch
			 * before the kill landed is a completed batch, and dropping it would under-report work
			 * that really happened. Only a lane still running at the deadline is a cancellation
			 * failure.
			 */
			const settledRuns = await Promise.race([
				Promise.allSettled([...running.values()].map((lane) => lane.settled)),
				context.sleep(laneKillGraceMs).then(() => undefined),
			]);
			if (settledRuns === undefined) {
				/* Still alive after the grace window: report them and stop waiting. */
				for (const lane of running.values()) {
					failures.push({
						batch: lane.batch,
						elapsedMs: Date.now() - lane.startedAt,
						error: "cancelled by operator; the lane did not exit within the grace window",
						lane: lane.lane,
						profile: lane.profile.name,
					});
				}
			} else {
				recordSettled(settledRuns, completed, failures);
			}

			running.clear();
			closeFullStretch();
			continue;
		}

		/*
		 * A lane settled. Which one it was decides only what is reported here — the fill above re-reads
		 * the manifest, so a sibling's follow-up or a gate promotion is honored before the freed slot is
		 * handed out.
		 */
		const finished = first;
		running.delete(finished.lane);
		freeSlots.push(finished.lane);
		freeSlots.sort((left, right) => left - right);
		closeFullStretch();

		if (finished.error === undefined) {
			completed.push(finished);
			context.output.line(
				`  ✓ "${finished.batch}" [${finished.profile}] finished in ${formatElapsed(finished.elapsedMs)}.`,
			);
			/*
			 * Announced here, at the batch's own boundary, rather than by the caller once this function
			 * returns: the fill above refills the freed slot, so the pool can keep running for hours
			 * after its first batch is done. The callback is synchronous by contract — the caller owns
			 * the hand-off's queue — so this loop never waits on a composition.
			 */
			hooks.onCompleted?.(finished);
		} else {
			/*
			 * Keep going: a blocked or failed batch is one lane's problem, and the queue's rule is that
			 * one stuck batch must not strand unrelated work. The failure is reported and counted.
			 */
			failures.push(finished);
			context.output.line(
				`  ✗ "${finished.batch}" [${finished.profile}] failed after ${formatElapsed(finished.elapsedMs)}.`,
			);
			if (options.jsonOut === true) {
				context.output.json({
					batch: finished.batch,
					error: finished.error,
					kind: "dispatch",
				});
			} else {
				context.output.line(indent(finished.error ?? ""));
			}
		}
	}

	closeFullStretch();
	const elapsedMs = startedAt === undefined ? 0 : Date.now() - startedAt;
	const lanes = summarizeLanes([...completed, ...failures], elapsedMs);

	/* A dry run has no work to summarize: it predicted, it did not run. */
	if (batches.length > 0 && options.dryRun !== true) {
		reportPool(options, context, {
			batches,
			completed,
			elapsedMs,
			failures,
			idleReasons,
			issues: [],
			lanes,
			saturatedMs,
		});
	}

	return {
		batches,
		...(cancelled ? { cancelled } : {}),
		completed,
		elapsedMs,
		failures,
		idleReasons,
		issues: [...reserved],
		lanes,
		saturatedMs,
	};
}

/** Reports "nothing could fire" in the same shape the serial loop uses. */
function reportExhausted(options: CliOptions, reason: string, context: QueueContext): void {
	if (options.jsonOut === true) {
		context.output.json({ decision: "done", reason });
		return;
	}

	context.output.line(`  ⏹ Nothing to run: ${reason}`);
}

/**
 * - Groups finished lanes into one summary per slot.
 * - @param runs - Every lane that finished, successful or not.
 * - @param elapsedMs - The pool's own duration, which is what a lane's idle time is measured against.
 * - @returns One entry per lane index, ordered by lane.
 * - @remarks Per batch and per lane answer different questions. A batch's duration says how long the
 *   work took; a lane's says whether the slot earned its place. A pool can read as 100% busy and
 *   still have one slot that ran a single long batch while another ran six short ones — that is the
 *   shape issue #62 asks about.
 */
function summarizeLanes(runs: ReadonlyArray<LaneRun>, elapsedMs: number): Array<LaneSummary> {
	const byLane = new Map<number, LaneSummary>();

	for (const run of runs) {
		const entry = byLane.get(run.lane) ?? { batches: [], busyMs: 0, idleMs: 0, lane: run.lane };
		entry.batches.push({ batch: run.batch, elapsedMs: run.elapsedMs, profile: run.profile });
		entry.busyMs += run.elapsedMs;
		byLane.set(run.lane, entry);
	}

	for (const entry of byLane.values()) {
		entry.idleMs = Math.max(0, elapsedMs - entry.busyMs);
	}

	return [...byLane.values()].sort((left, right) => left.lane - right.lane);
}

/** Emits the pool's own summary: what ran, how long, and how much of it was actually parallel. */
function reportPool(options: CliOptions, context: QueueContext, pool: PoolResult): void {
	const ran = pool.batches.length;
	const elapsedMs = pool.elapsedMs ?? 0;
	const saturatedMs = pool.saturatedMs ?? 0;
	const idleReasons = pool.idleReasons ?? [];
	const lanes = pool.lanes ?? [];
	const utilization =
		elapsedMs === 0 ? 0 : Math.min(100, Math.round((saturatedMs / elapsedMs) * 100));

	if (options.jsonOut === true) {
		context.output.json({
			batches: pool.batches,
			elapsedMs,
			failures: pool.failures.map((failure) => failure.batch),
			idleReasons,
			kind: "pool",
			lanes,
			saturatedMs,
			utilization,
		});
		return;
	}

	context.output.line(
		`\n  ── ${String(ran)} batch(es) in ${formatElapsed(elapsedMs)} · ${String(utilization)}% of lanes busy ──`,
	);
	for (const run of [...pool.completed, ...pool.failures].sort((a, b) => a.lane - b.lane)) {
		const mark = run.error === undefined ? "✓" : "✗";
		const suffix = run.error === undefined ? "" : " — failed";
		context.output.line(
			`    ${mark} ${run.batch} [${run.profile}] ${formatElapsed(run.elapsedMs)}${suffix}`,
		);
	}

	/*
	 * Only worth a line when the lanes actually differ: one batch per lane is the list above again,
	 * and a single-lane pool has nothing to compare against.
	 */
	const spread = lanes.length > 1 && lanes.some((lane) => lane.batches.length > 1);
	if (spread) {
		for (const lane of lanes) {
			const names = lane.batches.map((batch) => batch.batch).join(", ");
			context.output.line(
				`    lane ${String(lane.lane)}: ${formatElapsed(lane.busyMs)} busy · ${formatElapsed(lane.idleMs)} idle · ${String(lane.batches.length)} batch(es): ${names}`,
			);
		}
	}

	if (idleReasons.length > 0) {
		context.output.line(
			`    ⏸ ${formatElapsed(elapsedMs - saturatedMs)} with a lane free: ${idleReasons.join(" · ")}`,
		);
	}
}

/** Human duration, e.g. `2h14m` or `47s`. */
function formatElapsed(ms: number): string {
	const totalSeconds = Math.round(ms / 1000);
	const hours = Math.floor(totalSeconds / 3600);
	const minutes = Math.floor((totalSeconds % 3600) / 60);
	const seconds = totalSeconds % 60;
	if (hours > 0) {
		return `${String(hours)}h${String(minutes).padStart(2, "0")}m`;
	}

	if (minutes > 0) {
		return `${String(minutes)}m${String(seconds).padStart(2, "0")}s`;
	}

	return `${String(seconds)}s`;
}

function indent(text: string): string {
	return text
		.split(/\r?\n/u)
		.map((line) => `    ${line}`)
		.join("\n");
}
