import { branchTip, git, gitTry, issueBranch } from "./git.js";
import { repoRoot } from "./runtime.js";

const fullCommitPattern = /^[0-9a-f]{40}$/u;
const groupBranchPattern = /^sandcastle\/group-[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const issuePattern = /^\d+$/u;

/**
 * Publishes the immutable commit approved by a grouped review to its Sandcastle-managed backup
 * refs.
 *
 * This is deliberately narrower than an ordinary push: callers cannot supply destination refs, the
 * source is a full reviewed commit rather than a movable branch, and the push is atomic and never
 * forced. Push hooks validate integration readiness, which is a separate later boundary; repeating
 * them here can prevent an already-reviewed commit from receiving its durable backup.
 */
export function publishReviewedBackup(
	reviewedCommit: string,
	groupBranch: string,
	issues: ReadonlyArray<string>,
): void {
	if (!fullCommitPattern.test(reviewedCommit)) {
		throw new Error("Reviewed backup requires a full lowercase commit id");
	}
	if (!groupBranchPattern.test(groupBranch)) {
		throw new Error(`Reviewed backup requires a Sandcastle group branch: ${groupBranch}`);
	}
	if (issues.length === 0 || issues.some((issue) => !issuePattern.test(issue))) {
		throw new Error("Reviewed backup requires canonical numeric issue ids");
	}
	if (new Set(issues).size !== issues.length) {
		throw new Error("Reviewed backup refuses duplicate issue refs");
	}
	if (branchTip(groupBranch)?.commit !== reviewedCommit) {
		throw new Error("Reviewed backup commit is not the current group head");
	}

	/*
	 * Git LFS uploads its objects from the pre-push hook that `--no-verify` skips, and GitHub refuses
	 * a push whose pointers it cannot resolve. Without LFS installed there is nothing to upload.
	 */
	if (gitTry(["lfs", "version"], repoRoot) !== undefined) {
		git(["lfs", "push", "origin", reviewedCommit], repoRoot);
	}

	const branches = [groupBranch, ...issues.map(issueBranch)];
	git(
		[
			"push",
			"--atomic",
			"--no-verify",
			"origin",
			...branches.map((branch) => `${reviewedCommit}:refs/heads/${branch}`),
		],
		repoRoot,
	);
}
