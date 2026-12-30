/*
 * A fake {@link QueueContext} for the command layer's suites.
 *
 * The point of the context is that a caller crosses it, so the tests cross it too: a suite here names
 * no real reader, fetch, lock, or writer, and instead supplies the manifest, the live state, and the
 * gates it wants, then asserts the printed lines, the exit codes, and the manifest the command asked
 * to persist. Nothing touches the repository's own `sandcastle.queue.json` or a lock file.
 *
 * Every collaborator records its calls, so a spec can ask "was this refused before the transaction
 * started?" — the answer is "the transaction was never called" — rather than inferring it from a disk
 * state that a previous test may have left behind.
 */

import type { CliOptions } from "../cli.js";
import type { GroupLedger } from "../execution/ledger.js";
import type { RegisteredWorktree } from "../git.js";
import type { IntegrationManifest } from "../types.js";
import type { CancelLockReport } from "./cancel.js";
import type { QueueContext, QueueOutput, QueueServeStartOptions } from "./context.js";
import type { LaneSpawnParams } from "./lane.js";
import type { LiveIssue, LiveQueueState } from "./live.js";
import type { QueueManifest } from "./manifest.js";
import type { QueueView } from "./render.js";

/** Raised by the fake's `exit`, so a spec can assert the status the command chose. */
export class StopSignal extends Error {
	public readonly code: number;

	constructor(code: number) {
		super(`exit ${code}`);
		this.code = code;
	}
}

/** What a fake context was asked to do, and what it printed. */
export interface FakeQueueContext {
	/** Force flags passed to `cancelResidue`, in call order. */
	cancelResidue: Array<boolean>;
	/** Codes the command tried to exit with, in order. */
	codes: Array<number>;
	/** Dispatch calls made through the context. */
	dispatch: Array<{
		issues: Array<string>;
		name: string;
		options: CliOptions;
		remaining: number | undefined;
		resume: boolean;
	}>;
	/** Graph comments written through the context. */
	graphComments: Array<{ body: string; issue: string; repository: string }>;
	/** Graph pages written through the context. */
	graphWrites: Array<{ contents: string; path: string }>;
	/** Batch names handed off through `landBatch`, in order. */
	landed: Array<string>;
	/** Everything printed, one entry per call, tagged with the channel it went to. */
	lines: Array<{ channel: "line" | "problem"; text: string }>;
	/** Lock names acquired, in order. */
	locks: Array<string>;
	/** URLs opened through `openBrowser`. */
	openedBrowsers: Array<string>;
	/** Manifests the command asked to persist, as `(summary, manifest)` pairs. */
	persisted: Array<{ manifest: QueueManifest; summary: string }>;
	/** Pool invocations made through the context. */
	pools: Array<CliOptions>;
	/** Server starts, with the view builder the command supplied. */
	servers: Array<{ options: QueueServeStartOptions; view: () => QueueView }>;
	/** Every manifest a transaction was handed, so a spec can prove none ran. */
	transactions: Array<QueueManifest>;
	/** Worktree paths removed through the context. */
	removedWorktrees: Array<string>;
}

/** The live state a spec wants `fetchLive` to answer with. */
export interface FakeLive {
	/** Per-issue state; an absent number reads as not scanned, not as missing. */
	issues?: Record<string, Partial<LiveIssue> & { number?: string }>;
	/** Every open, ready-for-agent issue, for unplaced detection. */
	ready?: ReadonlyArray<{ number: string; title: string }>;
	/** Whether the `gh` page filled, which turns absence into "not scanned". */
	truncated?: boolean;
}

/** A full {@link LiveIssue} with the given overrides, defaulting to an open, ready issue. */
function liveIssue(number: string, overrides: Partial<LiveIssue> = {}): LiveIssue {
	return {
		doubleState: false,
		found: true,
		number,
		openBlockers: [],
		ready: true,
		state: "OPEN",
		title: `Issue ${number}`,
		wayfinder: false,
		...overrides,
	};
}

/** The recorded calls, ready for assertions. */
export interface QueueContextStub {
	context: QueueContext;
	/** The manifest the fake starts from; a transaction's result replaces it. */
	readonly current: () => QueueManifest;
	readonly fake: FakeQueueContext;
}

