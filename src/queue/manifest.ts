/*
 * Sandcastle queue manifest: the git-tracked batch/routing state.
 *
 * GitHub issues remain the canonical store for issue state (open/closed,
 * `ready-for-agent`/`ready-for-human`, blocked-by edges) — those are always fetched live. The
 * manifest records only what GitHub cannot express: batch composition and run order, and same-file
 * serialization rules.
 *
 * It used to carry `gated[]` and `human[]` parking buckets as well. Both duplicated state GitHub
 * already holds — a gate was a blocker edge with a prose copy, and a human item was an issue
 * without `ready-for-agent` — so an issue that is not in a batch now has exactly one home: GitHub,
 * read live.
 *
 * A batch has exactly one name: `sequences[].name` is an integration name, and it is the branch
 * (`sandcastle/integration/<name>`), the `--name` argument every queue command takes, and the target
 * an `after` gate references. The short codes the manifest used to carry beside a separate
 * `mergeName` were two namespaces for one thing, and the prose that kept them in sync ("SX joins the
 * S merge") was unreadable by the scheduler.
 *
 * The default file lives at the primary checkout's root (`sandcastle.queue.json`) so
 * it is versioned with the repo and shared by every worktree; override it with
 * `queue.file` in `sandcastle.config.ts`.
 *
 * It resolves against the *primary* checkout rather than the process working
 * directory: a review agent running inside `.sandcastle/worktrees/<branch>` must
 * update the queue where it lives, not a branch-local copy that dies with the
 * worktree.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve as pathResolve } from "node:path";
import { z } from "zod";

import { primaryRepoRoot } from "../git.js";
import { integrationNamePattern } from "../integration/manifest.js";
import { config, normalizedPath, repoRoot } from "../runtime.js";
import { migrateQueueManifest } from "./translate.js";

/** Manifest schema version; v1 is translated on read, v2 is refused by a v3 reader. */
export const queueManifestVersion = 3;

const issueNumberSchema = z.string().regex(/^\d+$/u, "must be a numeric GitHub issue number");

export const queueSequenceSchema = z.object({
	/**
	 * Integration that must land on the base branch before this batch may fire, e.g.
	 * "vfx-surface-work".
	 *
	 * Run-order gates used to live in `notes` prose that the scheduler never read; every batch
	 * branches from the base branch, so a batch consuming an earlier batch's commits is unsafe
	 * until that batch's integration is an ancestor of it.
	 */
	after: z.string().min(1).optional(),
	/** Issues in run order; position satisfies intra-sequence dependencies. */
	issues: z.array(issueNumberSchema),
	/** Integration name: the branch (`sandcastle/integration/<name>`) and the batch's identity. */
	name: z
		.string()
		.min(1)
		.regex(integrationNamePattern, "must be an integration name: letters, numbers, ., _, or -"),
	/** Free-form notes; each newline starts a new line in the `queue list` rendering. */
	notes: z.string().optional(),
	/** Per-issue role phrase, keyed by issue number, rendered beside each member. */
	roles: z.record(issueNumberSchema, z.string().min(1)).optional(),
	/** Short human label rendered beside the batch name, e.g. "ui wiring". */
	title: z.string().min(1).optional(),
});

export const queueSerializedRuleSchema = z.object({
	issues: z.array(issueNumberSchema).min(1),
	/** Human-readable rule name, e.g. "R4". */
	name: z.string().min(1).optional(),
	reason: z.string().min(1),
});

export const queueManifestSchema = z.object({
	sequences: z.array(queueSequenceSchema),
	serialized: z.array(queueSerializedRuleSchema),
	updatedAt: z.string().min(1),
	version: z.literal(queueManifestVersion),
});

export type QueueSequence = z.output<typeof queueSequenceSchema>;
export type QueueSerializedRule = z.output<typeof queueSerializedRuleSchema>;
export type QueueManifest = z.output<typeof queueManifestSchema>;

/** Default, relative to the repository root; git-tracked, unlike `.sandcastle/`. */
export const defaultQueueFile = "sandcastle.queue.json";

/** Absolute path of the queue manifest, resolved against the primary checkout. */
export function queueManifestPath(): string {
	return pathResolve(primaryRepoRoot(), config.queue.file);
}

/** Whether the process runs in the primary checkout rather than a linked worktree. */
export function inPrimaryWorktree(): boolean {
	return normalizedPath(repoRoot) === normalizedPath(primaryRepoRoot());
}

export function emptyQueueManifest(): QueueManifest {
	return {
		sequences: [],
		serialized: [],
		updatedAt: "",
		version: queueManifestVersion,
	};
}

