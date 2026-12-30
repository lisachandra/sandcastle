/*
 * The queue command layer's injected context.
 *
 * Every module the queue is built from takes its collaborators as parameters — `live.ts`, `gates.ts`,
 * `persist.ts`, `schedule.ts`, `render.ts`, `run.ts`, `land.ts` — and this is the layer that composes
 * them. Until now it took none: `commands.ts` and `ops.ts` called `readQueueManifest()`,
 * `fetchLiveQueueState({ … })`, and `unmetIntegrationGates({ … })` at their module-global defaults,
 * printed with `console.log`, and halted through `io.exit`. Nothing outside the process could make
 * the layer behave and nothing inside could observe it, which is why the behavior a human depends
 * on — `queue check`'s three exit codes, a mutation's message, a refused gate — had no suite.
 *
 * The context is that missing seam. It is built once, at the CLI edge, and threaded through
 * `runQueueCommand` into `commands.ts` and `ops.ts`.
 *
 * The split is deliberate: the context is *who does the work* (read, fetch, evaluate, transact,
 * print, exit) and the options stay *what is being asked* (`--issue`, `--dry-run`, `--apply`).
 * `transact` therefore takes the options as well — a dry run and a commit policy are per-invocation
 * requests, not collaborators — while `output` is bound to the invocation at construction, because
 * where a line goes is a property of the run, not of the call.
 */

import { existsSync, readdirSync, rmSync } from "node:fs";

import {
	CancelError,
	cancellation,
	installCancelHandlers as installQueueCancelHandlers,
} from "../cancel.js";
import type { CliOptions } from "../cli.js";
import type { AgentProfile } from "../config.js";
import {
	assertGroupCheckpoints as assertQueueGroupCheckpoints,
	type GroupLedger,
	readGroup as readQueueGroup,
	writeGroup as writeQueueGroup,
} from "../execution/ledger.js";
import {
	dirtyPaths,
	currentSandcastleIssue as findCurrentSandcastleIssue,
	gitTry as gitTryRaw,
	registeredWorktrees as listRegisteredWorktrees,
	mergeInProgress,
	type RegisteredWorktree,
} from "../git.js";
import { readIntegrationManifest } from "../integration/manifest.js";
import { resetIntegration as resetQueueIntegration } from "../integration/orchestrator.js";
import { publishReviewedBackup as publishReviewedBackupRaw } from "../reviewedBackup.js";
import { config, integrationsDir, io, repoRoot } from "../runtime.js";
import { runSequentialIssues } from "../sequential.js";
import {
	readState as readPhaseState,
	isIssueApproved as stateIssueApproved,
	isIssueComplete as stateIssueComplete,
} from "../state.js";
import type { IntegrationManifest } from "../types.js";
import {
	pruneWorktreeRegistrations as pruneWorktreeRegistrationsRaw,
	pushThenRemoveWorktree as pushThenRemoveWorktreeRaw,
	removeWorktree as removeWorktreeRaw,
} from "../worktree.js";
import type { CancelLockReport } from "./cancel.js";
import { inspectChainSequences } from "./chain.js";
import { upsertGraphComment as upsertGraphCommentRaw } from "./comment.js";
import { sequenceGateNames, unmetIntegrationGates } from "./gates.js";
import { writeGraphPage as writeGraphPageRaw } from "./graph-write.js";
import { advanceComposition, composeLandTarget, compositionDrift, runQueueLand } from "./land.js";
import type { CompositionDrift, LandTarget } from "./land.js";
import {
	isLaneChild as isLaneChildRaw,
	laneLogPath as laneLogPathRaw,
	type LaneOutcome,
	type LaneSpawnParams,
	spawnLane as spawnLaneRaw,
} from "./lane.js";
import { acquireDispatchLease, clearStaleLease, type LeaseHandle } from "./lease.js";
import { fetchLiveQueueState, type LiveQueueState, resolveRepositoryIdentifiers } from "./live.js";
import {
	acquireQueueLock,
	describeLockOwner,
	listQueueLocks,
	manifestLockName,
	ownerIsDead,
	readLockOwner,
} from "./lock.js";
import {
	type QueueManifest,
	queueManifestPath,
	readQueueManifest,
	referencedIssues,
} from "./manifest.js";
import { readRawQueueManifest } from "./migrate.js";
import { emitJson } from "./output.js";
import { publishQueueManifest, type QueueTransaction, transactQueueManifest } from "./persist.js";
import { draftLandPr } from "./pr-draft.js";
import { profileForLane as profileAtLane, profileByName, resolveLaneAgents } from "./profile.js";
import { computeQueueView, type QueueView } from "./render.js";
import type { PoolHooks, PoolResult } from "./pool.js";
import type { LandOutcome } from "./run.js";
import { openBrowser as openBrowserRaw, type QueueServer, startQueueServer } from "./serve.js";

