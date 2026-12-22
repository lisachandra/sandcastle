/*
 * Shared helpers for the Sandcastle test suite.
 *
 * Every test file calls registerTestHooks() once at the top so io stubs,
 * process.argv, and the environment are reset between tests, then uses the
 * exported factories to write plans/state and stub git/gh/agent calls.
 */

/* oxlint-disable typescript/no-unnecessary-condition -- Tests intentionally inspect optional persisted state fields */
import type { SandboxRunResult } from "@ai-hero/sandcastle";

import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach } from "vitest";

import { cancellation } from "./cancel.js";
import { loadConfig, type ResolvedSandcastleConfig } from "./config.js";
import { issueBranch } from "./git.js";
import { applyConfig, config, io, stateRoot } from "./runtime.js";
import type { PhaseState, PhaseStatus, ReviewVerdict } from "./types.js";

export const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const tmpRoot = join(repositoryRoot, ".tmp", "sandcastle-tests");
/*
 * Shared runner state lives in the checkout that owns the run, which is the primary checkout when
 * tests execute from a linked worktree — the same root `runtime.ts` resolves its state directories
 * against.
 */
export const plansDir = join(stateRoot, ".sandcastle", "plans");
export const stateDir = join(stateRoot, ".sandcastle", "state");
export const integrationsDir = join(stateRoot, ".sandcastle", "integrations");
export const markersDir = join(stateRoot, ".sandcastle", "markers");

/**
 * Snapshot of package defaults so tests see clean defaults even when the repo's own
 * `sandcastle.config.ts` sits at `repositoryRoot`.
 */
const defaultConfigSnapshot: ResolvedSandcastleConfig = structuredClone(
	loadConfig(join(repositoryRoot, ".sandcastle", "__test-defaults__")),
);

function restoreConfig(): void {
	applyConfig(structuredClone(defaultConfigSnapshot));
	delete config.setupOutput;
}

restoreConfig();

const originalIo = {
	claudeCode: io.claudeCode,
	codex: io.codex,
	copilot: io.copilot,
	cursor: io.cursor,
	execFileSync: io.execFileSync,
	execSync: io.execSync,
	exit: io.exit,
	opencode: io.opencode,
	pi: io.pi,
	run: io.run,
	sleep: io.sleep,
};

const runnerOnlyEnvKeys = new Set(["SANDCASTLE_MARKER_COMPLETED", "SANDCASTLE_QUEUE_RUN_CHILD"]);

/**
 * - Removes the runner-injected markers from this test process's environment.
 * - @remarks A lane child would otherwise make `isLaneChild()` true and refuse to open a `--parallel`
 *   pool, and `SANDCASTLE_MARKER_COMPLETED` would put spawned wrappers into completion-continuation
 *   mode. Windows env keys are case-insensitive, so compare uppercased names and delete the actual
 *   key.
 */
function scrubRunnerEnv(): void {
	for (const key of Object.keys(process.env)) {
		if (runnerOnlyEnvKeys.has(key.toUpperCase())) {
			delete process.env[key];
		}
	}
}

scrubRunnerEnv();

const originalArgv = [...process.argv];
const originalEnv = { ...process.env };

export class ExitError extends Error {
	public readonly code: number;

	constructor(code: number) {
		super(`exit ${code}`);
		this.code = code;
	}
}

function restoreIo(): void {
	io.claudeCode = originalIo.claudeCode;
	io.codex = originalIo.codex;
	io.copilot = originalIo.copilot;
	io.cursor = originalIo.cursor;
	io.execFileSync = originalIo.execFileSync;
	io.execSync = originalIo.execSync;
	io.exit = originalIo.exit;
	io.opencode = originalIo.opencode;
	io.pi = originalIo.pi;
	io.run = originalIo.run;
	io.sleep = originalIo.sleep;
}

export function stubExit(): Array<number> {
	const codes: Array<number> = [];
	io.exit = (code: number) => {
		codes.push(code);
		throw new ExitError(code);
	};

	return codes;
}