/** Batch names claimed more than once; a batch name is an integration, so it must be unique. */
export function duplicateSequenceNames(sequences: ReadonlyArray<{ name: string }>): Array<string> {
	const seen = new Set<string>();
	const duplicates = new Set<string>();
	for (const sequence of sequences) {
		if (seen.has(sequence.name)) {
			duplicates.add(sequence.name);
		}

		seen.add(sequence.name);
	}

	return [...duplicates];
}

function valueAtPath(raw: unknown, path: ReadonlyArray<PropertyKey>): unknown {
	let current = raw;
	for (const key of path) {
		if (typeof current !== "object" || current === null) {
			return undefined;
		}

		current = Reflect.get(current, key);
	}

	return current;
}

function firstIssueMessage(error: z.ZodError, raw?: unknown): string {
	const issue = error.issues[0];
	if (issue === undefined) {
		return "unknown schema error";
	}

	const field = issue.path.join(".") || "(root)";
	if (raw === undefined) {
		return `${field}: ${issue.message}`;
	}

	const value = valueAtPath(raw, issue.path);
	const rendered = value === undefined ? "" : ` (${JSON.stringify(value) ?? String(value)})`;
	return `${field}${rendered}: ${issue.message}`;
}

function parseQueueManifest(raw: unknown, path: string, includeValue = false): QueueManifest {
	const parsed = queueManifestSchema.safeParse(raw);
	if (!parsed.success) {
		throw new Error(
			`Queue manifest at ${path} is invalid: ${firstIssueMessage(parsed.error, includeValue ? raw : undefined)}`,
		);
	}

	const duplicates = duplicateSequenceNames(parsed.data.sequences);
	if (duplicates.length > 0) {
		throw new Error(
			`Queue manifest at ${path} repeats batch name(s): ${duplicates.join(", ")}. A batch name is an integration; fold the duplicates into one batch.`,
		);
	}

	return parsed.data;
}

/** Names a batch waits on that no batch produces; the drift `queue check` reports. */
export function unknownGateTargets(
	manifest: QueueManifest,
): Array<{ name: string; target: string }> {
	const produced = new Set(manifest.sequences.map((sequence) => sequence.name));
	const unknown: Array<{ name: string; target: string }> = [];
	for (const sequence of manifest.sequences) {
		const target = sequence.after;
		if (target !== undefined && target !== "" && !produced.has(target)) {
			unknown.push({ name: sequence.name, target });
		}
	}

	return unknown;
}

/**
 * Reads the queue manifest, returning an empty manifest when the file does not exist yet.
 *
 * @remarks
 *   A v1 file is read through {@link migrateQueueManifest}, the same translation `queue migrate`
 *   writes with — a read never writes, so `updatedAt` in the returned object is regenerated and the
 *   file is untouched until `queue migrate --apply`. Reading it tolerantly is not optional in
 *   practice: the manifest resolves against the primary checkout, so a worktree built before the
 *   migration reads the shared file with its older code, and refusing it would make `queue list`
 *   and `queue check` fail in exactly the worktrees most in need of them. A v1 batch with no
 *   integration name cannot be translated without guessing, so it is refused by name with the
 *   `--assign` instruction. A v2 file is the shape that still carried the `gated[]`/`human[]`
 *   buckets, removed in v3. One whose buckets are empty carries no information v3 lacks, so it
 *   reads as v3 and is rewritten without them on the next write — that is the upgrade path for a
 *   repository like this one. One whose buckets hold entries is refused by name rather than
 *   silently stripped: those issues have nowhere to go automatically, and guessing a batch for them
 *   is exactly the kind of placement the queue exists to make explicit.
 * @param path - Explicit manifest path; defaults to the configured `queue.file`.
 * @throws {Error} When the file exists but is unreadable, fails schema validation, repeats a batch
 *   name, or carries v2 parked entries.
 */
export function readQueueManifest(path: string = queueManifestPath()): QueueManifest {
	if (!existsSync(path)) {
		return emptyQueueManifest();
	}

	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(path, "utf-8")) as unknown;
	} catch (err) {
		throw new Error(`Queue manifest at ${path} is not valid JSON: ${String(err)}`);
	}

	const version =
		raw !== null && typeof raw === "object" && "version" in raw
			? (raw as { version: unknown }).version
			: undefined;
	if (version === 1) {
		return readVersionOneManifest(raw, path);
	}

	if (version === 2) {
		return readVersionTwoManifest(raw, path);
	}

	return parseQueueManifest(raw, path);
}

