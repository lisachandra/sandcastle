/*
 * Execution groups are runner state, not queue batches. Their immutable membership and base bind
 * resumable work to the exact ordered prefix the planner selected.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";

import { assertWithin } from "../containment.js";
import { branchTip, git, isAncestor, registeredWorktrees, resolveCommit } from "../git.js";
import { config, normalizedPath, stateRoot, worktreePathForBranch } from "../runtime.js";
import { assertCommitSigned, readCommitSigningPolicy } from "../signing.js";

import { retainedChangesSchema } from "./changes.js";

const issueSchema = z.string().regex(/^\d+$/u);
const idSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u);
/**
 * The planner's group selection: which ordered prefix runs together and why it stops there. The
 * design itself lives in each member's ordinary per-issue plan, never in the ledger.
 */
export const groupSelectionSchema = z.object({
	issues: z.array(issueSchema).min(1),
	boundary: z.string().min(1),
});
export type GroupSelection = z.infer<typeof groupSelectionSchema>;
const checkpointSchema = z.object({
	commit: z.string().regex(/^[a-f0-9]{40,64}$/u),
	evidence: z.string().min(1),
	at: z.string().min(1),
});
export const groupLedgerSchema = z.object({
	version: z.literal(1),
	id: idSchema,
	batch: idSchema,
	branch: z.string().min(1),
	base: z.object({ ref: z.string().min(1), commit: z.string().min(1) }),
	selection: groupSelectionSchema.optional(),
	candidates: z.array(issueSchema).min(1),
	phases: z.object({ design: z.boolean(), implement: z.boolean(), review: z.boolean() }),
	checkpoints: z.record(
		issueSchema,
		z.object({
			implement: checkpointSchema.optional(),
			review: checkpointSchema.optional(),
		}),
	),
	status: z.enum(["planning", "running", "reviewed", "published", "cleaned"]),
	reviewHead: z.string().optional(),
	/** The combined review's verdict; absent until a review completes or once a new one starts. */
	reviewVerdict: z.enum(["APPROVED", "BLOCKED"]).optional(),
	/**
	 * The last finished review a later commit invalidated. The replacement review starts from it
	 * and examines only what changed since, instead of re-reviewing the whole group.
	 */
	priorReview: z
		.object({ head: z.string().min(1), verdict: z.enum(["APPROVED", "BLOCKED"]) })
		.optional(),
	selections: z
		.object({
			design: z
				.object({
					agentBackend: z.enum(["zcode", "dirac"]),
					model: z.string(),
					effort: z.enum(["low", "medium", "high", "xhigh", "max"]),
				})
				.optional(),
			implement: z
				.object({
					agentBackend: z.enum(["zcode", "dirac"]),
					model: z.string(),
					effort: z.enum(["low", "medium", "high", "xhigh", "max"]),
				})
				.optional(),
			review: z
				.object({
					agentBackend: z.enum(["zcode", "dirac"]),
					model: z.string(),
					effort: z.enum(["low", "medium", "high", "xhigh", "max"]),
				})
				.optional(),
		})
		.optional(),
	cleanupPending: z.boolean().optional(),
	retainedChanges: retainedChangesSchema.optional(),
	setupDone: z.boolean(),
	setupError: z.string().optional(),
	lastError: z.string().optional(),
	createdAt: z.string(),
	updatedAt: z.string(),
});
export type GroupLedger = z.infer<typeof groupLedgerSchema>;

export function groupLedgerPath(id: string): string {
	idSchema.parse(id);
	const root = resolve(stateRoot, config.dir, "execution");
	return assertWithin(root, resolve(root, `${id}.json`), "execution group");
}

export function readGroup(id: string): GroupLedger | undefined {
	const file = groupLedgerPath(id);
	if (!existsSync(file)) {
		return undefined;
	}
	const group = groupLedgerSchema.parse(JSON.parse(readFileSync(file, "utf8")));
	if (group.id !== id || group.branch !== `sandcastle/group-${id}`) {
		throw new Error(`Execution group identity does not match ${id}`);
	}
	return group;
}

export function writeGroup(group: GroupLedger): void {
	group.updatedAt = new Date().toISOString();
	const file = groupLedgerPath(group.id);
	mkdirSync(dirname(file), { recursive: true });
	const staging = `${file}.${process.pid}.tmp`;
	writeFileSync(staging, `${JSON.stringify(groupLedgerSchema.parse(group), null, 2)}\n`);
	renameSync(staging, file);
}

