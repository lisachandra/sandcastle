/*
 * Queue dispatch: `sandcastle queue run` and `queue bootstrap`.
 *
 * `run` fires the first READY sequence, then re-reads the manifest and re-fetches live GitHub state
 * before picking the next one — that re-read is what lets a review's follow-ups, gate promotions, or
 * newly-filed issues change what runs next inside the same command. Gates are never fired; a
 * serialization rule (`R<n>`) that an already-dispatched issue participates in blocks a sequence.
 *
 * The invocation holds `runLockName` for its whole lifetime. That is what makes the in-memory `seen`
 * set a *complete* view of what this checkout has in flight: two dispatchers cannot overlap, so a
 * numbered rule cannot be broken by a second `queue run` starting halfway through the first.
 * Mutations deliberately ignore that lock, so a review running inside a batch can still register the
 * follow-ups it files.
 *
 * Dispatch resumes by default. A sequence that grew a new tail member re-fires the whole batch, and
 * `sequential.ts` skips the members that already completed with an APPROVED review while chaining
 * their branch as the next base — dropping landed members here instead would break that chaining.
 * `--no-resume` forces a clean re-run of every member.
 */

import { QueueView, runChild, viewer } from "./viewer.js";
import { cancelledExitCode } from "../cancel.js";
import type { CliOptions } from "../cli.js";
import { applyBootstrap, proposeBootstrap } from "./bootstrap.js";
import { createQueueContext, loadQueueState, type QueueContext } from "./context.js";
import type { LiveQueueState } from "./live.js";
import { batchLockName, runLockName } from "./lock.js";
import type { QueueManifest } from "./manifest.js";
import { clearAfterReferences, deleteSequence, removeIssue } from "./mutations.js";
import type { PoolHooks, PoolResult } from "./pool.js";
import { pendingMembers, selectNextBatch, sequenceTail } from "./schedule.js";

/**
 * Dispatch seam: production runs the sequential workflow, tests inject a stub.
 *
 * @param name - The batch being fired, so the live dispatch can re-read its member order.
 * @param issues - The fire-time member order.
 * @param remaining - Members still allowed under `--max-issues` after prior batches.
 * @returns Every member actually processed — dispatched or reuse-skipped, including members the
 *   batch grew mid-run — so the caller's `seen` set and budget stay truthful.
 */
export type QueueDispatch = (
	name: string,
	issues: Array<string>,
	options: CliOptions,
	resume: boolean,
	remaining?: number,
) => Promise<ReadonlyArray<string>>;

/**
 * Lane-pool seam: production runs one child per batch, tests inject the outcome.
 *
 * The hooks are passed in so a stub can announce completions the way the real pool does; a stub
 * that ignores them simply reports its `completed` list, which the caller still hand-offs after the
 * pool returns.
 */
export type QueuePool = (options: CliOptions, hooks?: PoolHooks) => Promise<PoolResult>;

/** Chain-drift seam: production walks member branches with git ancestry, tests inject lines. */
export type QueueChain = (manifest: QueueManifest) => Array<string>;

/** Proposes — or with `--apply` writes — queue placements for the open ready backlog. */
export function runQueueBootstrap(options: CliOptions, context: QueueContext): void {
	const { live, manifest } = loadQueueState(context);
	const proposal = proposeBootstrap({ live, manifest });
	if (options.jsonOut) {
		context.output.json(proposal);
	}

	context.output.line(
		`  Proposal: ${proposal.sequences.length} sequence(s), ${proposal.placements.length} blocked issue(s) placed, ${proposal.deferrals.length} deferred`,
	);
	for (const sequence of proposal.sequences) {
		context.output.line(`    ${sequence.name}: ${sequence.issues.join(", ")}`);
	}

	for (const placement of proposal.placements) {
		const blockers = placement.blockers.map((blocker) => `#${blocker}`).join(", ");
		context.output.line(`    #${placement.issue} → ${placement.sequence} (after ${blockers})`);
	}

	for (const deferral of proposal.deferrals) {
		context.output.line(`    #${deferral.issue} left unplaced: ${deferral.reason}`);
	}

	if (options.queueApply !== true) {
		context.output.line("  (proposal only — pass --apply to write it)");
		return;
	}

	context.transact(options, (current) => {
		// Proposed again inside the lock so a concurrent write cannot be applied against stale state.
		const applied = proposeBootstrap({ live, manifest: current });
		return {
			message: `  ✓ Applied bootstrap: ${applied.sequences.length} sequence(s), ${applied.placements.length} blocked issue(s) placed`,
			next: applyBootstrap(current, applied),
			summary: "bootstrap the queue",
		};
	});
}

