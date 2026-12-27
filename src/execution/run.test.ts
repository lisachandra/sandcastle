import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { afterEach, describe, test, vi } from "vitest";

import { type SandboxRunOptions, StructuredOutputError } from "@ai-hero/sandcastle";
import type { PhaseAttempt } from "../phase.js";
import type { SetupOutput } from "../config.js";
import type { processSequentialIssue } from "../sequential.js";
import { createAgent } from "../agent.js";
import { parseArgs } from "../cli.js";
import { issueBranch } from "../git.js";
import { config, io, logsDir, stateRoot, worktreePathForBranch } from "../runtime.js";
import { readState, writeState } from "../state.js";
import { cancellation } from "../cancel.js";
import {
	cleanupIssueArtifacts,
	emptyRun,
	registerTestHooks,
	uniqueIssue,
} from "../test-helpers.js";
import { worktreePlanPath } from "../evaluate.js";
import { checkpointGroup, type GroupLedger, groupLedgerPath, readGroup } from "./ledger.js";
import { runGroupedBatch } from "./run.js";

const doubles = vi.hoisted(() => ({
	order: [] as Array<string>,
	/** What the group reviewer writes to its marker. */
	verdict: "APPROVED" as "APPROVED" | "BLOCKED",
	run: vi.fn<(attempt: SandboxRunOptions) => Promise<ReturnType<typeof emptyRun>>>(),
	setup: vi.fn<() => undefined>(),
	remove: vi.fn<() => void>(),
	legacy: vi.fn<typeof processSequentialIssue>(),
}));
vi.mock(import("../queue/manifest.js"), () => ({
	readQueueManifest: () => ({
		version: 3,
		serialized: [],
		updatedAt: "now",
		sequences: [{ name: "group-test", issues: doubles.order }],
	}),
}));
vi.mock(import("../queue/live.js"), () => ({
	fetchLiveQueueState: () => ({
		readyIssues: [],
		truncated: false,
		issues: new Map(
			doubles.order.map((number) => [
				number,
				{
					number,
					title: "test issue",
					found: true,
					state: "OPEN",
					ready: true,
					openBlockers: [],
					doubleState: false,
					wayfinder: false,
				},
			]),
		),
	}),
}));
vi.mock(import("../phase.js"), () => ({
	runPhase: async (_label: string, build: () => PhaseAttempt) => {
		const attempt = build();
		// The real phase clears the marker first; a stale verdict must never survive into a new review.
		rmSync(attempt.marker, { force: true });
		const result = await attempt.run({
			agent: createAgent(
				attempt.selection.agentBackend,
				attempt.selection.model,
				attempt.selection.effort,
				attempt.marker,
			),
			name: attempt.name,
			promptArgs: attempt.promptArgs,
			promptFile: attempt.promptFile,
		});
		if (attempt.completionContext?.verdict === true) {
			mkdirSync(dirname(attempt.marker), { recursive: true });
			writeFileSync(attempt.marker, `${doubles.verdict}\n`);
		}
		return result;
	},
}));
vi.mock(import("../worktree.js"), async (importOriginal) => {
	const runtime = await import("../runtime.js");
	const actual = await importOriginal();
	return {
		...actual,
		resolveSetupOutput: (value: SetupOutput | undefined) => value ?? "log",
		setupWorktree: doubles.setup,
		removeWorktree: doubles.remove,
		createIssueSandbox: async (branch: string) => {
			const worktreePath = runtime.worktreePathForBranch(branch);
			mkdirSync(worktreePath, { recursive: true });
			return { worktreePath, close: async () => {}, run: doubles.run };
		},
	};
});
vi.mock(import("../sequential.js"), () => ({ processSequentialIssue: doubles.legacy }));

registerTestHooks();
const artifacts: Array<string> = [];
const issues: Array<string> = [];

afterEach(() => {
	for (const issue of issues.splice(0)) {
		cleanupIssueArtifacts(issue);
	}
	for (const artifact of artifacts.splice(0)) {
		rmSync(artifact, { force: true, recursive: true });
	}
	vi.clearAllMocks();
});

