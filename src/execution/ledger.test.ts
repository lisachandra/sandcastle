import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { afterEach, describe, test } from "vitest";

import { io, worktreePathForBranch } from "../runtime.js";
import { selectIssueWorktrees } from "../queue/clean.js";
import { emptyQueueManifest } from "../queue/manifest.js";
import { registerTestHooks, uniqueIssue } from "../test-helpers.js";
import {
	assertGroupCheckpoints,
	checkpointGroup,
	type GroupLedger,
	groupLedgerPath,
	groupPlanSchema,
	readGroup,
	runCheckpointCommand,
	validateGroupPlan,
	writeGroup,
} from "./ledger.js";

registerTestHooks();
const files: Array<string> = [];

afterEach(() => {
	for (const file of files.splice(0)) {
		rmSync(file, { force: true });
	}
});

const base = "a".repeat(40);
const head = "b".repeat(40);
function stage(): GroupLedger {
	const id = `test-${uniqueIssue()}`;
	const group: GroupLedger = {
		version: 1,
		id,
		batch: "test",
		branch: `sandcastle/group-${id}`,
		base: { ref: "main", commit: base },
		candidates: ["1", "2"],
		plan: {
			issues: [
				{ issue: "1", acceptance: "first acceptance" },
				{ issue: "2", acceptance: "second acceptance" },
			],
			boundary: "Shared seam and verification",
			rationale: "coherent",
			plan: "implement in order",
			verification: "required checks",
		},
		phases: { design: true, implement: false, review: false },
		checkpoints: {},
		status: "running",
		setupDone: true,
		createdAt: "now",
		updatedAt: "now",
	};
	files.push(groupLedgerPath(id));
	writeGroup(group);
	return group;
}
function stubGit(
	group: GroupLedger,
	{ dirty = false, moved = false, registered = true } = {},
): void {
	io.execFileSync = ((_command: string, args: ReadonlyArray<string>) => {
		if (args[0] === "worktree") {
			return registered
				? `worktree ${worktreePathForBranch(group.branch)}\nHEAD ${head}\nbranch refs/heads/${group.branch}\n\n`
				: "";
		}
		if (args[0] === "show-ref") {
			return "";
		}
		if (args[0] === "branch") {
			return group.branch;
		}
		if (args[0] === "status") {
			return dirty ? " M file.ts" : "";
		}
		if (args[0] === "merge-base") {
			return "";
		}
		if (args[0] === "config") {
			return "false";
		}
		if (args[0] === "rev-parse") {
			return moved ? "c".repeat(40) : head;
		}
		throw new Error(`unexpected git ${args.join(" ")}`);
	}) as typeof io.execFileSync;
}

describe("execution group plans", () => {
	const plan = groupPlanSchema.parse({
		issues: [{ issue: "1", acceptance: "all criteria" }],
		rationale: "shared work",
		boundary: "An independent subsystem starts at the next issue",
		plan: "steps",
		verification: "checks",
	});

	test("accepts a justified small prefix and refuses short boundary boilerplate", () => {
		validateGroupPlan(plan, ["1", "2"], { target: 12, max: 20 });
		assert.throws(
			() =>
				validateGroupPlan({ ...plan, boundary: "small" }, ["1", "2"], {
					target: 12,
					max: 20,
				}),
			/concrete/,
		);
	});

	test("rejects omitted, reordered, duplicate, empty, and over-budget members", () => {
		for (const issues of [[], ["2"], ["1", "1"], ["1", "3"], ["1", "2", "3"]]) {
			assert.throws(() =>
				validateGroupPlan(
					{ ...plan, issues: issues.map((issue) => ({ issue, acceptance: "criteria" })) },
					["1", "2"],
					{ target: 2, max: 2 },
				),
			);
		}
	});

	test("ledger identities cannot escape or adopt a foreign branch", () => {
		assert.throws(() => groupLedgerPath("../foreign"));
		const group = stage();
		writeGroup({ ...group, branch: "main" });
		assert.throws(() => readGroup(group.id), /identity/);
	});
});