/** Whether an issue landed: every phase complete and the review approved. */
function isLanded(issue: string, context: QueueContext): boolean {
	return context.isIssueComplete(issue) && context.isIssueApproved(issue);
}

/** What one batch's hand-off attempt produced. */
export interface LandOutcome {
	/** Failure text, present only when the hand-off failed. */
	error?: string;
	ok: boolean;
}

/** Hand-off seam: production composes and hands the batch over, tests inject the outcome. */
export type QueueLand = (options: CliOptions, name: string) => Promise<LandOutcome>;

/** One batch whose hand-off failed. */
interface HandOffFailure {
	batch: string;
	error: string;
}

/** What one `queue run` invocation did; the exit code is decided from it in one place. */
interface QueueRunSummary {
	/**
	 * Whether an operator cancelled the run.
	 *
	 * Distinct from every failure: nothing went wrong, so the invocation reports the cancellation
	 * and exits 130 instead of failing with 1 or 2.
	 */
	cancelled?: boolean;
	/**
	 * Batches whose execution failed, in completion order.
	 *
	 * Distinct from {@link failures}: a failed dispatch means the work did not happen, which is a
	 * different report from a finished batch whose pull request could not be composed.
	 */
	dispatchFailures?: Array<HandOffFailure>;
	/** Hand-offs that failed, in dispatch order. */
	failures: Array<HandOffFailure>;
	/** Whether the loop stopped because nothing was runnable. */
	nothingToRun: boolean;
}

/** Members of every batch that GitHub has closed: the batch has landed and they can leave. */
function closedMembers(manifest: QueueManifest, live: LiveQueueState): Array<string> {
	return manifest.sequences
		.flatMap((sequence) => sequence.issues)
		.filter((issue) => live.issues.get(issue)?.state === "CLOSED");
}

/**
 * - Removes members GitHub has closed, so a landed batch stops being drift.
 * - @param options - Parsed CLI options; `--dry-run` reports without writing.
 * - @param closed - Member numbers to remove, from {@link closedMembers}.
 * - @param context - The injected transaction and output collaborators.
 * - @remarks Keyed on the merge, never on a completed hand-off. A composed batch keeps its members —
 *   and its place in the queue — until the pull request actually lands, so a pull request that is
 *   still open, or that is closed without merging, leaves the batch intact and recoverable instead
 *   of deleting its only record. A batch whose members are gone cannot stay in the manifest (an
 *   empty batch is drift) and nothing waits on it any more, so its `after` gates are cleared rather
 *   than left to dangle.
 */
function pruneClosed(
	options: CliOptions,
	closed: ReadonlyArray<string>,
	context: QueueContext,
): void {
	context.transact(options, (manifest) => {
		let next = manifest;
		const removed: Array<string> = [];
		for (const issue of closed) {
			try {
				next = removeIssue(next, issue);
				removed.push(issue);
			} catch {
				// Already absent; nothing to prune.
			}
		}

		if (removed.length === 0) {
			return { next: manifest, summary: "prune landed" };
		}

		const emptied = next.sequences
			.filter((sequence) => sequence.issues.length === 0)
			.map((sequence) => sequence.name);
		for (const name of emptied) {
			next = clearAfterReferences(next, name);
			next = deleteSequence(next, name);
		}

		return {
			message: `  ✓ Pruned landed issue(s): ${removed.join(", ")}`,
			next,
			summary: `prune landed ${removed.join(", ")}`,
		};
	});
}