const base = "a".repeat(40);
const head = "b".repeat(40);
function stage() {
	const first = uniqueIssue();
	const second = uniqueIssue();
	issues.push(first, second);
	doubles.order = [first, second];
	const refs = new Map<string, string>();
	const calls: Array<string> = [];
	const pushes: Array<Array<string>> = [];
	const rejectedAncestry = new Set<string>();
	let pushFails = false;
	let dirty = false;
	let submoduleDirt = false;
	let currentHead = head;
	let mainHead = base;
	let crash = false;
	let appended = false;
	let skipPlans = false;
	const staged: Array<string> = [];
	const committed: Array<string> = [];
	const directory = resolve(stateRoot, config.dir, "execution");
	const before = new Set(existsSync(directory) ? readdirSync(directory) : []);
	function group(): GroupLedger {
		const groups = readdirSync(directory)
			.filter((name) => !before.has(name) && name.startsWith("group-test-"))
			.map((file) => readGroup(file.slice(0, -5))!);
		return (
			groups.find((entry) => entry.status !== "published" && entry.status !== "cleaned") ??
			groups.at(-1)!
		);
	}
	function track(entry: GroupLedger) {
		for (const file of [
			groupLedgerPath(entry.id),
			worktreePathForBranch(entry.branch),
			resolve(logsDir, `group-${entry.id}.log`),
		]) {
			if (!artifacts.includes(file)) {
				artifacts.push(file);
			}
		}
	}
	doubles.verdict = "APPROVED";
	// The verdict lives in the review marker; any issue-comment read is a regression.
	io.execSync = ((command: string) => {
		throw new Error(`unexpected execSync ${command}`);
	}) as typeof io.execSync;
	io.execFileSync = ((command: string, args: Array<string>, options?: { input?: string }) => {
		if (command === "gh") {
			return JSON.stringify({ labels: [], body: "acceptance", comments: [] });
		}
		if (args[0] === "show-ref") {
			const ref = args.at(-1)!;
			if (
				ref.startsWith("refs/heads/sandcastle/group-") ||
				refs.has(ref.replace("refs/heads/", ""))
			) {
				return "";
			}
			throw new Error("missing ref");
		}
		if (args[0] === "status") {
			if (dirty) {
				return " M source.ts";
			}
			/*
			 * Setup-generated submodule content, which is the one case the two status forms disagree
			 * about: full status reports ` M submodules/nexus-sync`, while the tracked-only form git
			 * uses for cleanup correctly stays quiet, because the recorded pointer never moved.
			 */
			return submoduleDirt && !args.includes("--untracked-files=no")
				? " M submodules/nexus-sync"
				: "";
		}
		if (args[0] === "config") {
			return "false";
		}
		if (args[0] === "merge-base") {
			if (rejectedAncestry.has(`${args[2]}:${args[3]}`)) {
				throw new Error("not an ancestor");
			}
			return "";
		}
		if (args[0] === "worktree") {
			const g = group();
			return `worktree ${worktreePathForBranch(g.branch)}\nHEAD ${currentHead}\nbranch refs/heads/${g.branch}\n\n`;
		}
		if (args[0] === "branch") {
			return group().branch;
		}
		if (args[0] === "add") {
			staged.push(...args.slice(3));
			return "";
		}
		if (args[0] === "diff") {
			return args.includes("--cached") ? staged.join("\n") : "";
		}
		if (args[0] === "commit") {
			committed.push(...staged.splice(0));
			return "";
		}
		if (args[0] === "rev-parse") {
			const ref = args.at(-1)!.replace("^{commit}", "");
			if (ref === "HEAD" || ref.startsWith("refs/heads/sandcastle/group-")) {
				return currentHead;
			}
			if (ref === "main") {
				return mainHead;
			}
			const value = refs.get(ref.replace("refs/heads/", ""));
			if (value) {
				return value;
			}
			throw new Error("missing ref");
		}
		if (args[0] === "update-ref") {
			calls.push("publish refs");
			for (const line of options!.input!.split("\n")) {
				if (!line.startsWith("create ") && !line.startsWith("update ")) {
					continue;
				}

				const [, ref, value] = line.split(" ");
				refs.set(ref!.replace("refs/heads/", ""), value!);
			}
			return "";
		}
		if (args[0] === "push") {
			calls.push("push");
			pushes.push([...args]);
			if (pushFails) {
				throw new Error("push failed");
			}
			return "";
		}
		throw new Error(`unexpected ${command} ${args.join(" ")}`);
	}) as typeof io.execFileSync;
	io.run = (async (options: Parameters<typeof io.run>[0]) => {
		if (options.name?.startsWith("reconcile")) {
			/*
			 * Assess exactly what the stub reports as dirty. `worktreeChanges` sees the submodule dirt
			 * too, so a submodule-only tree still owes one assessed path — the real reconciler is told
			 * about it and approves it as setup-generated state.
			 */
			const paths = dirty
				? [{ path: "source.ts", reason: "Unrelated retained operator change" }]
				: submoduleDirt
					? [{ path: "submodules/nexus-sync", reason: "Setup-generated lockfile" }]
					: [];
			return { ...emptyRun(), output: { paths, replan: false } };
		}
		const g = group();
		track(g);
		return {
			...emptyRun(),
			output: { issues: [...g.candidates], boundary: "candidate frontier" },
		};
	}) as unknown as typeof io.run;
	const implemented: Array<string> = [];
	doubles.run.mockImplementation(async (attempt: SandboxRunOptions) => {
		const g = group();
		track(g);
		const cwd = worktreePathForBranch(g.branch);
		if (attempt.name?.startsWith("design")) {
			for (const member of g.selection!.issues.slice(0, skipPlans ? -1 : undefined)) {
				const plan = worktreePlanPath(cwd, member);
				mkdirSync(dirname(plan), { recursive: true });
				writeFileSync(plan, `# Plan for #${member}\n\n## 1. Scope\n`);
			}
		}
		if (attempt.name?.startsWith("implement")) {
			for (const member of g.selection!.issues) {
				if (readGroup(g.id)!.checkpoints[member]?.implement) {
					continue;
				}

				implemented.push(member);
				checkpointGroup(g.id, member, "implement", "targeted checks passed", cwd);
				if (crash) {
					crash = false;
					throw new Error("interrupted implementation");
				}
			}
		}
		if (attempt.name?.startsWith("review")) {
			for (const member of g.selection!.issues) {
				checkpointGroup(
					g.id,
					member,
					"review",
					"final checks and acceptance verified",
					cwd,
				);
			}
			if (appended) {
				const tail = uniqueIssue();
				issues.push(tail);
				doubles.order.push(tail);
				appended = false;
			}
		}
		return emptyRun();
	});
	// oxlint-disable-next-line vitest/prefer-mock-return-shorthand -- Record deletion ordering when invoked, not during mock setup.
	doubles.remove.mockImplementation(() => {
		calls.push("remove");
	});
	const options = parseArgs([
		"queue",
		"run",
		"--grouped",
		"--name",
		"group-test",
		"--agent",
		"dirac",
		"--skip-setup",
	]);
	return {
		first,
		second,
		refs,
		rejectedAncestry,
		calls,
		pushes,
		committed,
		implemented,
		options,
		group,
		/** Makes `git lfs` available; without it the stub refuses the command, as git does. */
		installLfs: ({ fails = false } = {}) => {
			const uploads: Array<Array<string>> = [];
			const { execFileSync } = io;
			io.execFileSync = ((command: string, args: Array<string>, execOptions?: object) => {
				if (args[0] !== "lfs") {
					return execFileSync(command, args, execOptions);
				}
				if (args[1] === "push") {
					calls.push("lfs push");
					uploads.push([...args]);
					if (fails) {
						throw new Error("lfs upload failed");
					}
				}
				return "";
			}) as typeof io.execFileSync;
			return uploads;
		},
		pushFailure: () => {
			pushFails = true;
		},
		recoverPush: () => {
			pushFails = false;
		},
		block: () => {
			doubles.verdict = "BLOCKED";
		},
		approve: () => {
			doubles.verdict = "APPROVED";
		},
		makeDirty: () => {
			dirty = true;
		},
		makeClean: () => {
			dirty = false;
		},
		makeSubmoduleDirty: () => {
			submoduleDirt = true;
		},
		commitCorrection: () => {
			currentHead = "c".repeat(40);
			dirty = false;
		},
		interrupt: () => {
			crash = true;
		},
		advanceMain: (commit: string) => {
			mainHead = commit;
		},
		append: () => {
			appended = true;
		},
		omitLastPlan: () => {
			skipPlans = true;
		},
		restorePlans: () => {
			skipPlans = false;
		},
	};
}