/** A v2 entry, which only matters here so a refusal can name the issue it could not place. */
const parkedEntrySchema = z.object({ issue: z.string() });

const versionTwoParkedSchema = z.object({
	gated: z.array(parkedEntrySchema).default([]),
	human: z.array(parkedEntrySchema).default([]),
});

/**
 * Reads a v2 manifest, which may still carry the `gated[]`/`human[]` buckets v3 removed.
 *
 * @param raw - The parsed v2 file.
 * @param path - The file's path, for the error message.
 * @returns The v3 equivalent, with the buckets dropped.
 * @throws {Error} When either bucket holds an entry, or the remaining manifest is not valid v3.
 */
function readVersionTwoManifest(raw: unknown, path: string): QueueManifest {
	const parked = versionTwoParkedSchema.safeParse(raw);
	const parkedIssues = parked.success
		? [...parked.data.gated, ...parked.data.human].map((entry) => `#${entry.issue}`)
		: [];
	if (parkedIssues.length > 0) {
		throw new Error(
			`Queue manifest at ${path} is version 2 and parks ${parkedIssues.join(", ")} in its \`gated\`/\`human\` buckets, which version ${String(queueManifestVersion)} removed. Blocked-by edges and the \`ready-for-human\` label now carry that state on GitHub: clear the blockers or the label, then place each issue with \`pnpm sandcastle queue add --issue <n> --sequence <batch>\`.`,
		);
	}

	const { version: _version, ...rest } = raw as Record<string, unknown>;
	return parseQueueManifest({ ...rest, version: queueManifestVersion }, path);
}

/**
 * Translates a v1 manifest on read, refusing one that cannot be translated unambiguously.
 *
 * @param raw - The parsed v1 file.
 * @param path - The file's path, for the error message.
 * @returns The v2 equivalent.
 * @throws {Error} When a batch has no integration name or the translation is not valid v2.
 */
function readVersionOneManifest(raw: unknown, path: string): QueueManifest {
	const migrated = migrateQueueManifest(raw);
	if (migrated.unmapped.length > 0) {
		throw new Error(
			`Queue manifest at ${path} is version 1 and batch(es) ${migrated.unmapped.join(", ")} have no integration name; run \`pnpm sandcastle queue migrate --apply --assign <old>=<name>\` to name them.`,
		);
	}

	const duplicates = duplicateSequenceNames(migrated.manifest.sequences);
	if (duplicates.length > 0) {
		throw new Error(
			`Queue manifest at ${path} repeats batch name(s): ${duplicates.join(", ")}. A batch name is an integration; fold the duplicates into one batch.`,
		);
	}

	return migrated.manifest;
}

/** Writes the manifest, stamping `updatedAt` with the current time. */
export function writeQueueManifest(
	manifest: QueueManifest,
	path: string = queueManifestPath(),
): void {
	const stamped: QueueManifest = { ...manifest, updatedAt: new Date().toISOString() };
	const validated = parseQueueManifest(stamped, path, true);
	mkdirSync(dirname(path), { recursive: true });
	/*
	 * Write-then-rename: a concurrent `queue list` must never read a half-written manifest, and a
	 * crash between the two calls leaves the previous manifest intact instead of a truncated one.
	 */
	const temporary = `${path}.tmp-${String(process.pid)}`;
	writeFileSync(temporary, `${JSON.stringify(validated, null, "\t")}\n`, "utf-8");
	renameSync(temporary, path);
}

/** Every issue number referenced anywhere in the manifest. */
export function referencedIssues(manifest: QueueManifest): ReadonlySet<string> {
	const numbers = new Set<string>();
	for (const sequence of manifest.sequences) {
		for (const issue of sequence.issues) {
			numbers.add(issue);
		}
	}

	for (const rule of manifest.serialized) {
		for (const issue of rule.issues) {
			numbers.add(issue);
		}
	}

	return numbers;
}

export interface QueuePlacement {
	index: number;
	kind: "sequence";
	name: string;
}

/** Locates an issue's placement in the manifest, or `undefined` when unplaced. */
export function locateIssue(manifest: QueueManifest, issue: string): undefined | QueuePlacement {
	for (const sequence of manifest.sequences) {
		const index = sequence.issues.indexOf(issue);
		if (index !== -1) {
			return { index, kind: "sequence", name: sequence.name };
		}
	}

	return undefined;
}

/** Human-readable placement description used in CLI messages. */
export function describePlacement(placement: QueuePlacement): string {
	return `batch "${placement.name}" (position ${placement.index + 1})`;
}