export function validateGroupSelection(
	selection: GroupSelection,
	candidates: ReadonlyArray<string>,
	limits: { max: number; target: number },
): void {
	const selected = selection.issues;
	if (
		selected.length === 0 ||
		selected.length > limits.max ||
		selected.some((issue, i) => candidates[i] !== issue)
	) {
		throw new Error(
			"Group must select a nonempty contiguous pending prefix in manifest order, within the maximum",
		);
	}
	if (new Set(selected).size !== selected.length) {
		throw new Error("Duplicate group member");
	}
	if (
		selected.length < Math.min(limits.target, candidates.length) &&
		selection.boundary.trim().length < 20
	) {
		throw new Error(
			"A small execution group needs a concrete scope/dependency boundary explanation",
		);
	}
}

/** The internal checkpoint command validates membership, checkout ownership, and git ancestry. */
export function checkpointGroup(
	id: string,
	issue: string,
	phase: "implement" | "review",
	evidence: string,
	cwd: string,
): void {
	const group = readGroup(id);
	if (!group?.selection?.issues.includes(issue)) {
		throw new Error(`Issue #${issue} is not a selected member of execution group ${id}`);
	}
	if (group.status !== "running") {
		throw new Error("Only a running group can checkpoint");
	}
	const expected = normalizedPath(worktreePathForBranch(group.branch));
	if (
		normalizedPath(cwd) !== expected ||
		!registeredWorktrees().some(
			(worktree) =>
				normalizedPath(worktree.path) === expected && worktree.branch === group.branch,
		)
	) {
		throw new Error("Checkpoint must run in the registered execution group worktree");
	}
	if (git(["branch", "--show-current"], cwd) !== group.branch) {
		throw new Error("Checkpoint must run on the execution group's branch");
	}
	const preceding = group.selection.issues.slice(0, group.selection.issues.indexOf(issue));
	if (preceding.some((member) => !group.checkpoints[member]?.implement)) {
		throw new Error("Implementation checkpoints must follow the selected issue order");
	}
	if (phase === "review") {
		assertGroupCheckpoints(group, "implement");
	}
	const commit = resolveCommit("HEAD", cwd);
	assertCommitSigned("HEAD", readCommitSigningPolicy(cwd), cwd);
	if (!isAncestor(group.base.commit, commit)) {
		throw new Error("Checkpoint does not contain the group's base");
	}
	// Checkpoints bind committed HEAD; the runner reconciles remaining changes before
	// accepting the phase, publishing refs, or considering worktree cleanup.
	if (evidence.trim() === "") {
		throw new Error("Checkpoint requires acceptance and validation evidence");
	}
	const previous = group.checkpoints[issue] ?? {};
	if (phase === "review" && !previous.implement) {
		throw new Error("Review requires an implementation checkpoint");
	}
	if (previous.implement && !isAncestor(previous.implement.commit, commit)) {
		throw new Error("Checkpoint rewinds implementation");
	}
	group.checkpoints[issue] = {
		...previous,
		[phase]: { commit, evidence, at: new Date().toISOString() },
	};
	if (phase === "implement") {
		for (const checkpoint of Object.values(group.checkpoints)) {
			delete checkpoint.review;
		}
		voidGroupReview(group);
	}
	writeGroup(group);
}

/**
 * Invalidate a finished review without discarding it: the verdict and head move to `priorReview`,
 * so the next review covers only the commits made since.
 */
export function voidGroupReview(group: GroupLedger): void {
	if (group.reviewHead !== undefined && group.reviewVerdict !== undefined) {
		group.priorReview = { head: group.reviewHead, verdict: group.reviewVerdict };
	}
	group.phases.review = false;
	delete group.reviewHead;
	delete group.reviewVerdict;
}

export function assertGroupCheckpoints(group: GroupLedger, phase: "implement" | "review"): string {
	const head = branchTip(group.branch)?.commit;
	if (!head || !group.selection) {
		throw new Error("Group has no selected branch head");
	}
	for (const member of group.selection.issues) {
		const checkpoint = group.checkpoints[member]?.[phase];
		if (
			!checkpoint ||
			!isAncestor(checkpoint.commit, head) ||
			(phase === "review" && checkpoint.commit !== head)
		) {
			throw new Error(`#${member} lacks ${phase} evidence for the current group tree`);
		}
	}
	return head;
}

export function runCheckpointCommand(args: Array<string>, cwd: string): void {
	const values = new Map<string, string>();
	for (let i = 0; i < args.length; i += 2) {
		const key = args[i];
		const value = args[i + 1];
		if (
			!key ||
			value === undefined ||
			!["--evidence", "--group", "--issue", "--phase"].includes(key) ||
			values.has(key)
		) {
			throw new Error(
				"group-checkpoint requires --group <id> --issue <n> --phase implement|review --evidence <text>",
			);
		}
		values.set(key, value);
	}
	const phase = values.get("--phase");
	if (phase !== "implement" && phase !== "review") {
		throw new Error("Checkpoint phase must be implement or review");
	}
	checkpointGroup(
		values.get("--group") ?? "",
		values.get("--issue") ?? "",
		phase,
		values.get("--evidence") ?? "",
		cwd,
	);
}