describe("grouped batch lifecycle", () => {
	test("planner corrects provider schema errors with the actual diagnostic", async () => {
		const s = stage();
		const { run } = io;
		let attempts = 0;
		io.run = (async (options: Parameters<typeof io.run>[0]) => {
			attempts++;
			if (attempts === 1) {
				throw new StructuredOutputError("plan failed schema validation", {
					tag: "plan",
					rawMatched: "{}",
					commits: [],
					branch: "test",
					cause: [{ path: ["issues", 0], message: "Expected string" }],
				});
			}
			assert.match(String(options.promptArgs?.DIAGNOSTIC), /issues.*Expected string/);
			return run(options);
		}) as typeof io.run;
		await runGroupedBatch("group-test", doubles.order, s.options);
		assert.equal(attempts, 2);
		assert.equal(s.group().status, "published");
	});

	test.each(["missing", "member object", "unordered"])(
		"planner refuses %s output after three corrections without implementing",
		async (shape) => {
			const s = stage();
			const { run } = io;
			let attempts = 0;
			io.run = (async (options: Parameters<typeof io.run>[0]) => {
				attempts++;
				const result = await run(options);
				const { output } = result as unknown as { output: Record<string, unknown> };
				if (shape === "missing") {
					return { ...result, output: undefined };
				}
				output.issues =
					shape === "member object"
						? [{ issue: s.first, acceptance: "criterion" }]
						: [s.second, s.first];
				return result;
			}) as typeof io.run;
			await assert.rejects(
				runGroupedBatch("group-test", doubles.order, s.options),
				/Group planner failed validation/,
			);
			assert.equal(attempts, 3);
			assert.deepEqual(s.implemented, []);
		},
	);

	test("operator cancellation starts no planner and preserves pending work", async () => {
		const s = stage();
		cancellation.request();
		await assert.rejects(runGroupedBatch("group-test", doubles.order, s.options), /cancelled/);
		assert.equal(doubles.run.mock.calls.length, 0);
		assert.equal(s.refs.size, 0);
	});

	test("an interrupted legacy member completes before grouping the untouched suffix", async () => {
		const s = stage();
		writeState({
			issue: s.first,
			branch: issueBranch(s.first),
			model: "test",
			effort: "high",
			phases: {
				design: { status: "done", timestamp: "now" },
				implement: { status: "failed", timestamp: "now" },
				review: { status: "skipped", timestamp: "now" },
			},
		});
		doubles.legacy.mockImplementation(async () => {
			s.refs.set(issueBranch(s.first), head);
			return {
				stop: false,
				nextBase: issueBranch(s.first),
				result: { issue: s.first, status: "ok" },
			};
		});
		await runGroupedBatch("group-test", doubles.order, s.options);
		assert.equal(doubles.legacy.mock.calls.length, 1);
		assert.deepEqual(s.implemented, [s.second]);
	});

	test("completed legacy prefix resumes after main advances before grouping untouched members", async () => {
		const s = stage();
		writeState({
			issue: s.first,
			branch: issueBranch(s.first),
			base: { ref: "main", commit: head },
			model: "test",
			effort: "high",
			phases: {
				design: { status: "done", timestamp: "now" },
				implement: { status: "done", timestamp: "now", extra: { commits: [head] } },
				review: { status: "done", timestamp: "now", extra: { verdict: "APPROVED" } },
			},
		});
		s.refs.set(issueBranch(s.first), head);
		s.rejectedAncestry.add(`${base}:${head}`);
		assert.deepEqual(await runGroupedBatch("group-test", doubles.order, s.options), [
			s.first,
			s.second,
		]);
		assert.deepEqual(s.implemented, [s.second]);
	});

	test.each(["missing", "changed ref", "rewritten main", "rewritten member", "predecessor"])(
		"completed prefix rejects unsafe %s ancestry",
		async (scenario) => {
			const s = stage();
			const original = "c".repeat(40);
			for (const issue of scenario === "predecessor" ? [s.first, s.second] : [s.first]) {
				writeState({
					issue,
					branch: issueBranch(issue),
					base:
						scenario === "missing"
							? undefined
							: {
									ref: scenario === "changed ref" ? "other" : "main",
									commit: original,
								},
					model: "test",
					effort: "high",
					phases: {
						design: { status: "done", timestamp: "now" },
						implement: { status: "done", timestamp: "now", extra: { commits: [head] } },
						review: {
							status: "done",
							timestamp: "now",
							extra: { verdict: "APPROVED" },
						},
					},
				});
				s.refs.set(issueBranch(issue), issue === s.first ? head : original);
			}
			s.rejectedAncestry.add(`${base}:${head}`);
			const invalidEdges: Record<string, string> = {
				"rewritten main": `${original}:${base}`,
				"rewritten member": `${original}:${head}`,
				"predecessor": `${head}:${original}`,
			};
			const invalidEdge = invalidEdges[scenario];
			if (invalidEdge) {
				s.rejectedAncestry.add(invalidEdge);
			}
			await assert.rejects(
				runGroupedBatch("group-test", doubles.order, s.options),
				/no longer chains.*verify its recorded base/,
			);
			assert.equal(doubles.run.mock.calls.length, 0);
		},
	);

	test("setup-generated submodule content does not strand a published worktree", async () => {
		/*
		 * `pnpm setup` writes a lockfile inside a submodule the superproject records at an unchanged
		 * commit. Full status reports that as dirt, but no branch can carry it, so retaining on it
		 * left every such group published with `cleanupPending` forever and a checkout nothing would
		 * ever remove. Only tracked work is worth keeping.
		 */
		const s = stage();
		const run = doubles.run.getMockImplementation()!;
		doubles.run.mockImplementation(async (attempt) => {
			const result = await run(attempt);
			if (attempt.name?.startsWith("design")) {
				s.makeSubmoduleDirty();
			}
			return result;
		});
		s.options = { ...s.options, pushAndDelete: true };
		await runGroupedBatch("group-test", doubles.order, s.options);
		assert.equal(s.refs.size, 2);
		assert.equal(s.group().status, "cleaned");
		assert.equal(s.group().cleanupPending, false);
		assert.equal(doubles.remove.mock.calls.length, 1, "the shared worktree is reclaimed once");
	});

	test("agent-approved dirty phase output continues and publishes without deleting retained work", async () => {
		const s = stage();
		const run = doubles.run.getMockImplementation()!;
		doubles.run.mockImplementation(async (attempt) => {
			const result = await run(attempt);
			if (attempt.name?.startsWith("design")) {
				s.makeDirty();
			}
			return result;
		});
		s.options = { ...s.options, pushAndDelete: true };
		await runGroupedBatch("group-test", doubles.order, s.options);
		assert.equal(s.refs.size, 2);
		assert.equal(s.group().status, "published");
		assert.equal(s.group().cleanupPending, true);
		assert.equal(s.group().retainedChanges?.paths[0]?.path, "source.ts");
		assert.equal(doubles.remove.mock.calls.length, 0);
		await runGroupedBatch("group-test", doubles.order, s.options);
		assert.equal(doubles.run.mock.calls.length, 3);
	});

	test("agent commits corrections and retries incomplete dirty-path assessment before continuing", async () => {
		const s = stage();
		const run = doubles.run.getMockImplementation()!;
		doubles.run.mockImplementation(async (attempt) => {
			const result = await run(attempt);
			if (attempt.name?.startsWith("design")) {
				s.makeDirty();
			}
			return result;
		});
		const planner = io.run;
		let assessments = 0;
		io.run = (async (options: Parameters<typeof io.run>[0]) => {
			if (!options.name?.startsWith("reconcile")) {
				return planner(options);
			}
			assessments++;
			if (assessments === 1) {
				return { ...emptyRun(), output: { paths: [], replan: false } };
			}
			s.commitCorrection();
			return { ...emptyRun(), output: { paths: [], replan: false } };
		}) as typeof io.run;
		await runGroupedBatch("group-test", doubles.order, s.options);
		assert.equal(assessments, 2);
		assert.equal(s.group().status, "published");
		assert.equal(s.group().retainedChanges, undefined);
	});

	test("reconcileChanges stops after three correctable answers and names the last diagnostic", async () => {
		const s = stage();
		const run = doubles.run.getMockImplementation()!;
		doubles.run.mockImplementation(async (attempt) => {
			const result = await run(attempt);
			if (attempt.name?.startsWith("design")) {
				s.makeDirty();
			}
			return result;
		});
		const planner = io.run;
		const diagnostics: Array<string> = [];
		io.run = (async (options: Parameters<typeof io.run>[0]) => {
			if (!options.name?.startsWith("reconcile")) {
				return planner(options);
			}
			diagnostics.push(String(options.promptArgs?.DIAGNOSTIC));
			return { ...emptyRun(), output: { paths: [], replan: false } };
		}) as typeof io.run;

		await assert.rejects(
			runGroupedBatch("group-test", doubles.order, s.options),
			/Reconciliation failed after 3 attempts: .*Assess every remaining dirty path exactly once/u,
		);
		assert.equal(diagnostics.length, 3);
		assert.equal(diagnostics[0], "");
		assert.match(diagnostics[1] ?? "", /Assess every remaining dirty path exactly once/u);
		assert.match(diagnostics[2] ?? "", /Assess every remaining dirty path exactly once/u);
		assert.equal(s.refs.size, 0, "nothing is published after exhausted reconciliation");
		assert.equal(s.group().status, "running");
		assert.ok(existsSync(groupLedgerPath(s.group().id)), "ledger remains for recovery");
	});

	test("review corrections request fresh checkpoints even after all dirt is committed", async () => {
		const s = stage();
		const run = doubles.run.getMockImplementation()!;
		doubles.run.mockImplementation(async (attempt) => {
			const result = await run(attempt);
			if (attempt.name?.startsWith("review")) {
				s.makeDirty();
			}
			return result;
		});
		const planner = io.run;
		let assessments = 0;
		io.run = (async (options: Parameters<typeof io.run>[0]) => {
			if (!options.name?.startsWith("reconcile")) {
				return planner(options);
			}
			assessments++;
			if (assessments === 1) {
				s.commitCorrection();
			} else {
				assert.match(
					String(options.promptArgs?.DIAGNOSTIC),
					/Refresh every member review checkpoint/,
				);
				const g = s.group();
				for (const member of g.selection!.issues) {
					checkpointGroup(
						g.id,
						member,
						"review",
						"correction verified at final head",
						worktreePathForBranch(g.branch),
					);
				}
			}
			return { ...emptyRun(), output: { paths: [], replan: false } };
		}) as typeof io.run;
		await runGroupedBatch("group-test", doubles.order, s.options);
		assert.equal(assessments, 2);
		assert.equal(s.refs.get(issueBranch(s.first)), "c".repeat(40));
		assert.equal(s.group().reviewHead, "c".repeat(40));
	});

	test("a commit landing during planning keeps the valid selection", async () => {
		const s = stage();
		const planner = io.run;
		let selections = 0;
		io.run = (async (options: Parameters<typeof io.run>[0]) => {
			if (!options.name?.startsWith("reconcile")) {
				selections++;
				s.commitCorrection();
			}
			return planner(options);
		}) as typeof io.run;
		await runGroupedBatch("group-test", doubles.order, s.options);
		assert.equal(selections, 1, "a moved HEAD alone never discards the selection");
		assert.equal(s.group().status, "published");
	});

	test("commits after review re-review only the delta and fast-forward published members", async () => {
		const s = stage();
		s.pushFailure();
		s.options = { ...s.options, pushAndDelete: true };
		await assert.rejects(
			runGroupedBatch("group-test", doubles.order, s.options),
			/push failed/,
		);
		assert.equal(s.refs.get(issueBranch(s.first)), head);

		s.commitCorrection();
		s.recoverPush();
		await runGroupedBatch("group-test", doubles.order, s.options);
		const phases = doubles.run.mock.calls.map(([attempt]) => attempt.name?.split(" ")[0]);
		assert.deepEqual(phases, ["design", "implement", "review", "review"]);
		const rereview = doubles.run.mock.calls.at(-1)![0];
		assert.match(
			String(rereview.promptArgs?.REVIEW_SCOPE),
			new RegExp(`git diff ${head}\.\.HEAD`),
		);
		assert.equal(s.refs.get(issueBranch(s.first)), "c".repeat(40));
		assert.equal(readState(s.second)?.group?.head, "c".repeat(40));
		assert.equal(s.group().priorReview, undefined);
	});

	test("several issues share one setup, plan, review, and final compatibility head", async () => {
		const s = stage();
		assert.deepEqual(await runGroupedBatch("group-test", doubles.order, s.options), [
			s.first,
			s.second,
		]);
		assert.equal(doubles.setup.mock.calls.length, 1);
		assert.equal(doubles.run.mock.calls.length, 3);
		assert.equal(s.refs.get(issueBranch(s.first)), head);
		assert.equal(s.refs.get(issueBranch(s.second)), head);
		assert.equal(readState(s.first)?.group?.head, head);
		assert.equal(s.group().status, "published");
	});

	test("group design writes and commits one ordinary plan per member", async () => {
		const s = stage();
		await runGroupedBatch("group-test", doubles.order, s.options);
		const g = s.group();
		assert.equal("plan" in g, false, "the ledger records the selection, not a design");
		assert.deepEqual(g.selection, {
			issues: [s.first, s.second],
			boundary: "candidate frontier",
		});
		for (const member of [s.first, s.second]) {
			assert.ok(existsSync(worktreePlanPath(worktreePathForBranch(g.branch), member)));
		}
		assert.deepEqual(
			s.committed,
			[s.first, s.second].map((member) => `.sandcastle/plans/${member}.md`),
			"one runner commit carries every member plan",
		);
		const design = doubles.run.mock.calls.find(([attempt]) =>
			attempt.name?.startsWith("design"),
		)!;
		assert.match(String(design[0].promptArgs?.PLAN_PATHS), new RegExp(`#${s.second}: .*plans`));
	});

	test("group design that skips a member plan stops before implementation", async () => {
		const s = stage();
		s.omitLastPlan();
		await assert.rejects(
			runGroupedBatch("group-test", doubles.order, s.options),
			new RegExp(`no plan for #${s.second}`),
		);
		assert.deepEqual(s.implemented, []);
		s.restorePlans();
		writeFileSync(
			worktreePlanPath(worktreePathForBranch(s.group().branch), s.second),
			"# Plan\n",
		);
		await runGroupedBatch("group-test", doubles.order, s.options);
		assert.deepEqual(s.implemented, [s.first, s.second]);
	});

	test("crash resumes the ledger without repeating a checkpointed implementation slice", async () => {
		const s = stage();
		s.interrupt();
		await assert.rejects(
			runGroupedBatch("group-test", doubles.order, s.options),
			/interrupted/,
		);
		assert.equal(s.group().checkpoints[s.first]?.implement?.commit, head);
		await runGroupedBatch("group-test", doubles.order, s.options);
		assert.deepEqual(s.implemented, [s.first, s.second]);
		assert.equal(doubles.setup.mock.calls.length, 1);
	});

	test.each(["advanced", "rewritten"])(
		"an interrupted group resumes on its pinned base only when main was %s",
		async (scenario) => {
			const s = stage();
			s.interrupt();
			await assert.rejects(
				runGroupedBatch("group-test", doubles.order, s.options),
				/interrupted/,
			);
			const moved = "d".repeat(40);
			s.advanceMain(moved);
			if (scenario === "rewritten") {
				s.rejectedAncestry.add(`${base}:${moved}`);
				await assert.rejects(
					runGroupedBatch("group-test", doubles.order, s.options),
					/base was rewritten/,
				);
				assert.deepEqual(s.implemented, [s.first]);
				return;
			}
			await runGroupedBatch("group-test", doubles.order, s.options);
			assert.deepEqual(s.implemented, [s.first, s.second]);
			assert.equal(s.group().base.commit, base);
		},
	);

	test("backs up every grouped ref from the exact reviewed commit without running push hooks", async () => {
		const s = stage();
		s.options = { ...s.options, pushAndDelete: true };

		await runGroupedBatch("group-test", doubles.order, s.options);

		assert.deepEqual(s.pushes, [
			[
				"push",
				"--atomic",
				"--no-verify",
				"origin",
				`${head}:refs/heads/${s.group().branch}`,
				`${head}:refs/heads/${issueBranch(s.first)}`,
				`${head}:refs/heads/${issueBranch(s.second)}`,
			],
		]);
		assert.equal(
			s.pushes[0]?.some((arg) => arg.startsWith("--force")),
			false,
		);
		assert.equal(s.group().status, "cleaned");
	});

	test("uploads the reviewed commit's LFS objects before the push that skips hooks", async () => {
		const s = stage();
		s.options = { ...s.options, pushAndDelete: true };
		const lfs = s.installLfs();

		await runGroupedBatch("group-test", doubles.order, s.options);

		assert.deepEqual(lfs, [["lfs", "push", "origin", head]]);
		assert.deepEqual(s.calls, ["publish refs", "lfs push", "push", "remove"]);
		assert.equal(s.group().status, "cleaned");
	});

	test("a failed LFS upload pushes no ref and retains the worktree", async () => {
		const s = stage();
		s.options = { ...s.options, pushAndDelete: true };
		s.installLfs({ fails: true });

		await assert.rejects(
			runGroupedBatch("group-test", doubles.order, s.options),
			/lfs upload failed/,
		);

		assert.deepEqual(s.pushes, []);
		assert.equal(doubles.remove.mock.calls.length, 0);
	});

	test("failed atomic push retains worktree and resumes publication before cleanup", async () => {
		const s = stage();
		s.options = { ...s.options, pushAndDelete: true };
		s.pushFailure();
		await assert.rejects(
			runGroupedBatch("group-test", doubles.order, s.options),
			/push failed/,
		);
		assert.equal(doubles.remove.mock.calls.length, 0);
		s.recoverPush();
		await runGroupedBatch("group-test", doubles.order, s.options);
		assert.deepEqual(s.calls, ["publish refs", "push", "push", "remove"]);
		assert.equal(s.group().status, "cleaned");
		assert.equal(doubles.run.mock.calls.length, 3);
	});

	test("blocked review cannot publish or remove any member", async () => {
		const s = stage();
		s.block();
		s.options = { ...s.options, pushAndDelete: true };
		await assert.rejects(runGroupedBatch("group-test", doubles.order, s.options), /BLOCKED/);
		assert.equal(s.refs.size, 0);
		assert.equal(doubles.remove.mock.calls.length, 0);
		assert.equal(s.group().reviewVerdict, "BLOCKED");
		assert.notEqual(s.group().status, "reviewed");
	});

	test("a blocked review is not retried until corrections move the group head", async () => {
		const s = stage();
		s.block();
		await assert.rejects(runGroupedBatch("group-test", doubles.order, s.options), /BLOCKED/);
		const reviews = () =>
			doubles.run.mock.calls.filter(([attempt]) => attempt.name?.startsWith("review")).length;
		assert.equal(reviews(), 1);

		// Resuming the same tree reproduces the decision without spending another review.
		await assert.rejects(runGroupedBatch("group-test", doubles.order, s.options), /BLOCKED/);
		assert.equal(reviews(), 1);
		assert.equal(s.refs.size, 0);

		// A committed correction is a new tree: it earns a new review, which can now approve.
		s.commitCorrection();
		s.approve();
		await runGroupedBatch("group-test", doubles.order, s.options);
		assert.equal(reviews(), 2);
		assert.equal(s.group().reviewVerdict, "APPROVED");
		assert.equal(readState(s.first)?.phases.review.extra?.verdict, "APPROVED");
	});

	test("conflicting member branch is never overwritten during publication", async () => {
		const s = stage();
		// Inject the conflicting ref after planning so it exercises publication, not legacy migration.
		const run = doubles.run.getMockImplementation()!;
		doubles.run.mockImplementation(async (attempt) => {
			const result = await run(attempt);
			if (attempt.name?.startsWith("review")) {
				s.refs.set(issueBranch(s.second), "c".repeat(40));
			}
			return result;
		});
		await assert.rejects(runGroupedBatch("group-test", doubles.order, s.options), /overwrite/);
		assert.equal(s.refs.has(issueBranch(s.first)), false);
	});

	test("rolling frontier absorbs a newly filed current-batch-tail issue", async () => {
		const s = stage();
		s.append();
		const processed = await runGroupedBatch("group-test", doubles.order, s.options);
		assert.equal(processed.length, 3);
		assert.equal(doubles.setup.mock.calls.length, 2);
		// Track the second group too (the test double finds the first ledger by default).
	});
});
