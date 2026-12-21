/*
 * Queue bootstrap: a pure proposal for placing a repository's ready backlog.
 *
 * A repository that has never had a manifest cannot satisfy `queue check` — every open
 * `ready-for-agent` issue counts as drift — and a review has no batch to register follow-ups into.
 * The proposal groups the backlog by the conventional scope in each title (the same scope
 * vocabulary the issue tracker uses), leaves `wayfinder:*` tickets alone, and places a blocked issue
 * behind the member that blocks it when that member already has a batch.
 *
 * A blocked issue needs no stored gate: its `blocked-by` edge is the gate, and position inside a
 * batch satisfies an edge whose blocker is an earlier member. So the proposal places it at the tail
 * of the one batch that owns its blockers, and leaves it unplaced — reported, not hidden — when its
 * blockers disagree about which batch that is.
 */

import type { LiveQueueState } from "./live.js";
import type { QueueManifest, QueueSequence } from "./manifest.js";
import { addToSequence } from "./mutations.js";

export interface BootstrapParams {
	live: LiveQueueState;
	manifest: QueueManifest;
	/** Notes stamped onto every proposed sequence. */
	notes?: string;
}

/** A blocked issue the proposal can place, and the batch that owns its blockers. */
export interface BootstrapPlacement {
	/** Open blockers that put the issue behind `sequence`'s tail. */
	blockers: Array<string>;
	issue: string;
	sequence: string;
}

/** A blocked issue the proposal cannot place, and the reason in the operator's words. */
export interface BootstrapDeferral {
	issue: string;
	reason: string;
}

export interface BootstrapProposal {
	/** Blocked issues left unplaced, with the reason; they read as neither drift nor takeable. */
	deferrals: Array<BootstrapDeferral>;
	/** Blocked issues placed at the tail of the batch owning their blockers. */
	placements: Array<BootstrapPlacement>;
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
	const slug = scope
		.trim()
		.toLowerCase()
		.replaceAll(/[^a-z0-9._-]+/gu, "-")
		.replace(/^[^a-z0-9]+/u, "")
		.replace(/-{2,}/gu, "-")
		.replace(/[-._]+$/u, "");
	const base = slug === "" ? "unscoped" : slug;
	return base.endsWith(workSuffix) ? base : `${base}${workSuffix}`;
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
 * - @returns Sequences per conventional scope, plus the blocked issues those sequences can absorb.
 * - @remarks Pure and deterministic: ordering is by scope name, then issue number, so the proposal is
 *   stable enough to diff. Scopes that already have a sequence are skipped rather than merged.
 *   `wayfinder:*` tickets are skipped outright — a decision session is not an agent run and never a
 *   batch member. A blocked issue joins the batch its blockers resolve to; blockers that resolve to
 *   different batches, or to no batch at all, defer it with a reason.
 */
export function proposeBootstrap(params: BootstrapParams): BootstrapProposal {
	const placed = placedIssues(params.manifest);
	const existing = new Set(params.manifest.sequences.map((sequence) => sequence.name));
	const byScope = new Map<string, Array<string>>();

	const candidates: Array<string> = [];
	for (const ready of params.live.readyIssues) {
		if (placed.has(ready.number)) {
			continue;
		}

		const issue = params.live.issues.get(ready.number);
		if (issue?.wayfinder === true) {
			continue;
		}

		if ((issue?.openBlockers ?? []).length > 0) {
			candidates.push(ready.number);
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

	/*
	 * Scope placement is settled before blockers are resolved, so a blocker can resolve to a batch
	 * this same proposal is creating.
	 */
	const batchOf = new Map<string, string>();
	for (const sequence of params.manifest.sequences) {
		for (const issue of sequence.issues) {
			batchOf.set(issue, sequence.name);
		}
	}

	for (const sequence of sequences) {
		for (const issue of sequence.issues) {
			batchOf.set(issue, sequence.name);
		}
	}

	const candidateSet = new Set(candidates);
	const resolving = new Set<string>();
	const deferred = new Map<string, string>();
	const placements: Array<BootstrapPlacement> = [];
	const settle = new Map<string, string>();

	/**
	 * Settles a blocked issue's batch: the single batch every open blocker resolves to.
	 *
	 * @remarks
	 *   Post-order, so a blocker that is itself a candidate settles — and is appended to its batch
	 *   — before the issue it blocks. `undefined` means "no single batch", and the reason says
	 *   which case it was.
	 */
	const resolve = (issue: string): { batch?: string; reason?: string } => {
		const known = batchOf.get(issue);
		if (known !== undefined) {
			return { batch: known };
		}

		if (!candidateSet.has(issue)) {
			return {
				reason: `#${issue} blocks it but has no batch of its own — place or unblock #${issue} first`,
			};
		}

		const already = deferred.get(issue);
		if (already !== undefined) {
			return { reason: already };
		}

		const settled = settle.get(issue);
		if (settled !== undefined) {
			return { batch: settled };
		}

		/* A blocked-by cycle can never be placed by ordering, so it defers rather than recursing. */
		if (resolving.has(issue)) {
			return { reason: "it is part of a blocked-by cycle" };
		}

		resolving.add(issue);
		const blockers = params.live.issues.get(issue)?.openBlockers ?? [];
		const batches = new Set<string>();
		let reason: string | undefined;
		for (const blocker of blockers) {
			const resolved = resolve(blocker);
			if (resolved.batch === undefined) {
				const { reason: blocked } = resolved;
				reason = blocked;
				break;
			}

			batches.add(resolved.batch);
		}

		resolving.delete(issue);
		if (reason !== undefined) {
			deferred.set(issue, reason);
			return { reason };
		}

		if (batches.size !== 1) {
			const named = [...batches]
				.sort()
				.map((batch) => `"${batch}"`)
				.join(", ");
			const blockerReason = `its blockers span ${named} — position cannot satisfy an edge across batches`;
			deferred.set(issue, blockerReason);
			return { reason: blockerReason };
		}

		const [batch] = [...batches];
		if (batch === undefined) {
			return { reason: "it has no open blocker" };
		}

		batchOf.set(issue, batch);
		settle.set(issue, batch);
		placements.push({ blockers: [...blockers], issue, sequence: batch });
		return { batch };
	};

	const deferrals: Array<BootstrapDeferral> = [];
	for (const issue of candidates) {
		const resolved = resolve(issue);
		if (resolved.batch === undefined) {
			deferrals.push({
				issue,
				reason: resolved.reason ?? "its blockers have no single batch",
			});
		}
	}

	return { deferrals, placements, sequences };
}

/**
 * Merges a proposal into the manifest — the write behind `queue bootstrap --apply`.
 *
 * @remarks
 *   Sequences are added first so a placement can name one this same proposal created, and
 *   placements arrive blocker-first, so each append lands behind the member that justifies it.
 */
export function applyBootstrap(
	manifest: QueueManifest,
	proposal: BootstrapProposal,
): QueueManifest {
	let next: QueueManifest = {
		...manifest,
		sequences: [...manifest.sequences, ...proposal.sequences],
	};

	for (const placement of proposal.placements) {
		next = addToSequence(next, { issue: placement.issue, sequence: placement.sequence });
	}

	return next;
}