/** How one queue invocation prints. */
export interface QueueOutput {
	/** A machine payload on stdout, for `--json`. `pretty` matches the document subcommands. */
	json(value: unknown, pretty?: boolean): void;
	/** A human line: stdout, or stderr when `--json` owns stdout. */
	line(line: string): void;
	/** A problem report, always on stderr, so `--json` consumers never parse it as payload. */
	problem(line: string): void;
}

/** Options `queue serve` hands the server collaborator; the view builder is supplied separately. */
export interface QueueServeStartOptions {
	host?: string;
	port?: number;
	repository?: { name: string; owner: string };
}

/**
 * Everything the queue command layer needs, and the whole of what it may reach.
 *
 * @remarks
 *   **One-seam policy:** `QueueContext` is the only seam for the queue command layer. Every queue
 *   subcommand receives `(options, context)` and reads its collaborators from here; no executor
 *   reads configuration, process state, locks, leases, cancellation, or I/O modules directly.
 *   Modules underneath the seam (`gates`, `schedule`, `live`, `render`, `git`, `worktree`, the
 *   integration orchestrator) continue to take explicit parameters. Per-machine state — locks, the
 *   dispatch lease, cancellation handlers/requests, process/environment checks, and lane
 *   spawning/log paths — stays behind these methods and is reconstructed in a fresh context by the
 *   `--parallel` lane child (each child starts a new process and calls `createQueueContext`), never
 *   serialized into lane arguments. A test supplies fakes here and asserts what the command printed
 *   and what it asked to persist; production supplies {@link createQueueContext}, which wires the
 *   real modules. There is no third wiring to drift.
 */