/**
 * Fires ready sequences until nothing is runnable, the budget is spent, or a batch fails.
 *
 * Exits 1 when nothing could fire, and 2 when a hand-off failed, so a scripted caller can tell an
 * exhausted queue from a batch that needs a human.
 *
 * @param options - Parsed CLI options.
 * @param context - The injected collaborators; defaults to the production context for this
 *   invocation.
 * @rejects {Error} When no model is configured, another dispatcher holds the run lock, or a batch's
 * sequential run fails.
 */
export async function runQueueRun(
	options: CliOptions,
	context: QueueContext = createQueueContext(options),
): Promise<void> {
	/*
	 * Installed here, not at module load: only a dispatch owns locks and a lease worth releasing, and
	 * `queue serve` prints "Ctrl+C stops it" and depends on Node's default terminate. A lane child
	 * installs its own handlers, which is what makes killing the lane a graceful stop rather than a
	 * hard one.
	 */
	const disposeCancelHandlers = context.installCancelHandlers(() => {
		context.output.line(
			"  ⏹ Cancelling — releasing locks and the dispatch lease (Ctrl+C again to hard-kill).",
		);
	});

	try {
		const work = (): Promise<void> => runQueueCommandImpl(options, context);
		if (options.dryRun || !context.grouped(options)) {
			await work();
		} else if (options.queueOnce || options.jsonOut) {
			await runChild(work);
		} else {
			await new QueueView(context.parallelLimit(options), (line) =>
				context.output.line(line),
			).run(work);
		}
	} finally {
		disposeCancelHandlers();
	}
}

/** The dispatch itself, with the signal handlers already installed. */
async function runQueueCommandImpl(options: CliOptions, context: QueueContext): Promise<void> {
	if (options.queueOnce === true) {
		await runQueueOnce(options, context);
		return;
	}

	if (context.parallelLimit(options) > 1) {
		await runQueueParallel(options, context);
		return;
	}

	/*
	 * A serial run applies the selected profile — `--profile` when given, else lane 0 — so a batch never
	 * runs on a model the lanes don't. Resolving lane 0 unconditionally made `--profile deep` a silent
	 * no-op for a serial `queue run`, which then disagreed with the same flag under a pool.
	 */
	const profile = context.profileFor(options);
	const resolved = profile === undefined ? options : context.applyProfile(options, profile);

	assertModels(resolved);

	/*
	 * The lease is taken before the local lock so the two are never held in the opposite order, and
	 * released after the loop because a serial run's landing is inside it. A dry run predicts and
	 * writes nothing, so it neither needs nor should take a remote lock a human might then have to
	 * clear.
	 */
	const lease = context.lease(options);
	const release = context.lock(runLockName);
	let summary: QueueRunSummary;
	try {
		summary = await runQueueLoop(resolved, context, lease.lost);
	} finally {
		release();
		lease.release();
	}

	reportQueueRun(resolved, summary, context);
}

/**
 * - Runs exactly one batch and stops.
 * - @param options - Parsed CLI options; `--name` names the batch.
 * - @param context - The injected dispatch, lock, state, output, and exit collaborators.
 * - @throws {Error} When `--name` does not name a batch in the manifest, or the resolved steps name
 *   no model.
 * - @remarks This is a `--parallel` lane's entry point. It deliberately skips pruning, gate
 *   promotion, and the hand-off: the parent owns the queue, and a child that landed its own batch
 *   would compose the same integration twice. A child exits 0 on completion, because "the batch
 *   finished" is success here — the serial loop reports exit 1 for a batch that leaves nothing
 *   further to fire, which is the opposite of what a lane means.
 *
 * @rejects {Error} When the batch's sequential run fails or a member is blocked.
 */
