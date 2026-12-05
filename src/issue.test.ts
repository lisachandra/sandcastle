import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "vitest";

import { runAll, runSingleIssue } from "./issue.js";
import { markerPath } from "./markers.js";
import { clearSession, saveSession } from "./providers/session-store.js";
import { config, io, worktreePathForBranch } from "./runtime.js";
import { resumableSession } from "./session-resume.js";
import { isIssueBlocked, readState, writeState } from "./state.js";
import {
	cleanupIssueArtifacts,
	gitStub,
	makeState,
	registerTestHooks,
	stubRun,
	tmpRoot,
	uniqueIssue,
	writePlan,
} from "./test-helpers.js";

registerTestHooks();

describe("orchestration with heavy stubs", () => {
	test("runSingleIssue fresh run completes design/implement/review with supplied worktree", async () => {
		const issue = uniqueIssue();
		const worktree = join(tmpRoot, `run-single-${issue}`);
		mkdirSync(worktree, { recursive: true });
		writePlan(issue, "# Plan\n");

		gitStub({
			file: (args) => {
				if (args[0] === "rev-list") {
					return "1";
				}

				if (args[0] === "worktree" && args[1] === "list") {
					return `worktree ${worktree}\nbranch refs/heads/sandcastle/issue-${issue}\n`;
				}

				if (args[0] === "rev-parse") {
					return "abc1234567890";
				}

				if (args[0] === "status") {
					return "";
				}

				return "";
			},
			sync: (command) => {
				if (command.includes("gh issue view")) {
					return JSON.stringify({ labels: [{ name: "ecs" }], title: "Test issue title" });
				}

				if (command.includes("fetch-places") || command.includes("pnpm setup")) {
					return "";
				}

				return "";
			},
		});

		stubRun(
			{
				commits: [{ sha: "c1" }],
				stdout: "agent output",
			},
			[
				markerPath(`${issue}.design`),
				markerPath(`${issue}.implement`),
				markerPath(`${issue}.review`),
			],
		);

		await runSingleIssue(issue, "model", "low", {
			agentBackend: "dirac",
			baseRef: "main",
			worktree,
		});

		const state = readState(issue);
		assert.equal(state?.phases.design.status, "done");
		assert.equal(state?.phases.implement.status, "done");
		assert.equal(state?.phases.review.status, "done");
		assert.deepEqual(
			state?.phases.review.extra,
			{ head: "abc1234567890", verdict: "APPROVED" },
			"the verdict is recorded with the commit it was given at",
		);

		cleanupIssueArtifacts(issue);
		rmSync(worktree, { force: true, recursive: true });
	});

	test("runSingleIssue voids the previous verdict before a review re-runs", async () => {
		const issue = uniqueIssue();
		const worktree = join(tmpRoot, `run-void-${issue}`);
		mkdirSync(join(worktree, ".sandcastle", "plans"), { recursive: true });
		writeFileSync(join(worktree, ".sandcastle", "plans", `${issue}.md`), "# Plan", "utf-8");
		writePlan(issue, "# Plan\n");
		// A legacy review: done, but with no verdict, so the resume has to review again.
		writeState(
			makeState(issue, {
				commits: ["c1"],
				design: "done",
				implement: "done",
				review: "done",
			}),
		);

		gitStub({
			file: (args) =>
				args[0] === "rev-list"
					? "1"
					: args[0] === "worktree" && args[1] === "list"
						? `worktree ${worktree}\nbranch refs/heads/sandcastle/issue-${issue}\n`
						: args[0] === "rev-parse"
							? "abc1234567890"
							: "",
			sync: (command) =>
				command.includes("gh issue view")
					? JSON.stringify({ labels: [], title: "title" })
					: "",
		});

		let seenDuringReview: string | undefined;
		io.run = (async () => {
			seenDuringReview = readState(issue)?.phases.review.status;
			const marker = markerPath(`${issue}.review`);
			mkdirSync(dirname(marker), { recursive: true });
			writeFileSync(marker, "BLOCKED\n", "utf-8");
			return { commits: [], stdout: "ok" };
		}) as unknown as typeof io.run;

		await runSingleIssue(issue, "model", "low", {
			agentBackend: "dirac",
			baseRef: "main",
			resume: true,
			worktree,
		});

		assert.equal(
			seenDuringReview,
			"failed",
			"the stale review authorizes nothing while it re-runs",
		);
		assert.equal(readState(issue)?.phases.review.extra?.verdict, "BLOCKED");
		assert.equal(isIssueBlocked(issue), true);

		cleanupIssueArtifacts(issue);
		rmSync(worktree, { force: true, recursive: true });
	});

	test("runSingleIssue records design failure on missing completion marker", async () => {
		const issue = uniqueIssue();
		const worktree = join(tmpRoot, `run-empty-${issue}`);
		mkdirSync(worktree, { recursive: true });

		gitStub({
			file: (args) => {
				if (args[0] === "rev-list") {
					return "0";
				}

				if (args[0] === "worktree" && args[1] === "list") {
					return `worktree ${worktree}\nbranch refs/heads/sandcastle/issue-${issue}\n`;
				}

				if (args[0] === "rev-parse") {
					return "abc1234567890";
				}

				if (args[0] === "status") {
					return "";
				}

				return "";
			},
			sync: (command) => {
				if (command.includes("gh issue view")) {
					return JSON.stringify({ labels: [], title: "title" });
				}

				return "";
			},
		});
		stubRun({ commits: [], stdout: "" });

		await assert.rejects(
			async () =>
				runSingleIssue(issue, "model", "low", {
					agentBackend: "dirac",
					worktree,
				}),
			/completion marker/,
		);
		assert.equal(readState(issue)?.phases.design.status, "failed");

		cleanupIssueArtifacts(issue);
		rmSync(worktree, { force: true, recursive: true });
	});

	test("runSingleIssue resume with all skip does not run setup", async () => {
		const issue = uniqueIssue();
		const worktree = join(tmpRoot, `run-skip-${issue}`);
		mkdirSync(worktree, { recursive: true });
		writePlan(issue, "# Plan");
		writeState(
			makeState(issue, {
				commits: ["c1"],
				design: "done",
				implement: "done",
				review: "done",
				reviewExtra: { verdict: "APPROVED" },
			}),
		);

		let setupCalls = 0;
		gitStub({
			file: (args) => {
				if (args[0] === "rev-list") {
					return "2";
				}

				if (args[0] === "worktree" && args[1] === "list") {
					return `worktree ${worktree}\nbranch refs/heads/sandcastle/issue-${issue}\n`;
				}

				if (args[0] === "rev-parse") {
					return "abc1234567890";
				}

				if (args[0] === "status") {
					return "";
				}

				return "";
			},
			sync: (command) => {
				if (command.includes("fetch-places") || command.includes("pnpm setup")) {
					setupCalls += 1;
					return "";
				}

				if (command.includes("gh issue view")) {
					return JSON.stringify({ labels: [], title: "title" });
				}

				return "";
			},
		});

		await runSingleIssue(issue, "test-model", "low", {
			agentBackend: "dirac",
			resume: true,
			worktree,
		});
		assert.equal(setupCalls, 0);

		cleanupIssueArtifacts(issue);
		rmSync(worktree, { force: true, recursive: true });
	});

	test.each([false, true])(
		"resumed checkout restores the plan (force design: %s)",
		async (force) => {
			const issue = uniqueIssue();
			const worktree = worktreePathForBranch(`sandcastle/issue-${issue}`);
			writeState(
				makeState(issue, {
					commits: ["c1"],
					design: "done",
					implement: "done",
					review: "done",
					reviewExtra: { verdict: "APPROVED" },
				}),
			);
			gitStub({
				file: (args) => {
					if (args[0] === "worktree" && args[1] === "add") {
						const plans = join(worktree, config.dir, "plans");
						mkdirSync(plans, { recursive: true });
						writeFileSync(join(plans, `${issue}.md`), "# Restored plan", "utf8");
					}

					if (args[0] === "rev-list") {
						return "1";
					}

					if (args[0] === "rev-parse") {
						return "abc1234567890";
					}

					return "";
				},
				sync: (command) =>
					command.includes("gh issue view")
						? JSON.stringify({ labels: [], title: "Test issue" })
						: "",
			});
			let runCalls = 0;
			io.run = async () => {
				runCalls += 1;
				throw new Error("design crashed");
			};

			try {
				const run = () =>
					runSingleIssue(issue, "model", "low", {
						agentBackend: "dirac",
						...(force ? { force: "design" as const } : {}),
						resume: true,
						skipSetup: true,
					});
				await (force ? assert.rejects(run, /design crashed/) : run());

				assert.equal(runCalls, force ? 1 : 0);
				const state = readState(issue);
				assert.equal(state?.phases.design.status, force ? "failed" : "done");
				assert.equal(state?.phases.review.status, "done");
			} finally {
				cleanupIssueArtifacts(issue);
				rmSync(worktree, { force: true, recursive: true });
			}
		},
	);

	test("runSingleIssue resume without a plan runs design then re-evaluates implement and review", async () => {
		const issue = uniqueIssue();
		const worktree = join(tmpRoot, `run-resume-fresh-${issue}`);
		mkdirSync(worktree, { recursive: true });

		gitStub({
			file: (args) => {
				if (args[0] === "rev-list") {
					return "1";
				}

				if (args[0] === "worktree" && args[1] === "list") {
					return `worktree ${worktree}\nbranch refs/heads/sandcastle/issue-${issue}\n`;
				}

				if (args[0] === "rev-parse") {
					return "abc1234567890";
				}

				if (args[0] === "status") {
					return "";
				}

				return "";
			},
			sync: (command) => {
				if (command.includes("gh issue view")) {
					return JSON.stringify({ labels: [], title: "Test issue title" });
				}

				if (command.includes("fetch-places") || command.includes("pnpm setup")) {
					return "";
				}

				return "";
			},
		});

		let runCalls = 0;
		io.run = (async () => {
			runCalls += 1;
			if (runCalls === 1) {
				// The real designer writes the plan into the worktree; simulate that.
				mkdirSync(join(worktree, ".sandcastle", "plans"), { recursive: true });
				writeFileSync(
					join(worktree, ".sandcastle", "plans", `${issue}.md`),
					"# Plan\n\nImplement it.",
					"utf-8",
				);
				const designMarker = markerPath(`${issue}.design`);
				mkdirSync(dirname(designMarker), { recursive: true });
				writeFileSync(designMarker, "", "utf-8");
				return { commits: [], stdout: "plan written" };
			}

			const phase = runCalls === 2 ? "implement" : "review";
			const phaseMarker = markerPath(`${issue}.${phase}`);
			mkdirSync(dirname(phaseMarker), { recursive: true });
			writeFileSync(phaseMarker, phase === "review" ? "APPROVED\n" : "", "utf-8");
			return { commits: [{ sha: "c1" }], stdout: "implemented" };
		}) as unknown as typeof io.run;

		await runSingleIssue(issue, "model", "low", {
			agentBackend: "dirac",
			baseRef: "main",
			resume: true,
			worktree,
		});

		const state = readState(issue);
		assert.equal(state?.phases.design.status, "done");
		assert.equal(state?.phases.implement.status, "done");
		assert.equal(state?.phases.review.status, "done");
		assert.equal(runCalls, 3);

		cleanupIssueArtifacts(issue);
		rmSync(worktree, { force: true, recursive: true });
	});

	test("runSingleIssue commits the worktree plan onto the issue branch", async () => {
		/*
		 * The plan is the branch's own record of what the issue was designed to do, so it has to be
		 * committed there rather than left in a gitignored directory the reset path can delete.
		 */
		const issue = uniqueIssue();
		const worktree = join(tmpRoot, `run-plan-commit-${issue}`);
		mkdirSync(worktree, { recursive: true });
		const relativePath = `${config.dir}/plans/${issue}.md`;

		const gitCalls: Array<Array<string>> = [];
		gitStub({
			file: (args) => {
				if (args[0] === "rev-list") {
					return "1";
				}

				gitCalls.push([...args]);
				if (args[0] === "worktree" && args[1] === "list") {
					return `worktree ${worktree}\nbranch refs/heads/sandcastle/issue-${issue}\n`;
				}

				if (args[0] === "rev-parse") {
					return "abc1234567890";
				}

				/*
				 * `git check-ignore --quiet` exits 1 for a path that is NOT ignored, and the stub
				 * signals a non-zero exit by throwing - which is what `gitTry` reads as undefined.
				 * Returning "" here would mean "ignored" and silently skip the commit.
				 */
				if (args[0] === "check-ignore") {
					throw new Error("not ignored");
				}

				// Non-empty only for the plan path, so the worktree itself still looks clean to preflight.
				if (args[0] === "status" && args.includes(relativePath)) {
					return `?? ${relativePath}`;
				}

				if (args[0] === "status") {
					return "";
				}

				return "";
			},
			sync: (command) => {
				if (command.includes("gh issue view")) {
					return JSON.stringify({ labels: [], title: "Test issue title" });
				}

				return "";
			},
		});

		let runCalls = 0;
		io.run = (async () => {
			runCalls += 1;
			if (runCalls === 1) {
				// The designer writes the plan into the worktree.
				mkdirSync(join(worktree, config.dir, "plans"), { recursive: true });
				writeFileSync(
					join(worktree, config.dir, "plans", `${issue}.md`),
					"# Plan\n",
					"utf-8",
				);
				const designMarker = markerPath(`${issue}.design`);
				mkdirSync(dirname(designMarker), { recursive: true });
				writeFileSync(designMarker, "", "utf-8");
				return { commits: [], stdout: "plan written" };
			}

			const phase = runCalls === 2 ? "implement" : "review";
			const phaseMarker = markerPath(`${issue}.${phase}`);
			mkdirSync(dirname(phaseMarker), { recursive: true });
			writeFileSync(phaseMarker, phase === "review" ? "APPROVED\n" : "", "utf-8");
			return { commits: [{ sha: "c1" }], stdout: "ok" };
		}) as unknown as typeof io.run;

		await runSingleIssue(issue, "model", "low", {
			agentBackend: "dirac",
			baseRef: "main",
			resume: true,
			worktree,
		});

		const relative = `${config.dir}/plans/${issue}.md`;
		const staged = gitCalls.some((args) => args[0] === "add" && args.includes(relative));
		const committed = gitCalls.some(
			(args) =>
				args[0] === "commit" && args.some((arg) => arg.startsWith("docs(sandcastle)")),
		);
		const checkedIgnore = gitCalls.some((args) => args[0] === "check-ignore");
		assert.equal(checkedIgnore, true, "the plan commit checks whether the path is gitignored");
		assert.equal(staged, true, "the plan was staged by its own path");
		assert.equal(committed, true, "the plan was committed on the issue branch");

		cleanupIssueArtifacts(issue);
		rmSync(worktree, { force: true, recursive: true });
	});

	test("runSingleIssue commits a gitignored plan anyway", async () => {
		/*
		 * A base whose .gitignore still says `.sandcastle/**` with no `!.sandcastle/plans/**`
		 * negation makes `git status --porcelain` print nothing for the plan, which is
		 * indistinguishable from "already committed". Reporting the skip left the batch member
		 * without a plan — the state the whole ui-wiring-work chain was in — so the commit must
		 * happen anyway, with `-f`, and say that it did.
		 */
		const issue = uniqueIssue();
		const worktree = join(tmpRoot, `run-plan-ignored-${issue}`);
		mkdirSync(worktree, { recursive: true });
		const relativePath = `${config.dir}/plans/${issue}.md`;

		const gitCalls: Array<Array<string>> = [];
		const warnings: Array<string> = [];
		const originalWarn = console.warn;
		console.warn = (...args: Array<unknown>) => {
			warnings.push(args.map(String).join(" "));
		};

		gitStub({
			file: (args) => {
				if (args[0] === "rev-list") {
					return "1";
				}

				gitCalls.push([...args]);
				if (args[0] === "worktree" && args[1] === "list") {
					return `worktree ${worktree}\nbranch refs/heads/sandcastle/issue-${issue}\n`;
				}

				if (args[0] === "rev-parse") {
					return "abc1234567890";
				}

				// Empty stdout means "ignored" for `check-ignore --quiet`.
				if (args[0] === "check-ignore") {
					return "";
				}

				if (args[0] === "status") {
					return "";
				}

				return "";
			},
			sync: (command) => {
				if (command.includes("gh issue view")) {
					return JSON.stringify({ labels: [], title: "Test issue title" });
				}

				return "";
			},
		});

		let runCalls = 0;
		io.run = (async () => {
			runCalls += 1;
			if (runCalls === 1) {
				mkdirSync(join(worktree, config.dir, "plans"), { recursive: true });
				writeFileSync(
					join(worktree, config.dir, "plans", `${issue}.md`),
					"# Plan\n",
					"utf-8",
				);
				const designMarker = markerPath(`${issue}.design`);
				mkdirSync(dirname(designMarker), { recursive: true });
				writeFileSync(designMarker, "", "utf-8");
				return { commits: [], stdout: "plan written" };
			}

			const phase = runCalls === 2 ? "implement" : "review";
			const phaseMarker = markerPath(`${issue}.${phase}`);
			mkdirSync(dirname(phaseMarker), { recursive: true });
			writeFileSync(phaseMarker, phase === "review" ? "APPROVED\n" : "", "utf-8");
			return { commits: [{ sha: "c1" }], stdout: "ok" };
		}) as unknown as typeof io.run;

		try {
			await runSingleIssue(issue, "model", "low", {
				agentBackend: "dirac",
				baseRef: "main",
				resume: true,
				worktree,
			});
		} finally {
			console.warn = originalWarn;
		}

		const forced = gitCalls.some(
			(args) => args[0] === "add" && args.includes("-f") && args.includes(relativePath),
		);
		const committed = gitCalls.some(
			(args) =>
				args[0] === "commit" && args.some((arg) => arg.startsWith("docs(sandcastle)")),
		);
		assert.equal(forced, true, "a gitignored plan is staged with -f");
		assert.equal(committed, true, "a gitignored plan is still committed");
		assert.equal(
			warnings.some((line) => line.includes("committed it anyway")),
			true,
			"the ignored base is reported even though the commit happened",
		);

		cleanupIssueArtifacts(issue);
		rmSync(worktree, { force: true, recursive: true });
	});

	test("runSingleIssue attributes a resumed implement failure to implement, not review", async () => {
		const issue = uniqueIssue();
		const worktree = join(tmpRoot, `run-attr-${issue}`);
		mkdirSync(worktree, { recursive: true });

		gitStub({
			file: (args) => {
				if (args[0] === "rev-list") {
					return "1";
				}

				if (args[0] === "worktree" && args[1] === "list") {
					return `worktree ${worktree}\nbranch refs/heads/sandcastle/issue-${issue}\n`;
				}

				if (args[0] === "rev-parse") {
					return "abc1234567890";
				}

				if (args[0] === "status") {
					return "";
				}

				return "";
			},
			sync: (command) => {
				if (command.includes("gh issue view")) {
					return JSON.stringify({ labels: [], title: "Test issue title" });
				}

				if (command.includes("fetch-places") || command.includes("pnpm setup")) {
					return "";
				}

				return "";
			},
		});

		let runCalls = 0;
		io.run = (async () => {
			runCalls += 1;
			mkdirSync(join(worktree, ".sandcastle", "plans"), { recursive: true });
			writeFileSync(join(worktree, ".sandcastle", "plans", `${issue}.md`), "# Plan", "utf-8");
			if (runCalls === 1) {
				const designMarker = markerPath(`${issue}.design`);
				mkdirSync(dirname(designMarker), { recursive: true });
				writeFileSync(designMarker, "", "utf-8");
				return { commits: [], stdout: "plan written" };
			}

			throw new Error("implementer crashed");
		}) as unknown as typeof io.run;

		await assert.rejects(
			async () =>
				runSingleIssue(issue, "model", "low", {
					agentBackend: "dirac",
					baseRef: "main",
					resume: true,
					worktree,
				}),
			/implementer crashed/,
		);

		const state = readState(issue);
		assert.equal(state?.phases.design.status, "done");
		assert.equal(state?.phases.implement.status, "failed");
		assert.equal(state?.phases.review.status, "skipped");
		assert.match(state?.lastError ?? "", /implementer crashed/);

		cleanupIssueArtifacts(issue);
		rmSync(worktree, { force: true, recursive: true });
	});

	test("implement phase offers a pre-seeded session id as resumeSession", async () => {
		const issue = uniqueIssue();
		const worktree = join(tmpRoot, `run-resume-${issue}`);
		mkdirSync(worktree, { recursive: true });

		gitStub({
			file: (args) => {
				if (args[0] === "rev-list") {
					return "1";
				}

				if (args[0] === "worktree" && args[1] === "list") {
					return `worktree ${worktree}\nbranch refs/heads/sandcastle/issue-${issue}\n`;
				}

				if (args[0] === "rev-parse") {
					return "abc1234567890";
				}

				if (args[0] === "status") {
					return "";
				}

				return "";
			},
			sync: (command) => {
				if (command.includes("gh issue view")) {
					return JSON.stringify({ labels: [], title: "Test issue title" });
				}

				if (command.includes("fetch-places") || command.includes("pnpm setup")) {
					return "";
				}

				return "";
			},
		});

		// A prior attempt of this phase died after announcing its session id.
		saveSession(`${issue}.implement`, { backend: "dirac", sessionId: "task-777" });

		const resumeOptionsSeen: Array<string | undefined> = [];
		let runCalls = 0;
		io.run = (async (options: { resumeSession?: string }) => {
			runCalls += 1;
			resumeOptionsSeen.push(options.resumeSession);
			if (runCalls === 1) {
				mkdirSync(join(worktree, ".sandcastle", "plans"), { recursive: true });
				writeFileSync(
					join(worktree, ".sandcastle", "plans", `${issue}.md`),
					"# Plan",
					"utf-8",
				);
				const designMarker = markerPath(`${issue}.design`);
				mkdirSync(dirname(designMarker), { recursive: true });
				writeFileSync(designMarker, "", "utf-8");
				return { commits: [], stdout: "plan written" };
			}

			// The implement attempt rejects; with retries capped at 0 the phase fails.
			throw new Error("implementer crashed");
		}) as unknown as typeof io.run;

		await assert.rejects(
			async () =>
				runSingleIssue(issue, "model", "low", {
					agentBackend: "dirac",
					baseRef: "main",
					resume: true,
					worktree,
				}),
			/implementer crashed/,
		);

		// Design (attempt 1) had no stored session; implement (attempt 2) resumed task-777.
		assert.deepEqual(resumeOptionsSeen, [undefined, "task-777"]);

		clearSession(`${issue}.implement`);
		cleanupIssueArtifacts(issue);
		rmSync(worktree, { force: true, recursive: true });
	});

	test("single session chains all three phases through one session id", async () => {
		const issue = uniqueIssue();
		const worktree = join(tmpRoot, `run-single-session-${issue}`);
		mkdirSync(worktree, { recursive: true });

		gitStub({
			file: (args) => {
				if (args[0] === "rev-list") {
					return "1";
				}

				if (args[0] === "worktree" && args[1] === "list") {
					return `worktree ${worktree}\nbranch refs/heads/sandcastle/issue-${issue}\n`;
				}

				if (args[0] === "rev-parse") {
					return "abc1234567890";
				}

				if (args[0] === "status") {
					return "";
				}

				return "";
			},
			sync: (command) => {
				if (command.includes("gh issue view")) {
					return JSON.stringify({ labels: [], title: "Test issue title" });
				}

				if (command.includes("fetch-places") || command.includes("pnpm setup")) {
					return "";
				}

				return "";
			},
		});

		/*
		 * The agent announces a fresh session id on its first turn and the same id again while
		 * resuming. `runSessioned` reads it from the capture, which the stream feeds — so a fake run
		 * has to deliver the id the way a real backend would, as a raw stream event.
		 */
		const resumeOptionsSeen: Array<string | undefined> = [];
		let runCalls = 0;
		io.run = (async (options: {
			logging?: { onAgentStreamEvent?: (event: { line: string; type: string }) => void };
			resumeSession?: string;
		}) => {
			runCalls += 1;
			resumeOptionsSeen.push(options.resumeSession);

			const marker =
				runCalls === 1
					? markerPath(`${issue}.design`)
					: runCalls === 2
						? markerPath(`${issue}.implement`)
						: markerPath(`${issue}.review`);

			if (runCalls === 1) {
				mkdirSync(join(worktree, ".sandcastle", "plans"), { recursive: true });
				writeFileSync(
					join(worktree, ".sandcastle", "plans", `${issue}.md`),
					"# Plan",
					"utf-8",
				);
			}

			/* A real backend announces the session early in the stream; the capture persists it. */
			options.logging?.onAgentStreamEvent?.({
				type: "raw",
				line: JSON.stringify({ type: "task_started", taskId: "session-shared" }),
			});
			mkdirSync(dirname(marker), { recursive: true });
			writeFileSync(
				marker,
				marker.endsWith(".review.completed") ? "APPROVED\n" : "",
				"utf-8",
			);
			return { commits: [], stdout: "ok" };
		}) as unknown as typeof io.run;

		await runSingleIssue(issue, "model", "low", {
			agentBackend: "dirac",
			baseRef: "main",
			singleSession: true,
			worktree,
		});

		/*
		 * The contract: design starts the conversation, and implement and review both resume the id
		 * it captured. Three fresh sessions would mean the mode did nothing.
		 */
		assert.equal(resumeOptionsSeen[0], undefined, "design must start a fresh session");
		assert.equal(
			resumeOptionsSeen[1],
			"session-shared",
			"implement must resume design's session",
		);
		assert.equal(resumeOptionsSeen[2], "session-shared", "review must resume the same session");

		const state = readState(issue);
		assert.equal(state?.phases.design.status, "done");
		assert.equal(state?.phases.implement.status, "done");
		assert.equal(state?.phases.review.status, "done");

		clearSession(`${issue}.session`);
		cleanupIssueArtifacts(issue);
		rmSync(worktree, { force: true, recursive: true });
	});

	test("split mode keeps one session per phase", async () => {
		const issue = uniqueIssue();
		const worktree = join(tmpRoot, `run-split-${issue}`);
		mkdirSync(worktree, { recursive: true });

		gitStub({
			file: (args) => {
				if (args[0] === "rev-list") {
					return "1";
				}

				if (args[0] === "worktree" && args[1] === "list") {
					return `worktree ${worktree}\nbranch refs/heads/sandcastle/issue-${issue}\n`;
				}

				if (args[0] === "rev-parse") {
					return "abc1234567890";
				}

				return "";
			},
			sync: (command) => {
				if (command.includes("gh issue view")) {
					return JSON.stringify({ labels: [], title: "Test issue title" });
				}

				return "";
			},
		});

		const resumeOptionsSeen: Array<string | undefined> = [];
		let runCalls = 0;
		io.run = (async (options: {
			logging?: { onAgentStreamEvent?: (event: { line: string; type: string }) => void };
			resumeSession?: string;
		}) => {
			runCalls += 1;
			resumeOptionsSeen.push(options.resumeSession);

			const marker =
				runCalls === 1
					? markerPath(`${issue}.design`)
					: runCalls === 2
						? markerPath(`${issue}.implement`)
						: markerPath(`${issue}.review`);

			if (runCalls === 1) {
				mkdirSync(join(worktree, ".sandcastle", "plans"), { recursive: true });
				writeFileSync(
					join(worktree, ".sandcastle", "plans", `${issue}.md`),
					"# Plan",
					"utf-8",
				);
			}

			options.logging?.onAgentStreamEvent?.({
				type: "raw",
				line: JSON.stringify({
					type: "task_started",
					taskId: `session-${String(runCalls)}`,
				}),
			});
			mkdirSync(dirname(marker), { recursive: true });
			writeFileSync(
				marker,
				marker.endsWith(".review.completed") ? "APPROVED\n" : "",
				"utf-8",
			);
			return { commits: [], stdout: "ok" };
		}) as unknown as typeof io.run;

		await runSingleIssue(issue, "model", "low", {
			agentBackend: "dirac",
			baseRef: "main",
			worktree,
		});

		/*
		 * Capture really ran — each phase stored its own id — so the assertion below is about the
		 * scopes staying separate rather than about capture quietly failing.
		 */
		assert.notEqual(resumableSession(`${issue}.design`, "dirac"), undefined);
		assert.notEqual(resumableSession(`${issue}.implement`, "dirac"), undefined);
		assert.notEqual(resumableSession(`${issue}.review`, "dirac"), undefined);

		/* Every phase starts its own conversation: the per-phase scopes never see each other's id. */
		assert.deepEqual(resumeOptionsSeen, [undefined, undefined, undefined]);

		for (const phase of ["design", "implement", "review"]) {
			clearSession(`${issue}.${phase}`);
		}

		cleanupIssueArtifacts(issue);
		rmSync(worktree, { force: true, recursive: true });
	});

	test("a requested single session on a non-resumable backend degrades with a warning", async () => {
		const issue = uniqueIssue();
		const worktree = join(tmpRoot, `run-degrade-${issue}`);
		mkdirSync(worktree, { recursive: true });

		gitStub({
			file: (args) => {
				if (args[0] === "rev-list") {
					return "1";
				}

				if (args[0] === "worktree" && args[1] === "list") {
					return `worktree ${worktree}\nbranch refs/heads/sandcastle/issue-${issue}\n`;
				}

				if (args[0] === "rev-parse") {
					return "abc1234567890";
				}

				return "";
			},
			sync: (command) => {
				if (command.includes("gh issue view")) {
					return JSON.stringify({ labels: [], title: "Test issue title" });
				}

				return "";
			},
		});

		const resumeOptionsSeen: Array<string | undefined> = [];
		let runCalls = 0;
		io.run = (async (options: { resumeSession?: string }) => {
			runCalls += 1;
			resumeOptionsSeen.push(options.resumeSession);

			const marker =
				runCalls === 1
					? markerPath(`${issue}.design`)
					: runCalls === 2
						? markerPath(`${issue}.implement`)
						: markerPath(`${issue}.review`);

			if (runCalls === 1) {
				mkdirSync(join(worktree, ".sandcastle", "plans"), { recursive: true });
				writeFileSync(
					join(worktree, ".sandcastle", "plans", `${issue}.md`),
					"# Plan",
					"utf-8",
				);
			}

			mkdirSync(dirname(marker), { recursive: true });
			writeFileSync(
				marker,
				marker.endsWith(".review.completed") ? "APPROVED\n" : "",
				"utf-8",
			);
			return { commits: [], stdout: "ok" };
		}) as unknown as typeof io.run;

		const warnings: Array<string> = [];
		const originalWarn = console.warn;
		console.warn = (...args: Array<unknown>) => {
			warnings.push(args.map(String).join(" "));
		};

		try {
			await runSingleIssue(issue, "model", "low", {
				agentBackend: "pi",
				baseRef: "main",
				singleSession: true,
				steps: undefined,
				worktree,
			});
		} finally {
			console.warn = originalWarn;
		}

		assert.match(
			warnings.join("\n"),
			/cannot resume a session/u,
			"a chain that cannot happen must say so",
		);
		assert.deepEqual(
			resumeOptionsSeen,
			[undefined, undefined, undefined],
			"the phases run split rather than pretending to chain",
		);

		cleanupIssueArtifacts(issue);
		rmSync(worktree, { force: true, recursive: true });
	});

	test("runAll handles empty plan and concurrent failures", async () => {
		stubRun(
			{
				output: { issues: [] },
			},
			[markerPath("planner")],
		);
		await runAll("m", "dirac", "low", 1);

		stubRun(
			{
				output: {
					issues: [
						{ branch: "b1", id: uniqueIssue("8"), title: "one" },
						{ branch: "b2", id: uniqueIssue("8"), title: "two" },
					],
				},
			},
			[markerPath("planner")],
		);

		const originalRunSingle = runSingleIssue;
		// Force failures by making validate worktree fail through missing git stubs.
		gitStub({
			file: () => {
				throw new Error("no git");
			},
			sync: () => {
				throw new Error("no sync");
			},
		});
		await runAll("m", "dirac", "low", 2);
		void originalRunSingle;
		rmSync(markerPath("planner"), { force: true });
	});
});