export interface QueueContext {
	/** Merges forward moves into an existing composition instead of rebuilding it. */
	advanceIntegration(
		manifest: IntegrationManifest,
		target: LandTarget,
		drift: CompositionDrift,
	): void;
	/** Checked after a review checkpoint refresh, before reconciliation can commit. */
	assertGroupCheckpoints(group: GroupLedger, phase: "implement" | "review"): string;
	/** Clears dead queue locks and the published lease; the command layer formats the report. */
	cancelResidue(force: boolean): {
		lease: ReturnType<typeof clearStaleLease>;
		locks: Array<CancelLockReport>;
	};
	/** Whether an operator asked this process to stop. */
	cancelled(): boolean;
	/** Chain-containment drift: git and phase state, which the pure view cannot see. */
	chainDrift(manifest: QueueManifest): Array<string>;
	/** Composes (or resumes) a batch integration through the integration orchestrator. */
	composeLand(options: CliOptions, target: LandTarget): Promise<void>;
	/** How integration manifests differ from the batch as currently defined. */
	compositionDrift(manifest: IntegrationManifest, target: LandTarget): CompositionDrift;
	/** The current sandcastle issue branch scope, if this process runs inside one. */
	currentSandcastleIssue(): undefined | string;
	/**
	 * Runs the sequential/grouped workflow for one batch.
	 *
	 * @param options - Parsed CLI options, profile already applied.
	 * @param name - Batch name.
	 * @param issues - Fire-time member order.
	 * @param resume - Whether completed members are reused.
	 * @param remaining - Remaining issue budget.
	 */
	dispatch(
		options: CliOptions,
		name: string,
		issues: Array<string>,
		resume: boolean,
		remaining?: number,
	): Promise<ReadonlyArray<string>>;
	/** Drafts a PR body from committed integration evidence. */
	draftLand(options: CliOptions, target: LandTarget): Promise<string>;
	/** Resolves `--queue` / `--no-queue` over the repository setting. */
	enabled(options: CliOptions): boolean;
	/** Halts the process with `code`. Typed `never`, like `io.exit`. */
	exit(code: number): never;
	/** Live GitHub state for every issue the manifest references. */
	fetchLive(manifest: QueueManifest): LiveQueueState;
	/** Why each declared run-order gate is unmet; an absent name means safe to fire. */
	gates(manifest: QueueManifest): ReadonlyMap<string, string>;
	/** Helper for `--drop-branch`; returns trimmed git output or `undefined` on failure. */
	gitTry(args: ReadonlyArray<string>): undefined | string;
	/** Installs the process cancellation handlers and returns their disposer. */
	installCancelHandlers(onCancel: () => void): () => void;
	/** Integration names with a directory under the integrations root. */
	integrationNames(): Array<string>;
	/** Whether the current issue's review is approved at its recorded head. */
	isIssueApproved(issue: string): boolean;
	/** Whether all phases are complete and the issue has committed work. */
	isIssueComplete(issue: string): boolean;
	/** Whether an error is an operator cancellation. */
	isCancellationError(error: unknown): boolean;
	/** Whether this process is a `--parallel` lane child. */
	isLaneChild(): boolean;
	/** Stable per-lane log path for one batch and profile. */
	laneLogPath(batch: string, profile: string): string;
	/**
	 * The parallel-dispatch shape: `queue.parallel` and the profile each lane slot runs.
	 *
	 * @remarks
	 *   Resolved through `profileForLane`, the same function the pool calls, so the graph names the
	 *   model a slot would actually run — including the wrap when the catalog is shorter than the
	 *   limit. `profiles` is empty when `agents.catalog` is, because dispatch then refuses
	 *   `--parallel` rather than inventing a default.
	 */
	lanes(): { parallel: number; profiles: Array<string> };
	/** Hands a completed batch to the landing workflow, converting failures into an outcome. */
	landBatch(options: CliOptions, name: string): Promise<LandOutcome>;
	/** Acquires the per-process dispatch lease (or a local no-op when it should not be held). */
	lease(options: CliOptions): LeaseHandle;
	/** Acquires a named queue lock and returns its release function. */
	lock(name: string): () => void;
	/** The manifest path, for the messages that name where the queue lives. */
	manifestPath(): string;
	/** Subscribes to cancellation; returns an unsubscribe function. */
	onCancel(listener: () => void): () => void;
	/** Opens a URL in the platform's default browser. */
	openBrowser(url: string): void;
	/** How this invocation prints. */
	readonly output: QueueOutput;
	/**
	 * Replaces the manifest under the manifest lock, without reading it first.
	 *
	 * @remarks
	 *   `queue migrate` is the one caller: it must not read first, because
	 *   {@link QueueContext.readManifest} refuses a v1 file by name — which is the very file it
	 *   exists to translate. Every other mutation goes through {@link QueueContext.transact}, so it
	 *   cannot lose a concurrent writer.
	 * @param options - Parsed CLI options; the commit policy is read from them.
	 * @param manifest - The manifest to write.
	 * @param summary - Imperative subject for the commit.
	 */
	overwrite(options: CliOptions, manifest: QueueManifest, summary: string): void;