async function runQueueOnce(options: CliOptions, context: QueueContext): Promise<void> {
	const name = options.integrationName ?? "";
	const sequence = context.readManifest().sequences.find((entry) => entry.name === name);
	if (sequence === undefined) {
		throw new Error(`--once names batch "${name}", which the queue manifest does not define.`);
	}

	if (sequence.issues.length === 0) {
		context.output.line(`  ⏹ Batch "${name}" has no members.`);
		return;
	}

	const profile = context.profileFor(options);
	const resolved = profile === undefined ? options : context.applyProfile(options, profile);
	assertModels(resolved);

	const release = context.lock(batchLockName(name));
	try {
		let processed: ReadonlyArray<string>;
		try {
			processed = await context.dispatch(
				resolved,
				name,
				sequence.issues,
				options.noResume !== true,
				options.maxIssues,
			);
		} catch (err) {
			/*
			 * A cancelled lane exits 130 rather than propagating as a failure. The parent reads a zero
			 * exit as "this batch is finished" and would land it, and it reads a throw as a broken batch;
			 * neither is what an operator's stop means. Same rule as the serial loop, and the `finally`
			 * below is why the batch lock comes back either way.
			 */
			if (context.isCancellationError(err) || context.cancelled()) {
				if (options.jsonOut === true) {
					context.output.json({ batch: name, cancelled: true, issues: [], kind: "once" });
				}

				context.exit(cancelledExitCode);
			}

			throw err;
		}

		/*
		 * A cancelled lane exits 130 rather than 0. The parent reads a zero exit as "this batch is
		 * finished", so reporting success here would let a cancelled batch be landed.
		 */
		if (context.cancelled()) {
			if (options.jsonOut === true) {
				context.output.json({
					batch: name,
					cancelled: true,
					issues: processed,
					kind: "once",
				});
			}

			context.exit(cancelledExitCode);
		}

		if (options.jsonOut === true) {
			context.output.json({ batch: name, issues: processed, kind: "once" });
		}
	} finally {
		release();
	}
}

/**
 * - Refuses a run whose resolved steps name no model.
 * - @param options - Parsed CLI options, with any lane profile already applied.
 * - @throws {Error} Naming the backend and the config key that would fix it.
 * - @remarks Checked here rather than in `parseArgs` because the model can come from a catalog
 *   profile, which parsing does not resolve.
 */
function assertModels(options: CliOptions): void {
	for (const step of Object.values(options.steps)) {
		if (step.model === "") {
			throw new Error(
				`No model configured for ${step.agentBackend} (queue run); set agents.models.${step.agentBackend}, add an agents.catalog profile, or pass --model <model>.`,
			);
		}
	}
}

/**
 * - Runs ready batches through the lane pool and reports the outcome.
 * - @param options - Parsed CLI options.
 * - @param context - The injected lease, pool, lock, hand-off, cancellation, and output
 *   collaborators.
 * - @remarks The parent holds `runLockName` for the whole pool, exactly as the serial loop does: that
 *   is what keeps a second dispatcher from reserving a batch a lane is already running. Each child
 *   additionally takes its own batch lock.
 *
 *   A hand-off starts as soon as its batch finishes, not when the pool drains: a pool refills a freed
 *   lane immediately, so with a long backlog the last completion can be many hours after the first,
 *   and a finished batch waiting that long for its pull request is the opposite of a hand-off. The
 *   hand-offs are still serialized against each other, and still run under the lease, so two
 *   compositions never race on an integration manifest.
 *
 * @rejects {Error} When this process is a lane child, which must never open a second pool.
 */
