/*
 * Lower-level lane plumbing for `queue run --parallel`.
 *
 * Lane children are separate Node processes re-entering the same CLI, so spawning, child-process
 * environment markers, log paths, and log rotation live here rather than in the scheduling loop.
 * The pool receives these operations through `QueueContext`; this module is the production adapter.
 */

import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync } from "node:fs";
import { dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Progress } from "./viewer.js";
import type { CliOptions } from "../cli.js";
import type { AgentProfile } from "../config.js";
import { logsDir } from "../runtime.js";

/** Tail of a failed lane's log echoed into the terminal. */
const failureTailLines = 30;

/** Ceiling for one lane's log before it rotates, matching the setup log's limit. */
const laneLogMaxBytes = 5 * 1024 * 1024;

/** Everything a lane needs to run one batch. */
export interface LaneSpawnParams {
	/** Batch to fire (the child's `--name`). */
	batch: string;
	/** Absolute log path the child's stdout and stderr are redirected into. */
	logPath: string;
	/** The parsed options the child is derived from. */
	options: CliOptions;
	/** Catalog profile the lane runs. */
	profile: AgentProfile;
	/**
	 * Hands the pool a way to stop this lane while it is still running.
	 *
	 * Called synchronously, because a cancelled pool has to signal children that have not settled
	 * yet. A stub that never calls it is fine: the pool then waits for that lane instead of killing
	 * it.
	 */
	registerKill?: (kill: () => void) => void;
	report?: (progress: Progress) => void;
}

/** How one lane ended. */
export interface LaneOutcome {
	error?: string;
	ok: boolean;
}

/** Starts one lane; production spawns a child process, tests inject a stub. */
export type SpawnLane = (params: LaneSpawnParams) => Promise<LaneOutcome>;

/** Absolute path of the CLI entry point, so a child re-enters the same build. */
function entryPoint(): string {
	// `dist/queue/lane.js` → `dist/main.js`.
	return pathResolve(dirname(fileURLToPath(import.meta.url)), "..", "main.js");
}

/**
 * Arguments forwarded to a lane's child.
 *
 * Only per-run _behavior_ travels: a child must apply the same setup, resume, and reclaim policy as
 * the parent, or a lane would silently differ from a serial run. Scheduling inputs (`--parallel`,
 * `--max-issues`, `--land`, `--create-pr`) deliberately do not: the parent owns them, and letting a
 * child land its own batch would duplicate hand-off work the parent is already sequencing.
 */
export function laneArgs({ batch, options, profile }: LaneSpawnParams): Array<string> {
	const args = ["queue", "run", "--name", batch, "--once", "--profile", profile.name];
	if (options.base !== undefined && options.base !== "") {
		args.push("--base", options.base);
	}

	const forwarded = [
		[options.ignoreSetup === true, "--ignore-setup"],
		[options.skipSetup === true, "--skip-setup"],
		[options.pushAndDelete === true, "--push-and-delete"],
		[options.noResume === true, "--no-resume"],
		[options.strictChain === true, "--strict-chain"],
		[options.jsonOut === true, "--json"],
	] as const;
	for (const [enabled, flag] of forwarded) {
		if (enabled) {
			args.push(flag);
		}
	}

	if (options.setupOutput !== undefined) {
		args.push("--setup-output", options.setupOutput);
	}

	/*
	 * Single-session is per-member behavior, not a scheduling input, so it must reach the child or a
	 * lane would run the three phases differently from a serial run. Both directions are forwarded:
	 * `--no-single-session` overrides a repository default the child would otherwise reload.
	 */
	if (options.grouped === true) {
		args.push("--grouped");
	} else if (options.grouped === false) {
		args.push("--no-grouped");
	}
	if (options.singleSession === true) {
		args.push("--single-session");
	} else if (options.singleSession === false) {
		args.push("--no-single-session");
	}

	return args;
}

/** Opens a lane's log for append, rotating one that has grown past the ceiling. */
function openLaneLog(logPath: string): number {
	mkdirSync(dirname(logPath), { recursive: true });
	const size = statSync(logPath, { throwIfNoEntry: false })?.size ?? 0;
	if (size > laneLogMaxBytes) {
		try {
			renameSync(logPath, `${logPath}.1`);
		} catch {
			// Best-effort: a log that cannot be rotated is still writable.
		}
	}

	return openSync(logPath, "a");
}

/** Last lines of a failed lane's log, or `undefined` when it is empty or unreadable. */
function logTail(logPath: string): string | undefined {
	try {
		const lines = readFileSync(logPath, "utf-8").trimEnd().split(/\r?\n/u);
		if (lines.join("").trim() === "") {
			return undefined;
		}

		return lines.slice(-failureTailLines).join("\n");
	} catch {
		return undefined;
	}
}

/** Environment marker so a child never re-enters the pool. */
export const childEnvKey = "SANDCASTLE_QUEUE_RUN_CHILD";

/** Whether this process is a lane child. */
export function isLaneChild(): boolean {
	return process.env[childEnvKey] === "1";
}

/** Absolute log path for one batch in one lane. */
export function laneLogPath(batch: string, profile: string): string {
	return pathResolve(logsDir, `batch-${batch}.${profile}.log`);
}

/**
 * - Spawns a lane's child and waits for it.
 * - @param params - Batch, log, profile, and derived options.
 * - @returns `ok` on a zero exit; otherwise the exit reason plus the log's tail. Also carries `kill`
 *   so the pool can stop the child when an operator cancels.
 * - @remarks The child's output never reaches the parent's stdout: the log is the lane's report, and
 *   the parent prints one line per lane event so a `--json` consumer still sees parseable output.
 *
 *   `kill` sends `SIGTERM` rather than `SIGKILL`: the child installs the same cancellation handlers
 *   as its parent, so the signal becomes a graceful cancel that aborts its agent tree and releases
 *   its batch lock. On Windows the default termination is already forceful, and the timeout in the
 *   pool is what bounds a child that ignores it.
 */
export const spawnLane: SpawnLane = (params) =>
	new Promise((resolve) => {
		const fd = openLaneLog(params.logPath);
		const child = spawn(process.execPath, [entryPoint(), ...laneArgs(params)], {
			env: { ...process.env, [childEnvKey]: "1" },
			stdio: params.report ? ["ignore", fd, fd, "ipc"] : ["ignore", fd, fd],
			windowsHide: true,
		});

		if (params.report) {
			child.on("message", (message: Progress) => {
				if (typeof message?.stage === "string") {
					params.report?.(message);
				}
			});
		}
		params.registerKill?.(() => child.kill());

		const finish = (ok: boolean, error?: string): void => {
			try {
				closeSync(fd);
			} catch {
				// Best-effort.
			}

			resolve(error === undefined ? { ok } : { error, ok });
		};

		child.on("error", (error) => {
			finish(false, String(error));
		});
		child.on("close", (code, signal) => {
			if (code === 0) {
				finish(true);
				return;
			}

			const tail = params.report ? undefined : logTail(params.logPath);
			const reason =
				signal !== null ? `killed by ${signal}` : `exited ${String(code ?? "unknown")}`;
			finish(
				false,
				params.report
					? `${reason} · Log: ${params.logPath}`
					: tail === undefined
						? `${reason}; ${params.logPath} is empty or unreadable.`
						: `${reason}. Last lines of ${params.logPath}:\n${tail}`,
			);
		});
	});