	/** Resolve the grouped execution policy for this run. */
	grouped(options: CliOptions): boolean;
	/** The parallel limit effective for this invocation. */
	parallelLimit(options: CliOptions): number;
	/** Runs the parallel lane pool for this invocation. */
	pool(options: CliOptions, hooks?: PoolHooks, leaseLost?: () => boolean): Promise<PoolResult>;
	/** Applies a catalog profile's model/harness overlay to options. */
	applyProfile(options: CliOptions, profile: AgentProfile): CliOptions;
	/** The catalog profile selected for a serial or one-shot run. */
	profileFor(options: CliOptions): undefined | AgentProfile;
	/** The catalog profile for a lane slot, wrapping when the catalog is shorter. */
	profileForLane(slot: number): undefined | AgentProfile;
	/** Configured lane profiles in declaration order. */
	profiles(): ReadonlyArray<AgentProfile>;
	/** The execution group ledger for an id, if present. */
	readGroup(id: string): undefined | GroupLedger;
	/** Reads an integration manifest by name. */
	readIntegration(name: string): undefined | IntegrationManifest;
	/** Reads the manifest the commands act on. */
	readManifest(): QueueManifest;
	/** Reads any manifest version verbatim, which is what `queue migrate` needs. */
	readRawManifest(): unknown;
	/** Reads persisted phase state for an issue, if present. */
	readState(issue: string): undefined | ReturnType<typeof readPhaseState>;
	/** Registered git worktrees. */
	registeredWorktrees(): Array<RegisteredWorktree>;
	/** The `owner/name` the graph links against. */
	repository(): { readonly name: string; readonly owner: string };
	/** Resets a composed integration so it can be rebuilt. */
	resetIntegration(name: string): void;
	/** Runs a shell command through the configured I/O seam, returning trimmed stdout. */
	runCommand(file: string, args: Array<string>): string;
	/** Sleeps for the given duration through the configured I/O seam. */
	sleep(ms: number): Promise<void>;
	/** Spawns one lane child and waits for it. */
	spawnLane(params: LaneSpawnParams): Promise<LaneOutcome>;
	/** Starts the local queue graph server with a view builder. */
	startServer(options: QueueServeStartOptions, view: () => QueueView): Promise<QueueServer>;
	/** One read → mutate → write cycle under the manifest lock. */
	transact(
		options: CliOptions,
		transact: (manifest: QueueManifest) => QueueTransaction,
	): QueueManifest;
	/** Writes a queue graph comment, creating or updating the sticky marker comment. */
	upsertGraphComment(params: {
		body: string;
		issue: string;
		repository: string;
	}): "created" | "updated";
	/** Removes a worktree directory. */
	removeWorktree(path: string, options?: { force?: boolean }): void;
	/** Pushes an issue branch and removes its worktree, in that order. */
	pushThenRemoveWorktree(branch: string, path: string): void;
	/** Sweeps orphaned worktree registrations. */
	pruneWorktreeRegistrations(): Array<string>;
	/** Copies reviewed group refs to managed backups before cleanup. */
	publishReviewedBackup(
		reviewedHead: string,
		branch: string,
		members: ReadonlyArray<string>,
	): void;
	/** Why a worktree cannot be removed, or `undefined` when it is removable. */
	worktreeBlocked(path: string, force: boolean): string | undefined;
	/** Adds a file to the graph page on disk, confined to the repository. */
	writeGraphPage(path: string, contents: string): string;
	/** Persists a group ledger update. */
	writeGroup(group: GroupLedger): void;
}

/**
 * The derived queue state shared by every command that reads or validates the queue.
 *
 * @remarks
 *   `loadQueueState` is the single place all queue state and drift sources are composed. Structural
 *   and readiness drift comes from `computeQueueView`, gate reasons from `unmetIntegrationGates`,
 *   and chain-containment drift from `inspectChainSequences`; a new drift source belongs here
 *   rather than in individual commands.
 */
export interface QueueState {
	live: LiveQueueState;
	manifest: QueueManifest;
	view: QueueView;
}

/** The four inputs to {@link loadQueueState}, structurally satisfied by a {@link QueueContext}. */
export type QueueStateSources = Pick<
	QueueContext,
	"chainDrift" | "fetchLive" | "gates" | "readManifest"
>;

/** Default live fetch matching {@link createQueueContext}'s production wiring. */
function defaultFetchLive(manifest: QueueManifest): LiveQueueState {
	return fetchLiveQueueState({
		humanLabel: config.labels.readyForHuman,
		numbers: referencedIssues(manifest),
		readyLabel: config.labels.readyForAgent,
	});
}

/** Default gate evaluation matching {@link createQueueContext}'s production wiring. */
function defaultGates(manifest: QueueManifest): ReadonlyMap<string, string> {
	return unmetIntegrationGates({ names: sequenceGateNames(manifest) });
}