export function withEnv(overrides: Record<string, string | undefined>, run: () => void): void {
	const keys = Object.keys(overrides);
	const previous = new Map(keys.map((key) => [key, process.env[key]]));
	try {
		for (const [key, value] of Object.entries(overrides)) {
			if (value === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = value;
			}
		}

		run();
	} finally {
		for (const [key, value] of previous) {
			if (value === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = value;
			}
		}
	}
}

/** Counter making `uniqueIssue` unique within one process as well as across processes. */
let uniqueIssueCounter = 0;

/**
 * - A digits-only issue number no other test can be using.
 * - @param prefix - Leading digit(s); defaults to `9`.
 * - @returns An issue number unique across the whole suite.
 * - @remarks The pid is what makes that true. Node runs each test file in its own process, in
 *   parallel, and a timestamp-plus-random suffix collides across files whose first call lands in
 *   the same millisecond: two files then share one `.sandcastle/state/<n>.json` and clobber each
 *   other, which surfaced as an intermittent failure in whichever test asserted on the state it
 *   just wrote.
 */
export function uniqueIssue(prefix = "9"): string {
	uniqueIssueCounter += 1;
	return `${prefix}${String(process.pid)}${String(uniqueIssueCounter)}${Date.now().toString().slice(-6)}`;
}

export function cleanupIssueArtifacts(issue: string): void {
	const paths = [
		join(plansDir, `${issue}.md`),
		join(stateDir, `${issue}.json`),
		...["design", "implement", "review"].map((phase) =>
			join(markersDir, `${issue}.${phase}.completed`),
		),
	];
	for (const path of paths) {
		if (existsSync(path)) {
			rmSync(path, { force: true });
		}
	}
}

export function writePlan(issue: string, content: string): string {
	mkdirSync(plansDir, { recursive: true });
	const path = join(plansDir, `${issue}.md`);
	writeFileSync(path, content, "utf-8");
	return path;
}

export function makeState(
	issue: string,
	overrides: Partial<{
		base: NonNullable<PhaseState["base"]>;
		commits: Array<string>;
		design: PhaseStatus;
		implement: PhaseStatus;
		model: string;
		review: PhaseStatus;
		/** Extra review record fields, e.g. `noCommits` for a review with nothing to look at. */
		reviewExtra: Record<string, unknown>;
	}> = {},
): {
	base?: NonNullable<PhaseState["base"]>;
	branch: string;
	effort: "xhigh";
	issue: string;
	model: string;
	phases: {
		design: { status: PhaseStatus; timestamp: string };
		implement: { extra?: { commits: Array<string> }; status: PhaseStatus; timestamp: string };
		review: { extra?: Record<string, unknown>; status: PhaseStatus; timestamp: string };
	};
} {
	return {
		base: overrides.base,
		branch: issueBranch(issue),
		effort: "xhigh",
		issue,
		model: overrides.model ?? "test-model",
		phases: {
			design: {
				status: overrides.design ?? "skipped",
				timestamp: "2026-01-01T00:00:00.000Z",
			},
			implement: {
				extra: overrides.commits ? { commits: overrides.commits } : undefined,
				status: overrides.implement ?? "skipped",
				timestamp: "2026-01-01T00:00:00.000Z",
			},
			review: {
				extra: overrides.reviewExtra,
				status: overrides.review ?? "skipped",
				timestamp: "2026-01-01T00:00:00.000Z",
			},
		},
	} as const;
}

export function stubExecSync(result: string): void {
	io.execSync = (() => result) as unknown as typeof io.execSync;
}

/**
 * - Stubs `git rev-list --count` as `countNewCommits` calls it, through argv.
 * - @param result - Commit count to report, or a thunk that throws to simulate git failing.
 * - @remarks `countNewCommits` runs git without a shell, so it reaches `io.execFileSync`; a test that
 *   stubs only `io.execSync` reads every worktree as having no commits and can pass by accident.
 */