async function runQueueParallel(options: CliOptions, context: QueueContext): Promise<void> {
	/*
	 * A lane child must never fan out again. `--once` is what keeps a child single-batch, but the
	 * marker is the guard: if the flag were ever forwarded or dropped, a child holding `--parallel`
	 * would spawn grandchildren competing for the same manifest and the same worktrees.
	 */
	if (context.isLaneChild()) {
		throw new Error(
			"This process is a --parallel lane child and cannot run a pool of its own; lanes spawn from the parent only.",
		);
	}

	/*
	 * The lease spans the pool *and* the landing: landing pushes member branches and opens a pull
	 * request, which is exactly the work a second dispatcher must not duplicate. It is released only
	 * after the last hand-off settles, including the ones a still-running pool has not handed over yet.
	 */
	const lease = context.lease(options);
	const landFailures: Array<HandOffFailure> = [];

	/**
	 * The serial hand-off queue: one composition at a time, in completion order.
	 *
	 * A queue rather than a loop because the hand-offs start while the pool is still running — each
	 * completion pushes a batch, and the drain loop is awaited once the pool returns. Exactly one
	 * drain runs at a time; a completion that arrives mid-drain only pushes. A failed composition
	 * is recorded and the drain continues, so one blocked batch cannot strand the batches that
	 * finished after it.
	 */
	const pending: Array<string> = [];
	/** Batches already queued, so the post-pool sweep does not hand the same batch off twice. */
	const handedOff = new Set<string>();
	/** The drain in flight, if any; awaiting it after the pool waits for every hand-off. */
	let draining: undefined | Promise<void>;

	const drain = async (): Promise<void> => {
		try {
			for (let batch = pending.shift(); batch !== undefined; batch = pending.shift()) {
				const land = (): Promise<LandOutcome> =>
					context
						.landBatch(options, batch)
						.catch((err: unknown): LandOutcome => ({ error: String(err), ok: false }));
				const outcome = await (viewer()?.land(batch, land) ?? land());
				if (options.jsonOut === true) {
					context.output.json({
						handOff: { batch, error: outcome.error, ok: outcome.ok },
					});
				}

				if (!outcome.ok) {
					landFailures.push({ batch, error: outcome.error ?? "" });
				}
			}
		} catch (err) {
			/*
			 * Never reject: this promise is not awaited until the pool returns, and one that rejected
			 * mid-run would surface as an unhandled rejection with no caller to blame. `land` already
			 * converts its own failures into an outcome; this only catches the reporting around it.
			 */
			context.output.line(`  ⚠ A hand-off could not be reported: ${String(err)}`);
		} finally {
			draining = undefined;
		}
	};

	const handOff = (batch: string): void => {
		if (handedOff.has(batch)) {
			return;
		}

		handedOff.add(batch);
		viewer()?.queued(batch);
		pending.push(batch);
		draining ??= drain();
	};

	/*
	 * A cancelled run lands nothing further. The batches that completed before the signal have already
	 * been handed off — their work is real — but a batch that finishes after it is not work the operator
	 * still asked for. The pool reports a killed lane as a failure rather than a completion, so this is
	 * the one case left to guard.
	 */
	const hooks: PoolHooks = {
		onCompleted: (finished) => {
			if (options.land === true && context.cancelled() !== true) {
				handOff(finished.batch);
			}
		},
	};

	/*
	 * One outer `finally` owns the lease for the whole invocation — the pool *and* every hand-off it
	 * announces — so a pool that throws still releases it. The run lock is narrower: it is what keeps a
	 * second dispatcher from reserving a batch, and a composition does not reserve anything.
	 */
	let pool: PoolResult;
	try {
		const release = context.lock(runLockName);
		try {
			pool = await context.pool(options, hooks, lease.lost);
		} finally {
			release();
		}

		/*
		 * Completions the pool did not announce through the hook: a batch that answered a cancel inside
		 * the grace window, and any pool implementation that reports only its final `completed` list.
		 * Their hand-offs are queued here, behind whatever the hook already started, so the order stays
		 * completion order and only one composition runs at a time.
		 *
		 * A cancelled pool still lands nothing: the operator stopped the run.
		 */
		if (options.land === true && pool.cancelled !== true) {
			for (const run of pool.completed) {
				handOff(run.batch);
			}
		}

		/*
		 * Waits for the hand-offs still in flight, including one a cancelled pool started before the
		 * signal. Aborting a composition halfway leaves a partial integration manifest, so the operator's
		 * stop is honored for *starting* work, not for truncating work already under way.
		 *
		 * Re-read after each wait: a completion the pool announced just before returning may have
		 * started a fresh drain after the one this awaited.
		 */
		for (let wait = draining; wait !== undefined; wait = draining) {
			await wait;
		}
	} finally {
		lease.release();
	}

	const dispatchFailures: Array<HandOffFailure> = pool.failures.map((failure) => ({
		batch: failure.batch,
		error: failure.error ?? "",
	}));

	reportQueueRun(
		options,
		{
			cancelled: pool.cancelled,
			dispatchFailures,
			failures: landFailures,
			nothingToRun: pool.batches.length === 0,
		},
		context,
	);
}

