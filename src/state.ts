/*
 * Persisted per-issue phase state and recorded review verdicts.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve as pathResolve } from "node:path";

import { branchTip, countBranchCommits, isAncestor } from "./git.js";
import { config, stateDir } from "./runtime.js";
import type { PhaseName, PhaseState, PhaseStatus, ReviewVerdict } from "./types.js";

const statePath = (issue: string): string => pathResolve(stateDir, `${issue}.json`);

export function readState(issue: string): undefined | PhaseState {
	const p = statePath(issue);
	if (!existsSync(p)) {
		return undefined;
	}

	try {
		return JSON.parse(readFileSync(p, "utf-8")) as PhaseState;
	} catch {
		return undefined;
	}
}

export function writeState(state: PhaseState): void {
	mkdirSync(stateDir, { recursive: true });
	writeFileSync(statePath(state.issue), `${JSON.stringify(state, undefined, 2)}\n`, "utf-8");
}

export function updatePhase(
	state: PhaseState,
	phase: PhaseName,
	status: PhaseStatus,
	extra?: Record<string, unknown>,
): void {
	state.phases[phase] = { extra, status, timestamp: new Date().toISOString() };
	writeState(state);
}

/** Commit SHAs recorded on a state's implement phase; empty when none were recorded. */
export function recordedCommits(state: undefined | PhaseState): Array<string> {
	const commits = state?.phases.implement.extra?.commits;
	return Array.isArray(commits)
		? commits.filter((sha): sha is string => typeof sha === "string")
		: [];
}

/**
 * - Recorded implement commits, combined with the ones a fresh run just made.
 * - @param recorded - SHAs already on the state.
 * - @param observed - SHAs the run that just finished produced.
 * - @returns The union, recorded first and deduplicated.
 * - @remarks The sandbox reports only the commits made _during that run_, so an implement re-run that
 *   changes nothing reports none. Replacing the recorded list would erase the evidence of the run
 *   that did the work, and {@link isIssueComplete} would then report a finished issue as
 *   unfinished.
 */
export function unionCommits(
	recorded: ReadonlyArray<string>,
	observed: ReadonlyArray<string>,
): Array<string> {
	return [...new Set([...recorded, ...observed])];
}

/** Whether the issue's branch carries commits the base it was cut from does not reach. */
function branchHasCommits(state: PhaseState): boolean {
	const base = state.base?.ref;
	if (base === undefined || base === "") {
		return false;
	}

	return countBranchCommits(state.branch, base) > 0;
}

/**
 * - Whether a grouped member's branch still carries the head its group reviewed.
 * - @param state - Persisted phase state.
 * - @returns True for an ungrouped member, or a branch at or ahead of the reviewed group head.
 * - @remarks Commits on top of the reviewed head extend the work rather than void it, exactly as for
 *   an individual issue; `review.requireReviewedHead` alone decides whether the approval lapses. A
 *   rewound or rewritten branch no longer holds the reviewed work.
 */
export function groupedHeadHeld(state: PhaseState): boolean {
	if (!state.group) {
		return true;
	}
	const tip = branchTip(state.branch)?.commit;
	return tip !== undefined && (tip === state.group.head || isAncestor(state.group.head, tip));
}

/**
 * - Whether the review phase reached a satisfied, terminal outcome.
 * - @param state - Persisted phase state, or `undefined` when there is none.
 * - @returns True for a completed review, or a review skipped because there was nothing to review.
 * - @remarks `skipped` is the fresh-state initial value for every phase, so it cannot be accepted on
 *   its own: a run that died between implement and review would then read as reviewed. Only a skip
 *   that recorded `noCommits` is terminal, which is the one case where review had nothing to look
 *   at — a member whose implementation produced no commits of its own. Without this, such a member
 *   could never be complete, and every `queue run` would re-run it and fail the batch at hand-off.
 */
export function isReviewComplete(state: undefined | PhaseState): boolean {
	if (state && !groupedHeadHeld(state)) {
		return false;
	}
	const review = state?.phases.review;
	if (review === undefined) {
		return false;
	}

	return (
		review.status === "done" ||
		(review.status === "skipped" && review.extra?.noCommits === true)
	);
}

/**
 * - Whether every phase finished and the work is actually on the issue's branch.
 * - @param issueNumber - Issue number.
 * - @returns True when design, implement, and review are all done and the branch carries commits.
 * - @remarks The branch is the durable evidence. A phase re-run whose agent changed nothing records
 *   an empty commit list over a branch that is full of work, so the recorded list is only trusted
 *   when it is non-empty and git answers for it otherwise. That keeps this in step with the phase
 *   evaluator, which counts the same thing the same way.
 */
export function isIssueComplete(issueNumber: string): boolean {
	const state = readState(issueNumber);
	if (state === undefined) {
		return false;
	}

	if (
		state.phases.design.status !== "done" ||
		state.phases.implement.status !== "done" ||
		!isReviewComplete(state)
	) {
		return false;
	}

	if (!groupedHeadHeld(state)) {
		return false;
	}
	return recordedCommits(state).length > 0 || branchHasCommits(state);
}

/**
 * - The verdict a completed review recorded.
 * - @param state - Persisted phase state, or `undefined` when there is none.
 * - @returns `APPROVED` or `BLOCKED`, or `undefined` for no review or a legacy one without a verdict.
 */
export function recordedReviewVerdict(state: undefined | PhaseState): ReviewVerdict | undefined {
	const review = state?.phases.review;
	if (review?.status !== "done") {
		return undefined;
	}

	const verdict = review.extra?.verdict;
	return verdict === "APPROVED" || verdict === "BLOCKED" ? verdict : undefined;
}

/**
 * - Whether the issue's review authorizes its branch to chain, land, or integrate.
 * - @param issueNumber - Issue number.
 * - @returns True for a recorded `APPROVED` verdict that is still in force.
 * - @remarks Read from runner state, never from issue comments. A legacy review without a recorded
 *   verdict is not approved: it has to be run again. With `review.requireReviewedHead`, an approval
 *   also lapses once the branch moves past the commit it was given at.
 */
export function isIssueApproved(issueNumber: string): boolean {
	const state = readState(issueNumber);
	if (state === undefined || recordedReviewVerdict(state) !== "APPROVED") {
		return false;
	}

	if (!config.review.requireReviewedHead) {
		return true;
	}

	const head = state.phases.review.extra?.head;
	return typeof head === "string" && branchTip(state.branch)?.commit === head;
}

/** Whether the issue's latest review recorded `BLOCKED`. */
export function isIssueBlocked(issueNumber: string): boolean {
	return recordedReviewVerdict(readState(issueNumber)) === "BLOCKED";
}