describe("durable group checkpoints", () => {
	test("queue cleanup selects a published group once and retains unfinished or partially approved groups", () => {
		const group = stage();
		const parameters = {
			isComplete: () => true,
			reviewMarker: () => "APPROVED" as const,
			live: { issues: new Map(), readyIssues: [], truncated: false },
			manifest: emptyQueueManifest(),
			selections: {
				all: false,
				closed: false,
				dropBranch: false,
				integrations: false,
				landed: true,
				pruneGit: false,
				pushAndDelete: true,
				reset: false,
				stale: false,
			},
			worktrees: [{ branch: group.branch, path: worktreePathForBranch(group.branch) }],
		};
		assert.equal(selectIssueWorktrees(parameters).remove.length, 0);
		group.status = "published";
		writeGroup(group);
		assert.equal(selectIssueWorktrees(parameters).remove.length, 1);
		assert.equal(
			selectIssueWorktrees({ ...parameters, isComplete: () => false }).remove.length,
			0,
		);
		assert.equal(
			selectIssueWorktrees({
				...parameters,
				selections: { ...parameters.selections, dropBranch: true },
			}).remove.length,
			0,
		);
	});

	test("persists ordered implementation and final-head review evidence", () => {
		const group = stage();
		stubGit(group);
		const cwd = worktreePathForBranch(group.branch);
		assert.throws(
			() => checkpointGroup(group.id, "2", "implement", "checks passed", cwd),
			/planned issue order/,
		);
		checkpointGroup(group.id, "1", "implement", "targeted tests passed", cwd);
		checkpointGroup(group.id, "2", "implement", "targeted and final checks passed", cwd);
		checkpointGroup(group.id, "1", "review", "acceptance reviewed at final head", cwd);
		checkpointGroup(group.id, "2", "review", "acceptance reviewed at final head", cwd);
		assert.equal(assertGroupCheckpoints(readGroup(group.id)!, "review"), head);
		checkpointGroup(group.id, "1", "implement", "corrected regression", cwd);
		assert.throws(() => assertGroupCheckpoints(readGroup(group.id)!, "review"), /lacks review/);
	});

	test("rejects wrong checkout, absent registration, and foreign members but permits provisional dirty checkpoints", () => {
		const group = stage();
		stubGit(group);
		const cwd = worktreePathForBranch(group.branch);
		assert.throws(
			() => checkpointGroup(group.id, "3", "implement", "passed", cwd),
			/not a planned member/,
		);
		assert.throws(
			() => checkpointGroup(group.id, "1", "implement", "passed", "/foreign"),
			/registered/,
		);
		stubGit(group, { registered: false });
		assert.throws(
			() => checkpointGroup(group.id, "1", "implement", "passed", cwd),
			/registered/,
		);
		stubGit(group, { dirty: true });
		checkpointGroup(group.id, "1", "implement", "passed", cwd);
		assert.equal(readGroup(group.id)?.checkpoints["1"]?.implement?.evidence, "passed");
	});

	test("missing or stale final-head evidence never completes a group", () => {
		const group = stage();
		stubGit(group);
		assert.throws(() => assertGroupCheckpoints(group, "implement"), /lacks implement/);
		group.checkpoints = { "1": { review: { commit: base, at: "now", evidence: "old tests" } } };
		assert.throws(() => assertGroupCheckpoints(group, "review"), /current group tree/);
	});

	test("internal CLI refuses ambiguous or incomplete checkpoint arguments", () => {
		assert.throws(
			() => runCheckpointCommand(["--group", "a", "--group", "b"], "."),
			/requires/,
		);
		assert.throws(
			() => runCheckpointCommand(["--phase", "design"], "."),
			/implement or review/,
		);
		assert.throws(
			() => runCheckpointCommand(["--phase", "implement", "--issue"], "."),
			/requires/,
		);
	});
});