/**
 * - Turns a loop summary into the invocation's exit code.
 * - @param options - Parsed CLI options.
 * - @param summary - What the loop did.
 * - @param context - The injected output and exit collaborators.
 * - @remarks Exit 1 when nothing could fire: "nothing can fire" is a failure for a dispatcher, and a
 *   typo in `--name` and an exhausted queue both need to be visible to whatever scripted the run.
 *   Exit 2 when a hand-off failed, which is the one case 1 would misreport: the batch needs a human
 *   before the queue moves on.
 */
function reportQueueRun(
	options: CliOptions,
	summary: QueueRunSummary,
	context: QueueContext,
): void {
	/*
	 * A cancellation is reported before any failure and always wins the exit code. The operator asked
	 * to stop, so whatever a batch left behind is expected, not something to report as a failure and
	 * not something a script should retry.
	 */
	if (summary.cancelled === true) {
		if (options.jsonOut) {
			context.output.json({ cancelled: true, kind: "cancel" });
		} else {
			context.output.line(
				"  ⏹ Cancelled; locks and the dispatch lease were released. Re-run to resume.",
			);
		}

		context.exit(cancelledExitCode);
	}

	const dispatchFailures = summary.dispatchFailures ?? [];
	if (summary.failures.length === 0 && dispatchFailures.length === 0) {
		if (summary.nothingToRun) {
			context.exit(1);
		}

		return;
	}

	/*
	 * A dispatch failure is reported before a hand-off failure: the work never landed, so a reader needs
	 * to know that first. `--json` gets one object per failed batch, keyed so a consumer can tell the
	 * two apart without inferring it from the order.
	 */
	if (options.jsonOut) {
		const failures = [
			...dispatchFailures.map((failure) => ({ ...failure, kind: "dispatch" })),
			...summary.failures.map((failure) => ({ ...failure, kind: "handOff" })),
		];
		context.output.json({
			failures,
			handOff: summary.failures.length > 0 ? "failed" : undefined,
		});
	} else {
		if (dispatchFailures.length > 0) {
			const names = dispatchFailures.map((failure) => failure.batch).join(", ");
			context.output.line(`  ✗ ${dispatchFailures.length} batch failure(s): ${names}`);
			for (const failure of dispatchFailures) {
				context.output.line(`    ${failure.batch}: ${failure.error}`);
			}

			context.output.line(
				"    Re-run the failed batch with `pnpm sandcastle queue run --name <batch>`.",
			);
		}

		if (summary.failures.length > 0) {
			const names = summary.failures.map((failure) => failure.batch).join(", ");
			context.output.line(`  ✗ ${summary.failures.length} hand-off failure(s): ${names}`);
			for (const failure of summary.failures) {
				context.output.line(`    ${failure.batch}: ${failure.error}`);
			}

			context.output.line("    Retry with `pnpm sandcastle queue land --name <batch>`.");
		}
	}

	context.exit(summary.failures.length > 0 ? 2 : 1);
}

/**
 * The dispatch loop itself, with the lock already held, reporting what it did.
 *
 * @rejects {Error} Whatever a dispatch throws that is not a cancellation; a cancelled dispatch is
 *   reported in the summary instead, so the caller can exit `130` rather than `1`.
 */
