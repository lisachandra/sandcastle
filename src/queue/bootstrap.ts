/*
 * Queue bootstrap: a pure proposal for placing a repository's ready backlog.
 *
 * A repository that has never had a manifest cannot satisfy `queue check` — every open
 * `ready-for-agent` issue counts as drift — and a review has no batch to register follow-ups into.
 * The proposal groups the backlog by the conventional scope in each title (the same scope vocabulary
 * the issue tracker uses) and leaves `wayfinder:*` tickets alone.
 *
 * A blocked issue is left alone as well. Its `blocked-by` edge is the gate, and an open blocker is a
 * wait rather than missing placement, so the queue neither places nor reports it. When the last
 * blocker closes the issue becomes ordinary unplaced backlog and the next bootstrap picks it up.
 */

import type { LiveQueueState } from "./live.js";
import type { QueueManifest, QueueSequence } from "./manifest.js";

export interface BootstrapParams {
	live: LiveQueueState;
	manifest: QueueManifest;
	/** Notes stamped onto every proposed sequence. */
	notes?: string;
}

export interface BootstrapProposal {
	sequences: Array<QueueSequence>;
}

const scopePattern = /^[a-z]+\(([^)]+)\):/u;

/** Suffix every bootstrap-proposed batch name carries. */
const workSuffix = "-work";

/**
 * - Conventional-commit scope of an issue title.
 * - @param title - Issue title, e.g. `feat(sandcastle): add the queue command group`.
 * - @returns The scope (`sandcastle`), or `unscoped` when the title carries none.
 */
export function scopeOf(title: string): string {
	const match = scopePattern.exec(title.trim().toLowerCase());
	return match?.[1] ?? "unscoped";
}

/**
 * - Integration name a scope's batch gets by default.
 * - @param scope - Conventional-commit scope, as returned by {@link scopeOf}.
 * - @returns The scope plus `-work`, e.g. `vfx-mounts-work`.
 * - @remarks A batch name IS an integration name, so it has to read as one:
 *   `sandcastle/integration/<name>`. The suffix keeps batch names from colliding with the branch
 *   names of the issues inside them.
 */
export function batchNameForScope(scope: string): string {
	return scope.endsWith(workSuffix) ? scope : `${scope}${workSuffix}`;
}

function placedIssues(manifest: QueueManifest): ReadonlySet<string> {
	const numbers = new Set<string>();
	for (const sequence of manifest.sequences) {
		for (const issue of sequence.issues) {
			numbers.add(issue);
		}
	}

	return numbers;
}

/**
 * - Proposes queue placements for every unplaced open `ready-for-agent` issue.
 * - @param params - Live GitHub state and the current manifest.
 * - @returns Sequences per conventional scope.
 * - @remarks Pure and deterministic: ordering is by scope name, then issue number, so the proposal is
 *   stable enough to diff. Scopes that already have a sequence are skipped rather than merged.
 *   `wayfinder:*` tickets are skipped outright — a decision session is not an agent run and never a
 *   batch member. A blocked issue is skipped too: an open `blocked-by` edge is a wait, not missing
 *   placement, so neither this proposal nor `queue check` treats it as unplaced work.
 */
export function proposeBootstrap(params: BootstrapParams): BootstrapProposal {
	const placed = placedIssues(params.manifest);
	const existing = new Set(params.manifest.sequences.map((sequence) => sequence.name));
	const byScope = new Map<string, Array<string>>();

	for (const ready of params.live.readyIssues) {
		if (placed.has(ready.number)) {
			continue;
		}

		const issue = params.live.issues.get(ready.number);
		if (issue?.wayfinder === true) {
			continue;
		}

		if ((issue?.openBlockers ?? []).length > 0) {
			continue;
		}

		const name = batchNameForScope(scopeOf(ready.title));
		if (existing.has(name)) {
			continue;
		}

		const bucket = byScope.get(name) ?? [];
		bucket.push(ready.number);
		byScope.set(name, bucket);
	}

	const sequences: Array<QueueSequence> = [...byScope]
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([scope, issues]) => ({
			issues: [...issues].sort((left, right) => Number(left) - Number(right)),
			name: scope,
			notes: params.notes ?? "bootstrap proposal",
		}));

	return { sequences };
}

/** Merges a proposal into the manifest — the write behind `queue bootstrap --apply`. */
export function applyBootstrap(
	manifest: QueueManifest,
	proposal: BootstrapProposal,
): QueueManifest {
	return {
		...manifest,
		sequences: [...manifest.sequences, ...proposal.sequences],
	};
}