/**
 * - Builds a context that reads one manifest, answers from canned live state, and records everything.
 * - @param manifest - The manifest every read and every transaction starts from.
 * - @param options - What the fake should answer for live state, gates, and the repository.
 * - @returns The context plus the recording and a reader of the current manifest.
 * - @remarks A transaction's returned `next` becomes the current manifest only if it differs, which
 *   is the real `transactQueueManifest` rule — so a spec asserting "nothing was written" is
 *   asserting the same no-op semantics production has, not a stub's simplification.
 */
export function queueContextStub(
	manifest: QueueManifest,
	options: {
		/** Issues with a phase-state file, for dispatch-history predicates. */
		dispatched?: ReadonlyArray<string>;
		gates?: ReadonlyMap<string, string>;
		groups?: Record<string, GroupLedger>;
		integrations?: Record<string, IntegrationManifest>;
		isApproved?: (issue: string) => boolean;
		isComplete?: (issue: string) => boolean;
		lanes?: { parallel: number; profiles: Array<string> };
		live?: FakeLive;
		overrides?: Partial<QueueContext>;
		repository?: { name: string; owner: string };
		worktrees?: Array<RegisteredWorktree>;
	} = {},
): QueueContextStub {
	let active = manifest;
	const fake: FakeQueueContext = {
		cancelResidue: [],
		codes: [],
		dispatch: [],
		graphComments: [],
		graphWrites: [],
		landed: [],
		lines: [],
		locks: [],
		openedBrowsers: [],
		persisted: [],
		pools: [],
		removedWorktrees: [],
		servers: [],
		transactions: [],
	};
	const live: LiveQueueState = {
		issues: new Map(
			Object.entries(options.live?.issues ?? {}).map(([number, overrides]) => [
				number,
				liveIssue(number, overrides),
			]),
		),
		readyIssues: [...(options.live?.ready ?? [])],
		truncated: options.live?.truncated ?? false,
	};
	const output: QueueOutput = {
		/*
		 * Mirrors `emitJson` exactly, indentation included. A fake that always emitted compact JSON
		 * would accept a pretty payload and a JSONL record with the same bytes, so a spec could not
		 * tell the two contracts apart — which is how four document subcommands lost their indent
		 * unnoticed while a suite asserted "no output change".
		 */
		json: (value, pretty) => {
			fake.lines.push({
				channel: "line",
				text: pretty === true ? JSON.stringify(value, undefined, 2) : JSON.stringify(value),
			});
		},
		line: (line) => {
			fake.lines.push({ channel: "line", text: line });
		},
		problem: (line) => {
			fake.lines.push({ channel: "problem", text: line });
		},
	};

	const context: QueueContext = {
		advanceIntegration: () => undefined,
		assertGroupCheckpoints: (group) => group.reviewHead ?? "",
		cancelResidue: (force) => {
			fake.cancelResidue.push(force);
			const lease: ReturnType<QueueContext["cancelResidue"]>["lease"] = { kind: "absent" };
			const locks: Array<CancelLockReport> = [];
			return { lease, locks };
		},
		cancelled: () => false,
		chainDrift: () => [],
		composeLand: () => Promise.resolve(),
		compositionDrift: () => ({ advanced: [], divergent: [], grownTail: false }),
		currentSandcastleIssue: () => undefined,
		dispatch: (submitted, name, issues, resume, remaining) => {
			fake.dispatch.push({
				issues: [...issues],
				name,
				options: submitted,
				remaining,
				resume,
			});
			return Promise.resolve(issues);
		},
		draftLand: () => Promise.resolve(""),
		enabled: (submitted) => submitted.queueEnabled ?? true,
		exit: (code) => {
			fake.codes.push(code);
			throw new StopSignal(code);
		},
		fetchLive: () => live,
		gates: () => options.gates ?? new Map<string, string>(),
		gitTry: () => undefined,
		installCancelHandlers: () => () => undefined,
		integrationNames: () => [],
		isCancellationError: () => false,
		isIssueApproved: (issue) => options.isApproved?.(issue) ?? false,
		isIssueComplete: (issue) => options.isComplete?.(issue) ?? false,
		isLaneChild: () => false,
		laneLogPath: (batch, profile) => `logs/${batch}.${profile}.log`,
		lanes: () => options.lanes ?? { parallel: 1, profiles: [] },
		landBatch: (_submitted, name) => {
			fake.landed.push(name);
			return Promise.resolve({ ok: true });
		},
		lease: () => ({ kind: "local", lost: () => false, release: () => undefined }),
		lock: (name) => {
			fake.locks.push(name);
			return () => undefined;
		},
		manifestPath: () => "sandcastle.queue.json",
		onCancel: () => () => undefined,
		openBrowser: (url) => {
			fake.openedBrowsers.push(url);
		},
		output,
		overwrite: (_, next, summary) => {
			fake.persisted.push({ manifest: next, summary });
			active = next;
		},
		grouped: (submitted) => submitted.grouped ?? false,
		parallelLimit: (submitted) => submitted.queueParallel ?? 1,
		pool: (submitted) => {
			fake.pools.push(submitted);
			return Promise.resolve({ batches: [], completed: [], failures: [], issues: [] });
		},
		applyProfile: (submitted) => submitted,
		profileFor: () => undefined,
		profileForLane: () => undefined,
		profiles: () => [],
		pruneWorktreeRegistrations: () => [],
		publishReviewedBackup: () => undefined,
		pushThenRemoveWorktree: () => undefined,
		readGroup: (id) => options.groups?.[id],
		readIntegration: (name) => options.integrations?.[name],
		readManifest: () => active,
		readRawManifest: () => active,
		readState: (issue) =>
			options.dispatched?.includes(issue) === true
				? ({ phase: "design" } as unknown as ReturnType<QueueContext["readState"]>)
				: undefined,
		registeredWorktrees: () => options.worktrees ?? [],
		removeWorktree: (path) => {
			fake.removedWorktrees.push(path);
		},
		repository: () => options.repository ?? { name: "rbxts", owner: "lisachandra" },
		resetIntegration: () => undefined,
		runCommand: () => "",
		sleep: () => Promise.resolve(),
		spawnLane: (params: LaneSpawnParams) => {
			void params;
			return Promise.resolve({ ok: true });
		},
		startServer: (serverOptions, view) => {
			fake.servers.push({ options: serverOptions, view });
			const host = serverOptions.host ?? "127.0.0.1";
			const port = serverOptions.port ?? 4321;
			return Promise.resolve({
				close: () => Promise.resolve(),
				closed: Promise.resolve(),
				host,
				port,
				url: `http://${host}:${port}/`,
			});
		},
		transact: (submitted, transact) => {
			if (submitted.dryRun === true) {
				const { message, next } = transact(active);
				output.line("  (dry run — manifest not written)");
				if (message !== undefined) {
					output.line(message);
				}

				return next;
			}

			fake.transactions.push(active);
			const { message, next, summary } = transact(active);
			if (message !== undefined) {
				output.line(message);
			}

			if (next !== active) {
				fake.persisted.push({ manifest: next, summary });
				active = next;
			}

			return next;
		},
		upsertGraphComment: (params) => {
			fake.graphComments.push({ ...params });
			return "created";
		},
		worktreeBlocked: () => undefined,
		writeGraphPage: (path, contents) => {
			fake.graphWrites.push({ contents, path });
			return path;
		},
		writeGroup: () => undefined,
		...(options.overrides ?? {}),
	};

	return { context, current: () => active, fake };
}

