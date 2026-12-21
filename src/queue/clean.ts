/*
 * `queue clean`: prune the disposable half of the runner's state.
 *
 * Issue and integration worktrees accumulate forever: nothing else in the command group removes
 * `.sandcastle/worktrees/sandcastle-issue-<n>`, and `queue prune` / `queue land --finish` only touch
 * the manifest. This is the one place that answers "what is safe to delete?", and it answers from live
 * GitHub state plus the queue manifest rather than from file timestamps.
 *
 * Two invariants make deletion safe:
 * - A branch is the durable artifact and a worktree is disposable, so a member whose review is
 *   APPROVED is skipped on a re-fire even with its worktree gone (`sequential.ts` restores it). Only
 *   `--drop-branch` gives that up.
 * - An issue that is still open and unapproved may yet run, so its worktree is kept and reported
 *   instead of removed. Cleaning is never a way to cancel work by accident.
 */

import { resolve as pathResolve } from "node:path";

import type { CliOptions } from "../cli.js";
import {
	assertGroupCheckpoints,
	type GroupLedger,
	readGroup,
	writeGroup,
} from "../execution/ledger.js";
import { gitTry, issueBranch, type RegisteredWorktree } from "../git.js";
import { integrationWorktreePath, readIntegrationManifest } from "../integration/manifest.js";
import { publishReviewedBackup } from "../reviewedBackup.js";
import { worktreePathForBranch } from "../runtime.js";
import { isIssueApproved, isIssueComplete } from "../state.js";
import { pushThenRemoveWorktree, removeWorktree } from "../worktree.js";
import { loadQueueState, type QueueContext, worktreeBlocked } from "./context.js";
import type { LiveQueueState } from "./live.js";
import { locateIssue, type QueueManifest } from "./manifest.js";

/** One issue worktree selected for removal. */
export interface IssueWorktreeCandidate {
	batch: string | undefined;
	issue: string;
	path: string;
	/** Why it was selected, e.g. "closed" or "review APPROVED". */
	reason: string;
	/** Shared execution group; selected once, never once per member. */
	group?: GroupLedger;
}

/** One integration worktree selected for removal. */
export interface IntegrationCandidate {
	name: string;
	path: string;
	reason: string;
	/** `--reset` asked for the branch and manifest to go too, not just the worktree. */
	reset: boolean;
}

/** One worktree deliberately kept, with why. */
export interface KeptWorktree {
	path: string;
	reason: string;
}

/** What `queue clean` would do, or did. */
export interface CleanPlan {
	integrations: Array<IntegrationCandidate>;
	issueWorktrees: Array<IssueWorktreeCandidate>;
	kept: Array<KeptWorktree>;
}

/** Which selections the invocation asked for. */
export interface CleanSelections {
	all: boolean;
	/** Restrict issue-worktree selection to this batch's members. */
	batch?: string;
	closed: boolean;
	dropBranch: boolean;
	integrations: boolean;
	landed: boolean;
	/** Sweep worktree registrations whose worktree directory is already gone. */
	pruneGit: boolean;
	/** Back up each selected branch to `origin` before its worktree is removed. */
	pushAndDelete: boolean;
	reset: boolean;
	stale: boolean;
}

/** Terminal integration statuses: nothing more will be composed, so the worktree is disposable. */
const terminalIntegrationStatuses: ReadonlySet<string> = new Set([
	"aborted",
	"ready-for-human-merge",
]);

/**
 * - Whether two paths name the same worktree.
 * - @param left - First path, e.g. from `worktreePathForBranch`.
 * - @param right - Second path, e.g. as `git worktree list` printed it.
 * - @returns True when both resolve to the same directory.
 * - @remarks Git prints `D:/a/b` and node prints `D:\a\b` on Windows, so a raw string comparison
 *   would keep every worktree and make cleaning a silent no-op.
 */