/**
 * - Reads the manifest, fetches live state, evaluates gates, computes the view, and folds chain
 *   drift.
 * - @param sources - Optional overrides for the four state sources; a context may be passed directly.
 * - @returns The manifest, live GitHub state, and the complete view every consumer renders.
 * - @remarks This is the one composition point for queue state and drift. Each source is consulted
 *   exactly once per call, and `view.drift` includes both structural/readiness drift and chain
 *   breaks.
 */
export function loadQueueState(sources: Partial<QueueStateSources> = {}): QueueState {
	const manifest = (sources.readManifest ?? readQueueManifest)();
	const live = (sources.fetchLive ?? defaultFetchLive)(manifest);
	const view = computeQueueView(manifest, live, {
		gates: (sources.gates ?? defaultGates)(manifest),
	});
	view.drift.push(...(sources.chainDrift ?? inspectChainSequences)(manifest));
	return { live, manifest, view };
}

/** Whether a worktree path is dirty or mid-merge, unless `force`. */
export function worktreeBlocked(path: string, force: boolean): string | undefined {
	if (!existsSync(path)) {
		return undefined;
	}

	if (mergeInProgress(path)) {
		return "merge in progress";
	}

	const dirty = dirtyPaths(path);
	return dirty.length === 0 || force ? undefined : `dirty (${dirty.length} path(s))`;
}

/** Clears or keeps every queue lock file, recording why. */
function inspectQueueLocks(force: boolean): Array<CancelLockReport> {
	const reports: Array<CancelLockReport> = [];
	for (const lock of listQueueLocks()) {
		const name = lock.path.split(/[\\/]/u).at(-1) ?? lock.path;
		const owner = describeLockOwner(lock.path);

		/*
		 * An owner recorded on another host cannot be probed, and an unrecorded owner may be a writer
		 * between `open` and `write`. Both are kept unless `--force`: the age window that a dispatch
		 * applies is the right rule there, and this command is not in a hurry. The same predicate
		 * dispatch uses decides "gone", so the two can never disagree about what is reclaimable.
		 */
		const recorded = readLockOwner(lock.path);
		const deadHere = recorded !== undefined && ownerIsDead(recorded);
		if (!force && !deadHere) {
			reports.push({ action: "refused", name, owner, path: lock.path });
			continue;
		}

		try {
			rmSync(lock.path, { force: true });
			reports.push({ action: "cleared", name, owner, path: lock.path });
		} catch {
			reports.push({ action: "refused", name, owner, path: lock.path });
		}
	}

	return reports;
}

/** Integration names that have a directory under the integrations root. */
function integrationNamesOnDisk(): Array<string> {
	if (!existsSync(integrationsDir)) {
		return [];
	}

	try {
		return readdirSync(integrationsDir, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name)
			.sort();
	} catch {
		return [];
	}
}

/** Runs a shell command through the configured I/O seam, returning trimmed stdout. */
function runCommandDefault(file: string, args: Array<string>): string {
	return io
		.execFileSync(file, args, {
			cwd: repoRoot,
			encoding: "utf-8",
			stdio: ["pipe", "pipe", "pipe"],
		})
		.toString()
		.trim();
}

/** Production sequential/grouped dispatch for one batch. */
async function defaultQueueDispatch(
	context: QueueContext,
	options: CliOptions,
	name: string,
	issues: Array<string>,
	resume: boolean,
	remaining?: number,
): Promise<ReadonlyArray<string>> {
	if (context.grouped(options)) {
		const { runGroupedBatch } = await import("../execution/run.js");
		return runGroupedBatch(name, issues, options, remaining);
	}
	const results = await runSequentialIssues(
		issues,
		options.base,
		options.model,
		options.effort,
		options.agentBackend,
		resume,
		{
			...(remaining !== undefined ? { budget: remaining } : {}),
			/*
			 * Under `--json` stdout is the machine channel, so setup chatter goes to stderr like
			 * every other human line in this command group.
			 */
			emit: options.jsonOut ? console.error : undefined,
			ignoreSetup: options.ignoreSetup,
			/*
			 * Live dispatch: the runner re-reads this batch's member order before each member, so a
			 * follow-up a review registers mid-run dispatches next, chained from the member whose
			 * review filed it — not on a re-fire replay that chains past the insertion.
			 */
			nextOrder: () =>
				context.readManifest().sequences.find((entry) => entry.name === name)?.issues,
			pushAndDelete: options.pushAndDelete === true,
			/*
			 * The lane's profile name and the raw per-step flags travel with the member so a live
			 * config reload recomputes the same effective steps this dispatch started from. Without
			 * them a reload would see the resolved `steps` — already folded through both — and could
			 * no longer tell a CLI flag from a config value.
			 */
			...(options.queueProfile === undefined ? {} : { queueProfile: options.queueProfile }),
			setupOutput: options.setupOutput,
			singleSession: options.singleSession,
			skipSetup: options.skipSetup,
			...(options.stepOverrides === undefined
				? {}
				: { stepOverrides: options.stepOverrides }),
			steps: options.steps,
			strictChain: options.strictChain === true || config.queue.strictChain === true,
		},
	);
	return results.map((result) => result.issue);
}