async function runQueueLoop(
	options: CliOptions,
	context: QueueContext,
	leaseLost: () => boolean = () => false,
): Promise<QueueRunSummary> {
	const seen = new Set<string>();
	const failures: Array<HandOffFailure> = [];
	const resume = options.noResume !== true;
	/** Batch dispatched immediately before the current iteration, if any. */
	let lastBatch: string | undefined;
	const maxIssues = options.maxIssues ?? Number.POSITIVE_INFINITY;
	let dispatched = 0;
	let warnedDrift = false;
	let prunedOnce = false;
	for (;;) {
		/*
		 * Cancellation is checked here, at the batch boundary, and the batch already in flight is
		 * aborted by the phase pipeline rather than being left to finish. Checking only between batches
		 * would make `Ctrl+C` look ignored for hours on a long batch.
		 */
		if (context.cancelled()) {
			return { cancelled: true, failures, nothingToRun: false };
		}

		/*
		 * Checked between batches, never mid-batch: the batch already in flight must be allowed to
		 * finish, but starting another under a lease this checkout no longer holds is precisely the
		 * overlap the lease exists to prevent.
		 */
		if (leaseLost()) {
			context.output.line("  ⏹ Dispatch lease not confirmed; no further batches.");
			return { failures, nothingToRun: false };
		}

		/*
		 * One derivation folds gate reasons and chain containment into the view alongside structural
		 * drift, so --require-clean and the warn-once path see exactly what `queue check` reports.
		 */
		const { live, manifest, view } = loadQueueState(context);

		/*
		 * Once per invocation, and before anything is selected: a member GitHub has closed has landed,
		 * so it leaves the manifest here. Keyed on the merge rather than on a completed hand-off, so a
		 * composed batch keeps its members — and its place in the queue — until the pull request
		 * actually lands. Pruning first also means the selection below sees the manifest the run will
		 * act on, rather than a batch that has already been emptied.
		 */
		if (!prunedOnce && options.queueKeepEntries !== true) {
			prunedOnce = true;
			const closed = closedMembers(manifest, live);
			if (closed.length > 0) {
				pruneClosed(options, closed, context);
				continue;
			}
		}

		if (view.drift.length > 0) {
			if (options.queueRequireClean === true) {
				for (const line of view.drift) {
					context.output.line(`  ✗ ${line}`);
				}

				context.output.line(
					`  ✗ Queue drift: ${view.drift.length} problem(s); resolve them or drop --require-clean.`,
				);
				return { failures, nothingToRun: true };
			}

			if (!warnedDrift) {
				warnedDrift = true;
				context.output.line(
					`  ⚠ ${view.drift.length} drift item(s) — \`pnpm sandcastle queue check\` for details.`,
				);
			}
		}

		const pending = lastBatch === undefined ? [] : pendingMembers(view, lastBatch, seen);
		let decision = selectNextBatch({
			batch: options.integrationName,
			manifest,
			preferred: lastBatch,
			seen,
			view,
		});
		/*
		 * A batch that grew members while it ran has not finished: a review registered a follow-up into
		 * it. Stopping is the honest answer, because firing an unrelated batch first is exactly how a
		 * follow-up registered mid-run was passed over. --continue-anyway restores the fall-through.
		 */
		if (decision.kind === "done" && pending.length > 0 && lastBatch !== undefined) {
			if (options.continueAnyway !== true) {
				if (options.jsonOut) {
					context.output.json({
						batch: lastBatch,
						decision: "stalled",
						pending,
						reason: decision.reason,
					});
				} else {
					context.output.line(`  ⏹ ${decision.reason}`);
					context.output.line(
						`    "${lastBatch}" is unfinished; inspect it with \`pnpm sandcastle queue list\`, or pass --continue-anyway to fire another batch.`,
					);
				}

				return { failures, nothingToRun: false };
			}

			context.output.line(
				`  ⚠ --continue-anyway: "${lastBatch}" still has ${pending.length} member(s) it cannot run.`,
			);
			decision = selectNextBatch({
				batch: options.integrationName,
				manifest,
				seen,
				view,
			});
		}

		if (decision.kind === "done") {
			if (options.jsonOut) {
				context.output.json({ decision: "done", reason: decision.reason });
			} else {
				context.output.line(`  ⏹ Nothing to run: ${decision.reason}`);
			}

			return { failures, nothingToRun: true };
		}

		/*
		 * A sequence is atomic: each member's branch becomes the next member's base, so trimming one to
		 * fit the budget would break the chain. Refuse the batch instead of overrunning.
		 */
		if (dispatched + decision.issues.length > maxIssues) {
			context.output.line(
				`  ⏹ --max-issues ${maxIssues}: sequence "${decision.name}" (${decision.issues.length} issue(s)) exceeds the remaining budget (${maxIssues - dispatched}); stopping.`,
			);
			return { failures, nothingToRun: false };
		}

		if (options.jsonOut) {
			context.output.json({
				batch: decision.name,
				issues: decision.issues,
				kind: "sequence",
				resume,
			});
		} else {
			const members = decision.issues.map((issue) => `#${issue}`).join(" → ");
			context.output.line(`\n▶ Firing sequence "${decision.name}": ${members}`);
			if (resume) {
				const landed = decision.issues.filter((issue) => isLanded(issue, context));
				if (landed.length > 0) {
					const skipped = landed.map((issue) => `#${issue}`).join(", ");
					context.output.line(
						`  ⏭ Resuming: ${skipped} already landed and will be skipped.`,
					);
				}
			}
		}

		if (options.dryRun) {
			context.output.line("  (dry run — nothing dispatched)");
			return { failures, nothingToRun: false };
		}

		/*
		 * The dispatch processes the fire-time order live: members the batch grew mid-run (a review
		 * registering a follow-up) are dispatched by the same call, so the processed list — not the
		 * fire-time order — is what the `seen` set and the budget count.
		 */
		let processed: ReadonlyArray<string>;
		try {
			viewer()?.start(0, decision.name, "Dispatching");
			processed = await context.dispatch(
				options,
				decision.name,
				decision.issues,
				resume,
				maxIssues - dispatched,
			);
			viewer()?.finish(0, true);
		} catch (err) {
			viewer()?.finish(0, false);
			/*
			 * A cancelled dispatch reports cancellation, not a failure.
			 *
			 * This is the production path: `runSequentialIssues` throws `CancelError` out of the member
			 * the signal aborted. Letting it reach the caller as an ordinary error printed a dispatch
			 * failure and exited 1, so `Ctrl+C` was indistinguishable from a broken batch to whatever
			 * scripted the run, and the operator's own stop read as the queue's fault. Returning the
			 * cancelled summary lets the one place that decides an exit code say `130` and skip the
			 * hand-off, exactly as a cancel between batches already does.
			 *
			 * The flag alone is not the test: a dispatch can abort without throwing, and a member can
			 * throw something else after the signal landed.
			 */
			if (context.isCancellationError(err) || context.cancelled()) {
				return { cancelled: true, failures, nothingToRun: false };
			}

			throw err;
		}

		lastBatch = decision.name;

		for (const issue of processed) {
			seen.add(issue);
		}

		dispatched += processed.length;
		const landRequested = options.land === true;
		const outcome: LandOutcome = landRequested
			? await (viewer()?.land(decision.name, () =>
					context.landBatch(options, decision.name),
				) ?? context.landBatch(options, decision.name))
			: { ok: true };
		if (landRequested && options.jsonOut) {
			context.output.json({
				handOff: { batch: decision.name, error: outcome.error, ok: outcome.ok },
			});
		}

		if (!outcome.ok) {
			failures.push({ batch: decision.name, error: outcome.error ?? "" });
		}

		/*
		 * Read the manifest again: the hint has to describe the batch as it stands now, so a pruned or
		 * landed batch does not advertise a `queue land` that can no longer resolve its target.
		 */
		const sequence = context
			.readManifest()
			.sequences.find((entry) => entry.name === decision.name);
		if (sequence !== undefined) {
			context.output.line(
				`  Land hint: pnpm sandcastle queue land --name ${sequence.name} (tail #${sequenceTail(sequence.issues)})`,
			);
		}

		if (dispatched >= maxIssues) {
			context.output.line(`  ⏹ Reached --max-issues ${maxIssues}; stopping.`);
			return { failures, nothingToRun: false };
		}
	}
}