export function stubGitRevList(result: string | (() => string)): void {
	io.execFileSync = ((command: string, args?: string | ReadonlyArray<string>) => {
		const argv = Array.isArray(args) ? args.map(String) : [];
		if (command !== "git" || argv[0] !== "rev-list") {
			throw new Error(`unexpected execFileSync: ${command} ${argv.join(" ")}`);
		}

		return typeof result === "function" ? result() : result;
	}) as unknown as typeof io.execFileSync;
}

/**
 * - A sandbox result for a phase double that ran and changed nothing.
 * - @returns A result with no iterations, output, or commits.
 * - @remarks Phase doubles used to return `Promise<void>`, which made every adapter free to drop the
 *   result. The seam returns it now, so a double says "ran, produced nothing" explicitly rather
 *   than relying on `undefined`.
 */
export function emptyRun(): SandboxRunResult {
	return { commits: [], iterations: [], stdout: "" };
}

/**
 * - Stubs the sandbox run so it completes every phase marker it is given.
 * - @param verdict - What a review marker holds; the review phase rejects an empty one.
 */
export function stubRun(
	result: Record<string, unknown>,
	markers: Array<string> = [],
	verdict: ReviewVerdict = "APPROVED",
): void {
	io.run = (async () => {
		for (const marker of markers) {
			mkdirSync(dirname(marker), { recursive: true });
			writeFileSync(
				marker,
				marker.endsWith(".review.completed") ? `${verdict}\n` : "",
				"utf-8",
			);
		}

		return result;
	}) as unknown as typeof io.run;
}

export function gitStub(handlers: {
	file?: (args: ReadonlyArray<string>, cwd?: string) => string | undefined;
	sync?: (command: string, cwd?: string) => string | undefined;
}): void {
	io.execFileSync = ((
		command: string,
		args?: string | ReadonlyArray<string>,
		options?: {
			cwd?: string;
		},
	) => {
		if (command !== "git") {
			throw new Error(`unexpected execFileSync command: ${command}`);
		}

		const argv = Array.isArray(args) ? args.map(String) : [];
		const result = handlers.file?.(argv, options?.cwd);
		if (result === undefined) {
			throw new Error(`unhandled git ${argv.join(" ")}`);
		}

		return result;
	}) as typeof io.execFileSync;

	io.execSync = ((command: string, options?: { cwd?: string }) => {
		const result = handlers.sync?.(String(command), options?.cwd);
		if (result === undefined) {
			throw new Error(`unhandled execSync: ${command}`);
		}

		return result;
	}) as typeof io.execSync;
}

/** Resets io stubs, argv, cancellation, and the environment before/after every test in the file. */
export function registerTestHooks(): void {
	beforeEach(() => {
		mkdirSync(tmpRoot, { recursive: true });
		restoreIo();
		restoreConfig();
		/*
		 * A cancellation is a process-wide request, so a test that exercises one must not leave the
		 * next test cancelled. Reset before as well as after, which also covers a request leaked by a
		 * test that failed before its own cleanup ran.
		 */
		cancellation.reset();
		process.argv = [...originalArgv];
		/*
		 * Phase retries are unlimited in production, with 30s+ backoff — tests
		 * stub agents to fail and expect errors to propagate, so persistence
		 * would spin through real sleeps for hours. Tests opt out globally;
		 * retry.test.ts re-enables the behavior it pins per test.
		 */
		scrubRunnerEnv();
		process.env.SANDCASTLE_PHASE_MAX_RETRIES = "0";
	});

	afterEach(() => {
		restoreIo();
		restoreConfig();
		cancellation.reset();
		process.argv = [...originalArgv];
		for (const [key, value] of Object.entries(originalEnv)) {
			process.env[key] = value;
		}

		for (const key of Object.keys(process.env)) {
			if (!(key in originalEnv)) {
				delete process.env[key];
			}
		}

		scrubRunnerEnv();
	});
}