/**
 * - Binds the real collaborators to one invocation.
 * - @param options - The parsed CLI options, whose `--json` decides where human lines go.
 * - @returns The context `runQueueCommand` threads into `commands.ts` and `ops.ts`.
 * - @remarks The only place the layer's real dependencies are named. `runQueueCommand` defaults to
 *   this so programmatic callers keep working, and `main.ts` passes it explicitly so the wiring is
 *   visible at the entry point rather than inferred from a default. A `--parallel` lane child is a
 *   fresh process and reconstructs its own context here.
 */
export function createQueueContext(options: CliOptions): QueueContext {
	const context: QueueContext = {
		advanceIntegration: (manifest, target, drift) => {
			advanceComposition(manifest, target, drift);
		},
		assertGroupCheckpoints: (group, phase) => assertQueueGroupCheckpoints(group, phase),
		cancelResidue: (force) => ({
			lease: clearStaleLease({ force }),
			locks: inspectQueueLocks(force),
		}),
		cancelled: () => cancellation.requested(),
		chainDrift: (manifest) => inspectChainSequences(manifest),
		composeLand: (current, target) => composeLandTarget(current, target),
		compositionDrift: (manifest, target) => compositionDrift(manifest, target),
		currentSandcastleIssue: () => findCurrentSandcastleIssue(),
		dispatch: (current, name, issues, resume, remaining) =>
			defaultQueueDispatch(context, current, name, issues, resume, remaining),
		draftLand: (current, target) => draftLandPr(current, target),
		enabled: (current) => current.queueEnabled ?? config.queue.enabled,
		exit: (code) => io.exit(code),
		fetchLive: defaultFetchLive,
		gates: defaultGates,
		gitTry: (args) => gitTryRaw([...args]),
		installCancelHandlers: (onCancel) => installQueueCancelHandlers(onCancel),
		integrationNames: () => integrationNamesOnDisk(),
		isCancellationError: (error) => error instanceof CancelError,
		isIssueApproved: (issue) => stateIssueApproved(issue),
		isIssueComplete: (issue) => stateIssueComplete(issue),
		isLaneChild: () => isLaneChildRaw(),
		laneLogPath: (batch, profile) => laneLogPathRaw(batch, profile),
		lanes: () => {
			const { parallel } = config.queue;
			/*
			 * `profileForLane` rather than `catalog.slice(0, parallel)`: a two-profile catalog at
			 * `--parallel 4` wraps to sonnet, flash, sonnet, flash, and the graph would otherwise
			 * claim slots 3 and 4 run nothing.
			 */
			const profiles: Array<string> = [];
			for (let slot = 0; slot < parallel; slot++) {
				const profile = profileAtLane(config.agents.catalog, slot);
				if (profile !== undefined) {
					profiles.push(profile.name);
				}
			}

			return { parallel, profiles };
		},
		landBatch: async (current, name) => {
			try {
				await runQueueLand({ ...current, integrationName: name }, context);
				return { ok: true };
			} catch (err) {
				const error = String(err);
				context.output.line(`  ⚠ Could not land "${name}": ${error}`);
				context.output.line(
					`    Inspect it with \`pnpm sandcastle integration-status --name ${name}\`, then retry with \`pnpm sandcastle queue land --name ${name}\`.`,
				);
				return { error, ok: false };
			}
		},
		lease: (current) => {
			if (current.dryRun === true || current.queueOnce === true) {
				return { kind: "local", lost: () => false, release: () => undefined };
			}

			const mode =
				current.queueLease === undefined
					? config.queue.lease
					: current.queueLease
						? "strict"
						: "off";
			const lease = acquireDispatchLease({ mode });
			if (lease.kind === "lease") {
				context.output.line("  ✓ Dispatch lease held");
			}

			return lease;
		},
		lock: (name) => acquireQueueLock({ name }),
		manifestPath: () => queueManifestPath(),
		onCancel: (listener) => {
			const { signal } = cancellation;
			if (signal.aborted) {
				listener();
				return () => undefined;
			}

			signal.addEventListener("abort", listener, { once: true });
			return () => {
				signal.removeEventListener("abort", listener);
			};
		},
		openBrowser: (url) => openBrowserRaw(url),
		output: {
			json: (value, pretty) => {
				emitJson(value, pretty === true);
			},
			// Bound to the invocation's `--json`, so the layer never asks where a line goes.
			line: (line) => {
				if (options.jsonOut) {
					console.error(line);
				} else {
					console.log(line);
				}
			},
			problem: (line) => {
				console.error(line);
			},
		},
		overwrite: (current, manifest, summary) => {
			/*
			 * The lock is held across read-free writes too: `queue migrate` replaces the whole file, and a
			 * concurrent `queue add` holding the lock is mid read-modify-write on the same bytes.
			 */
			const release = acquireQueueLock({ name: manifestLockName });
			try {
				publishQueueManifest(current, manifest, summary);
			} finally {
				release();
			}
		},
		grouped: (current) => current.grouped ?? config.execution.mode === "grouped",
		parallelLimit: (current) => current.queueParallel ?? config.queue.parallel,
		pool: async (current, hooks, leaseLost) => {
			const { runParallelPool } = await import("./pool.js");
			return runParallelPool(current, context, hooks ?? {}, leaseLost);
		},
		applyProfile: (current, profile) => {
			const lane = resolveLaneAgents(config, profile, current.steps);
			return {
				...current,
				agentBackend: lane.agentBackend,
				effort: lane.effort,
				model: lane.model,
				steps: { ...current.steps, ...lane.steps },
			};
		},
		profileFor: (current) =>
			profileByName(config.agents.catalog, current.queueProfile) ??
			profileAtLane(config.agents.catalog, 0),
		profileForLane: (slot) => profileAtLane(config.agents.catalog, slot),
		profiles: () => config.agents.catalog,
		pruneWorktreeRegistrations: () => pruneWorktreeRegistrationsRaw(),
		publishReviewedBackup: (reviewedHead, branch, members) => {
			publishReviewedBackupRaw(reviewedHead, branch, members);
		},
		pushThenRemoveWorktree: (branch, path) => pushThenRemoveWorktreeRaw(branch, path),
		readGroup: (id) => readQueueGroup(id),
		readIntegration: (name) => readIntegrationManifest(name),
		readManifest: () => readQueueManifest(),
		readRawManifest: () => readRawQueueManifest(queueManifestPath()),
		readState: (issue) => readPhaseState(issue),
		registeredWorktrees: () => listRegisteredWorktrees(),
		removeWorktree: (path, removeOptions) => removeWorktreeRaw(path, removeOptions),
		repository: () => resolveRepositoryIdentifiers(),
		resetIntegration: (name) => resetQueueIntegration(name),
		runCommand: (file, args) => runCommandDefault(file, args),
		sleep: (ms) => io.sleep(ms),
		spawnLane: (params) => spawnLaneRaw(params),
		startServer: (serverOptions, view) => startQueueServer({ ...serverOptions, view }),
		transact: (current, transact) => transactQueueManifest(current, transact),
		upsertGraphComment: (params) => upsertGraphCommentRaw(params),
		worktreeBlocked: (path, force) => worktreeBlocked(path, force),
		writeGraphPage: (path, contents) => writeGraphPageRaw(path, contents),
		writeGroup: (group) => writeQueueGroup(group),
	};
	return context;
}