function samePath(left: string, right: string): boolean {
	const a = pathResolve(left);
	const b = pathResolve(right);
	return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** The issue number of a `sandcastle/issue-<n>` branch, or `undefined` for anything else. */
function issueOfWorktree(branch: string | undefined): string | undefined {
	if (branch === undefined) {
		return undefined;
	}

	return /^sandcastle\/issue-(\d+)$/u.exec(branch)?.[1];
}

/** Why a member's worktree is safe to remove, or `undefined` when it must be kept. */
function removalReason({
	closed,
	landed,
	selections,
	stale,
}: {
	closed: boolean;
	landed: boolean;
	selections: CleanSelections;
	stale: boolean;
}): string | undefined {
	if (selections.closed && closed) {
		return "closed";
	}

	if (selections.landed && landed) {
		return "review APPROVED";
	}

	if (selections.stale && stale) {
		return "not in the queue manifest";
	}

	return undefined;
}

/**
 * - Selects issue worktrees that are safe to remove.
 * - @param params - Live GitHub state, the queue manifest, registered worktrees, and selections.
 * - @returns The candidates to remove plus everything kept and why.
 * - @remarks Only `sandcastle/issue-<n>` branches whose registered path is this repository's own
 *   worktree path are considered, so a hand-made worktree is never a candidate. An issue that is
 *   still open and not approved is kept: it may yet run. `selections.batch` narrows the candidates
 *   to one batch's members, which is how a batch is cleaned right after it is composed.
 *
 *   `isComplete` and `isApproved` are the reader seams for the landed test, mirroring
 *   `selectIntegrations`' `readManifest`: the defaults read this checkout's phase state, so a caller
 *   that only wants the selection arithmetic can supply its own and stay off the disk.
 */
export function selectIssueWorktrees({
	isComplete = isIssueComplete,
	live,
	manifest,
	isApproved = isIssueApproved,
	readGroup: readGroupOf = readGroup,
	selections,
	worktrees,
}: {
	isApproved?: (issue: string) => boolean;
	isComplete?: (issue: string) => boolean;
	live: LiveQueueState;
	manifest: QueueManifest;
	readGroup?: (id: string) => undefined | GroupLedger;
	selections: CleanSelections;
	worktrees: ReadonlyArray<RegisteredWorktree>;
}): { kept: Array<KeptWorktree>; remove: Array<IssueWorktreeCandidate> } {
	const remove: Array<IssueWorktreeCandidate> = [];
	const kept: Array<KeptWorktree> = [];
	const { batch } = selections;

	for (const worktree of worktrees) {
		const groupId = /^sandcastle\/group-(.+)$/u.exec(worktree.branch ?? "")?.[1];
		if (groupId !== undefined) {
			const group = readGroupOf(groupId);
			if (!group || !samePath(worktreePathForBranch(group.branch), worktree.path)) {
				kept.push({ path: worktree.path, reason: "not a registered execution group path" });
				continue;
			}
			if (batch !== undefined && batch !== group.batch) {
				continue;
			}
			const members = group.selection?.issues ?? [];
			const ready =
				group.status === "published" &&
				members.length > 0 &&
				members.every((member) => isComplete(member) && isApproved(member));
			const reason = ready
				? removalReason({
						closed: members.every(
							(member) => live.issues.get(member)?.state === "CLOSED",
						),
						landed: true,
						selections,
						stale: members.every(
							(member) => locateIssue(manifest, member) === undefined,
						),
					})
				: undefined;
			if (!reason || selections.dropBranch) {
				kept.push({
					path: worktree.path,
					reason: selections.dropBranch
						? "group compatibility refs must be retained"
						: "execution group is unfinished or not approved",
				});
			} else {
				remove.push({
					batch: group.batch,
					issue: members[0]!,
					path: worktree.path,
					reason,
					group,
				});
			}
			continue;
		}
		const issue = issueOfWorktree(worktree.branch);
		if (issue === undefined) {
			continue;
		}

		// Never the primary checkout, never a foreign path: only this repo's worktree directory.
		if (!samePath(worktreePathForBranch(worktree.branch ?? ""), worktree.path)) {
			kept.push({ path: worktree.path, reason: "not a runner-managed worktree path" });
			continue;
		}

		const state = live.issues.get(issue);
		const placement = locateIssue(manifest, issue);
		if (batch !== undefined && (placement?.kind !== "sequence" || placement.name !== batch)) {
			kept.push({ path: worktree.path, reason: `not in batch "${batch}"` });
			continue;
		}

		const reason = removalReason({
			closed: state?.state === "CLOSED",
			landed: isComplete(issue) && isApproved(issue),
			selections,
			stale: placement === undefined && state === undefined,
		});
		if (reason === undefined) {
			kept.push({ path: worktree.path, reason: "still open and not approved" });
			continue;
		}

		remove.push({
			batch: placement?.kind === "sequence" ? placement.name : undefined,
			issue,
			path: worktree.path,
			reason,
		});
	}

	return { kept, remove };
}

/**
 * - Selects integration worktrees whose composition is finished with.
 * - @param params - Integration names present on disk, selections, and the manifest reader seam.
 * - @returns The candidates to remove plus everything kept and why.
 * - @remarks Only terminal statuses are candidates: a composition still in flight is resumable, so
 *   removing its worktree would destroy work rather than tidy it.
 */
export function selectIntegrations(params: {
	names: ReadonlyArray<string>;
	readManifest?: (name: string) => undefined | { status: string };
	selections: CleanSelections;
}): { kept: Array<KeptWorktree>; remove: Array<IntegrationCandidate> } {
	const read = params.readManifest ?? ((name: string) => readIntegrationManifest(name));
	const remove: Array<IntegrationCandidate> = [];
	const kept: Array<KeptWorktree> = [];
	if (!params.selections.integrations) {
		return { kept, remove };
	}

	for (const name of params.names) {
		const manifest = read(name);
		if (manifest === undefined) {
			kept.push({ path: name, reason: "no integration manifest" });
			continue;
		}

		const path = integrationWorktreePath(name);
		if (!terminalIntegrationStatuses.has(manifest.status)) {
			kept.push({ path, reason: `composition is ${manifest.status}` });
			continue;
		}

		remove.push({
			name,
			path,
			reason: `composition is ${manifest.status}`,
			reset: params.selections.reset,
		});
	}

	return { kept, remove };
}

/** Collaborators the removal path reads; `runQueueClean` supplies them from the context. */
export interface CleanRemovalCollaborators {
	assertGroupCheckpoints(group: GroupLedger, phase: "implement" | "review"): string;
	gitTry(args: ReadonlyArray<string>): undefined | string;
	isIssueApproved(issue: string): boolean;
	isIssueComplete(issue: string): boolean;
	publishReviewedBackup(
		reviewedHead: string,
		branch: string,
		members: ReadonlyArray<string>,
	): void;
	pushThenRemoveWorktree(branch: string, path: string): void;
	readGroup(id: string): undefined | GroupLedger;
	removeWorktree(path: string): void;
	worktreeBlocked(path: string, force: boolean): undefined | string;
	writeGroup(group: GroupLedger): void;
}

const defaultCleanRemovalCollaborators: CleanRemovalCollaborators = {
	assertGroupCheckpoints,
	gitTry: (args) => gitTry([...args]),
	isIssueApproved,
	isIssueComplete,
	publishReviewedBackup,
	pushThenRemoveWorktree,
	readGroup,
	removeWorktree: (path) => {
		removeWorktree(path, { force: true });
	},
	worktreeBlocked,
	writeGroup,
};

/** Adapts the context to the removal helper, keeping the always-force removal contract. */
function cleanRemovalCollaborators(context: QueueContext): CleanRemovalCollaborators {
	return {
		assertGroupCheckpoints: (group, phase) => context.assertGroupCheckpoints(group, phase),
		gitTry: (args) => context.gitTry(args),
		isIssueApproved: (issue) => context.isIssueApproved(issue),
		isIssueComplete: (issue) => context.isIssueComplete(issue),
		publishReviewedBackup: (head, branch, members) =>
			context.publishReviewedBackup(head, branch, members),
		pushThenRemoveWorktree: (branch, path) => context.pushThenRemoveWorktree(branch, path),
		readGroup: (id) => context.readGroup(id),
		removeWorktree: (path) => {
			context.removeWorktree(path, { force: true });
		},
		worktreeBlocked: (path, force) => context.worktreeBlocked(path, force),
		writeGroup: (group) => context.writeGroup(group),
	};
}

/**
 * Removes one issue worktree, returning the line to report.
 *
 * @remarks
 *   With `--push-and-delete` the branch is pushed _before_ anything is removed: the whole point is
 *   that the work outlives the worktree, so a failed push must leave the worktree in place. Only
 *   issue branches are pushed here; an integration branch is pushed by `queue land --create-pr`,
 *   and the CLI refuses the flag alongside `--integration-worktrees`. Exported only so the
 *   push-before-remove ordering can be pinned by a test; `runQueueClean` is the sole production
 *   caller.
 * @internal
 */
export function removeIssueWorktree(
	options: CliOptions,
	candidate: IssueWorktreeCandidate,
	selections: CleanSelections,
	collaborators: CleanRemovalCollaborators = defaultCleanRemovalCollaborators,
): string {
	const blocked = collaborators.worktreeBlocked(
		candidate.path,
		candidate.group ? false : options.force === true,
	);
	if (blocked !== undefined) {
		return candidate.group
			? `  ⏭ Kept execution group ${candidate.group.id}: ${blocked}; resolve the shared worktree before cleanup.`
			: `  ⏭ Kept #${candidate.issue}: ${blocked}; pass --force to remove it anyway.`;
	}

	if (candidate.group) {
		const group = collaborators.readGroup(candidate.group.id);
		if (!group || group.status !== "published") {
			throw new Error("Group review changed; refusing cleanup");
		}
		const reviewedHead = collaborators.assertGroupCheckpoints(group, "review");
		if (reviewedHead !== group.reviewHead) {
			throw new Error("Group review changed; refusing cleanup");
		}
		const members = group.selection!.issues;
		if (
			!members.every(
				(member) =>
					collaborators.isIssueComplete(member) && collaborators.isIssueApproved(member),
			)
		) {
			throw new Error("Group member approval changed; refusing cleanup");
		}
		if (selections.pushAndDelete) {
			collaborators.publishReviewedBackup(reviewedHead, group.branch, members);
		}
		collaborators.removeWorktree(candidate.path);
		group.cleanupPending = false;
		group.status = "cleaned";
		collaborators.writeGroup(group);
		return `  ⌫ Removed execution group ${group.id} worktree once (${candidate.reason})`;
	}
	const branch = issueBranch(candidate.issue);
	let pushed = "";
	if (selections.pushAndDelete) {
		// The shared helper owns the push-before-remove order; a failed push throws, so nothing goes.
		collaborators.pushThenRemoveWorktree(branch, candidate.path);
		pushed = ` and pushed ${branch}`;
	} else {
		collaborators.removeWorktree(candidate.path);
	}

	const dropped =
		selections.dropBranch && collaborators.gitTry(["branch", "-D", branch]) !== undefined
			? ` and branch ${branch}`
			: "";
	return `  ⌫ Removed #${candidate.issue} worktree (${candidate.reason})${pushed}${dropped}`;
}

/**
 * - Runs `queue clean`: reports, then removes, the worktrees the selections allow.
 * - @param options - Parsed CLI options; `--dry-run` reports without removing anything.
 * - @param context - The injected state, worktree, integration, and output collaborators.
 * - @remarks Read-only under `--dry-run`, and never removes a worktree that is dirty, mid-merge, or
 *   still needed. Manifest writes go through the context's transaction, so `queue.commit` still
 *   applies.
 */
export function runQueueClean(options: CliOptions, context: QueueContext): void {
	const selections: CleanSelections = {
		all: options.cleanAll === true,
		batch: options.cleanBatch,
		closed: options.queueClosed === true || options.cleanAll === true,
		dropBranch: options.cleanDropBranch === true,
		integrations: options.cleanIntegrations === true || options.cleanAll === true,
		landed: options.cleanLanded === true || options.cleanAll === true,
		pruneGit: options.cleanPruneGit === true,
		pushAndDelete: options.pushAndDelete === true,
		reset: options.cleanReset === true,
		stale: options.cleanStale === true || options.cleanAll === true,
	};

	const { live, manifest } = loadQueueState(context);
	assertBatchExists(manifest, selections.batch);
	const worktrees = context.registeredWorktrees();

	const issue = selectIssueWorktrees({
		isApproved: context.isIssueApproved,
		isComplete: context.isIssueComplete,
		live,
		manifest,
		readGroup: context.readGroup,
		selections,
		worktrees,
	});
	const integrations = selections.integrations
		? selectIntegrations({
				names: context.integrationNames(),
				readManifest: context.readIntegration,
				selections,
			})
		: { kept: [], remove: [] };

	const plan: CleanPlan = {
		integrations: integrations.remove,
		issueWorktrees: issue.remove,
		kept: [...issue.kept, ...integrations.kept],
	};

	if (options.jsonOut) {
		context.output.json(plan);
	} else {
		context.output.line(
			`  Plan: ${String(plan.issueWorktrees.length)} issue worktree(s), ${String(plan.integrations.length)} integration(s)`,
		);
		for (const candidate of plan.issueWorktrees) {
			context.output.line(
				`    ⌫ #${candidate.issue} (${candidate.reason}) — ${candidate.path}`,
			);
		}

		for (const candidate of plan.integrations) {
			context.output.line(`    ⌫ ${candidate.name} (${candidate.reason})`);
		}

		for (const entry of plan.kept) {
			context.output.line(`    ⏭ kept ${entry.path}: ${entry.reason}`);
		}

		if (selections.batch !== undefined) {
			context.output.line(`  (--batch ${selections.batch}: only that batch's members)`);
		}

		if (selections.pushAndDelete) {
			context.output.line(
				"  (--push-and-delete: managed refs are backed up to origin before their worktree goes)",
			);
		}

		if (selections.pruneGit) {
			context.output.line(
				"  (--prune-git: worktree registrations whose directory is already gone are swept)",
			);
		}
	}

	if (options.dryRun) {
		context.output.line("  (dry run — nothing removed)");
		return;
	}

	const removal = cleanRemovalCollaborators(context);
	for (const candidate of plan.issueWorktrees) {
		context.output.line(removeIssueWorktree(options, candidate, selections, removal));
	}

	for (const candidate of plan.integrations) {
		if (candidate.reset) {
			context.resetIntegration(candidate.name);
			context.output.line(
				`  ⌫ Reset integration ${candidate.name} (worktree, branch, manifest)`,
			);
		} else {
			const blocked = context.worktreeBlocked(candidate.path, options.force === true);
			if (blocked === undefined) {
				context.removeWorktree(candidate.path, { force: true });
				context.output.line(`  ⌫ Removed the ${candidate.name} integration worktree`);
			} else {
				context.output.line(
					`  ⏭ Kept ${candidate.name}: ${blocked}; pass --force to remove it anyway.`,
				);
			}
		}
	}

	if (selections.pruneGit) {
		const swept = context.pruneWorktreeRegistrations();
		context.output.line(
			swept.length === 0
				? "  ✓ No orphaned worktree registrations."
				: `  ✓ Swept ${String(swept.length)} orphaned worktree registration(s): ${swept.join(", ")}`,
		);
	}

	context.output.line(
		`  ✓ Cleaned ${String(plan.issueWorktrees.length + plan.integrations.length)} worktree(s).`,
	);
}

/**
 * - Refuses a `--batch` that names no sequence.
 * - @param manifest - Queue manifest.
 * - @param batch - Batch name the invocation asked for, if any.
 * - @remarks Cleaning nothing because a name was mistyped reads exactly like cleaning everything that
 *   happened to be ineligible, so the two must not be confused.
 */
function assertBatchExists(manifest: QueueManifest, batch: string | undefined): void {
	if (batch === undefined || batch === "") {
		return;
	}

	if (!manifest.sequences.some((sequence) => sequence.name === batch)) {
		throw new Error(
			`No batch named "${batch}" in the queue manifest; \`pnpm sandcastle queue list\` shows the batches.`,
		);
	}
}