/**
 * - A context built around the given manifest, with every collaborator defaulted.
 * - @param manifest - The manifest the command reads and mutates.
 * - @param options - Optional live, gate, and repository answers.
 * - @returns The {@link QueueContextStub}; destructure what a spec needs.
 */
export function fakeQueueContext(
	manifest: QueueManifest,
	options: Parameters<typeof queueContextStub>[1] = {},
): QueueContextStub {
	return queueContextStub(manifest, options);
}

/** The lines a command printed on the human channel, joined for a single regex assertion. */
export function humanText(fake: FakeQueueContext): string {
	return fake.lines
		.filter((entry) => entry.channel === "line")
		.map((entry) => entry.text)
		.join("\n");
}

/** The lines a command printed as problems, joined. */
export function problemText(fake: FakeQueueContext): string {
	return fake.lines
		.filter((entry) => entry.channel === "problem")
		.map((entry) => entry.text)
		.join("\n");
}

/**
 * - A CLI options bag for a queue subcommand, without the real parser's cross-field checks.
 * - @param argv - Arguments as they would be typed after `sandcastle queue`.
 * - @returns Parsed options.
 * - @remarks The real parser is used because these specs are asserting the command layer, not the
 *   flags; a flag that does not parse is a parser test's business.
 */
export type QueueOptions = CliOptions;
