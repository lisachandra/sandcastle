/* Rolling grouped execution beneath one unchanged integration batch. */
import { Output, StructuredOutputError } from "@ai-hero/sandcastle";
import { appendFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { retainedChangesMatch, worktreeChanges } from "./changes.js";

import { cancellation } from "../cancel.js";
import type { CliOptions } from "../cli.js";
import {
	branchTip,
	dirtyPaths,
	ensureLocalBranch,
	git,
	isAncestor,
	issueBranch,
	resolveCommit,
} from "../git.js";
import { worktreePlanPath } from "../evaluate.js";
import { formatRunStarted } from "../logging.js";
import { InvalidReviewVerdictError, markerPath, readReviewVerdict } from "../markers.js";
import { runPhase } from "../phase.js";
import { queueRulesForPrompt } from "../prompts/queue.js";
import { skillsForPrompt } from "../prompts/skills.js";
import { fetchLiveQueueState } from "../queue/live.js";
import { readQueueManifest } from "../queue/manifest.js";
import { ConfigReloader, launchSelection, watchStep } from "../reload.js";
import { publishReviewedBackup } from "../reviewedBackup.js";
import { config, io, logsDir, repoRoot, stateRoot, worktreePathForBranch } from "../runtime.js";
import { processSequentialIssue } from "../sequential.js";
import { assertCommitSigned, readCommitSigningPolicy, signingArgs } from "../signing.js";
import { isIssueApproved, isIssueComplete, readState, writeState } from "../state.js";
import { backendSupportsResume } from "../types.js";
import {
	createIssueSandbox,
	removeWorktree,
	resolveSetupOutput,
	sandboxProvider,
	setupWorktree,
} from "../worktree.js";
import {
	assertGroupCheckpoints,
	type GroupLedger,
	groupLedgerPath,
	groupSelectionSchema,
	readGroup,
	validateGroupSelection,
	voidGroupReview,
	writeGroup,
} from "./ledger.js";

import { progress, viewer } from "../queue/viewer.js";
const templateRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../prompts");

function note(group: GroupLedger, message: string): void {
	const file = groupLog(group);
	mkdirSync(dirname(file), { recursive: true });
	appendFileSync(file, `\n[${formatRunStarted()}] ${message}\n`);
	if (!viewer() && (!progress() || process.connected)) {
		console.log(message);
	}
}
function groupLog(group: GroupLedger): string {
	return resolve(logsDir, `group-${group.id}.log`);
}
function activeGroup(batch: string): GroupLedger | undefined {
	const directory = resolve(stateRoot, config.dir, "execution");
	if (!existsSync(directory)) {
		return undefined;
	}
	const groups = readdirSync(directory)
		.filter((file) => file.startsWith(`${batch}-`) && file.endsWith(".json"))
		.map((file) => readGroup(file.slice(0, -5)))
		.filter(
			(group): group is GroupLedger =>
				group !== undefined && group.batch === batch && group.status !== "cleaned",
		);
	const unfinished = groups.filter(
		(group) =>
			group.status !== "published" ||
			group.lastError !== undefined ||
			(group.cleanupPending === true && group.retainedChanges === undefined),
	);
	if (unfinished.length > 1) {
		throw new Error(`Multiple unfinished execution groups for ${batch}`);
	}
	return unfinished[0];
}
function reloaderFor(options: CliOptions): ConfigReloader {
	return new ConfigReloader(
		launchSelection({
			agentBackend: options.agentBackend,
			effort: options.effort,
			model: options.model,
			queueProfile: options.queueProfile,
			steps: options.stepOverrides,
		}),
	);
}
function validateBackend(options: CliOptions): void {
	if (
		options.singleSession === false ||
		options.phase ||
		options.force ||
		options.noResume ||
		options.worktree
	) {
		throw new Error(
			"Grouped execution requires resumable all-phase execution in its own worktree",
		);
	}
	for (const phase of ["planner", "design", "implement", "review"] as const) {
		if (
			!backendSupportsResume(options.steps[phase].agentBackend) ||
			options.steps[phase].agentBackend !== options.steps.design.agentBackend
		) {
			throw new Error("Grouped phases require one resumable backend (zcode or dirac)");
		}
	}
}
function checkReady(order: Array<string>, members: Array<string>): void {
	const live = fetchLiveQueueState({
		numbers: new Set(members),
		readyLabel: config.labels.readyForAgent,
		humanLabel: config.labels.readyForHuman,
	});
	for (const number of members) {
		const issue = live.issues.get(number);
		if (
			!issue?.found ||
			issue.state !== "OPEN" ||
			!issue.ready ||
			issue.doubleState ||
			issue.wayfinder
		) {
			throw new Error(`#${number} is not agent-ready`);
		}
		const position = order.indexOf(number);
		for (const blocker of issue.openBlockers) {
			const blockerPosition = order.indexOf(blocker);
			if (blockerPosition < 0 || blockerPosition >= position) {
				throw new Error(`#${number} has unsatisfied blocker #${blocker}`);
			}
		}
	}
}
async function planGroup(
	group: GroupLedger,
	_options: CliOptions,
	reloader: ConfigReloader,
): Promise<void> {
	if (group.selection) {
		return;
	}
	progress()?.({ stage: "Planning" });
	note(
		group,
		`Planning execution group ${group.id}; target ${config.execution.groupSize.target}, maximum ${config.execution.groupSize.max}`,
	);
	const bodies = group.candidates.map(
		(number) =>
			JSON.parse(
				io
					.execFileSync(
						"gh",
						["issue", "view", number, "--json", "number,title,body,comments,labels"],
						{ cwd: repoRoot, encoding: "utf8" },
					)
					.toString(),
			) as unknown,
	);
	let diagnostic = "";
	// The catch retries schema/membership failures; provider failures use runPhase retries.
	// oxlint-disable-next-line no-unreachable-loop -- The validation catch continues the bounded loop.
	for (let attempt = 0; attempt < 3; attempt++) {
		const sandbox = await createIssueSandbox(group.branch, undefined, group.base.commit);
		let output: unknown;
		let outputError: StructuredOutputError | undefined;
		try {
			await runPhase(
				`group planner ${group.id}`,
				() => ({
					logPath: groupLog(group),
					digest: false,
					completionContext: {
						before: "the schema-valid <selection> JSON object is supplied",
					},
					marker: markerPath(`${group.id}.planner`),
					name: `group planner ${group.id}`,
					promptFile: resolve(templateRoot, "plan-group.md"),
					promptArgs: {
						ISSUES: JSON.stringify(bodies),
						TARGET: String(config.execution.groupSize.target),
						MAX: String(config.execution.groupSize.max),
						DIAGNOSTIC: diagnostic,
					},
					run: async (runOptions) => {
						const result = await io.run({
							...runOptions,
							cwd: sandbox.worktreePath,
							sandbox: sandboxProvider,
							branchStrategy: { type: "head" },
							output: Output.object({
								schema: groupSelectionSchema,
								tag: "selection",
							}),
						});
						({ output } = result);
						return result;
					},
					scope: `${group.id}.session`,
					sessionScope: `${group.id}.session`,
					selection: reloader.step("planner"),
					watchConfig: watchStep(reloader, "planner"),
				}),
				2,
			);
		} catch (err) {
			if (!(err instanceof StructuredOutputError)) {
				throw err;
			}
			outputError = err;
		} finally {
			await sandbox.close();
		}
		try {
			// A commit landing during planning does not void a valid selection; only the agent's
			// explicit replan does.
			if (await reconcileChanges(group, sandbox.worktreePath, "planner", reloader)) {
				diagnostic =
					"Reconciliation asked for a new selection; select again against the current worktree.";
				continue;
			}
			if (outputError) {
				throw new Error(`${outputError.message}: ${JSON.stringify(outputError.cause)}`);
			}
			const selection = groupSelectionSchema.parse(output);
			validateGroupSelection(selection, group.candidates, config.execution.groupSize);
			group.selection = selection;
			group.status = "running";
			writeGroup(group);
			return;
		} catch (err) {
			diagnostic = String(err);
			note(group, `Planner output refused: ${diagnostic}`);
			continue;
		}
	}
	throw new Error(`Group planner failed validation: ${diagnostic}`);
}
/** Requires every member's ordinary per-issue plan and commits them in one runner-owned commit. */
function commitMemberPlans(members: Array<string>, worktree: string): void {
	const names = members.map((member) => `#${member}`).join(", ");
	const missing = members.filter((member) => !existsSync(worktreePlanPath(worktree, member)));
	if (missing.length > 0) {
		const listed = missing.map((member) => `#${member}`).join(", ");
		throw new Error(
			`Group design left no plan for ${listed}; write each at ${worktreePlanPath(worktree, "<issue>")} and resume.`,
		);
	}
	const plans = members.map((member) => `${config.dir}/plans/${member}.md`);
	git(["add", "-f", "--", ...plans], worktree);
	if (git(["diff", "--cached", "--name-only", "--", ...plans], worktree) !== "") {
		const policy = readCommitSigningPolicy(worktree);
		const subject = `docs(sandcastle): add plans for ${names}`;
		git(["commit", ...signingArgs(policy), "-m", subject, "--", ...plans], worktree);
		assertCommitSigned(subject, policy, worktree);
	}
}
async function executeGroup(
	group: GroupLedger,
	options: CliOptions,
	reloader: ConfigReloader,
): Promise<void> {
	const members = group.selection!.issues;
	const order =
		readQueueManifest().sequences.find((batch) => batch.name === group.batch)?.issues ?? [];
	const start = order.indexOf(members[0]!);
	if (start < 0 || members.some((member, i) => order[start + i] !== member)) {
		throw new Error("Active group's membership moved; refusing a stale execution plan");
	}
	checkReady(order, members);
	const sandbox = await createIssueSandbox(group.branch, undefined, group.base.commit);
	const worktree = sandbox.worktreePath;
	const labels = members.flatMap((number) => {
		const issue = JSON.parse(
			io
				.execFileSync("gh", ["issue", "view", number, "--json", "labels"], {
					cwd: repoRoot,
					encoding: "utf8",
				})
				.toString(),
		) as { labels: Array<{ name: string }> };
		return issue.labels.map((label) => label.name);
	});
	if (!group.setupDone) {
		group.setupError = setupWorktree(worktree, {
			ignoreSetup: options.ignoreSetup,
			skipSetup: options.skipSetup,
			output: resolveSetupOutput(options.setupOutput, "log"),
			logPath: groupLog(group),
			emit: (line) => note(group, line),
		});
		group.setupDone = true;
		writeGroup(group);
	}
	const planPaths = members.map(
		(member) => `- #${member}: ${worktreePlanPath(worktree, member)}`,
	);
	const checkpointCommand = `${JSON.stringify(process.execPath)} ${JSON.stringify(resolve(dirname(fileURLToPath(import.meta.url)), "../main.js"))} group-checkpoint --group ${group.id}`;
	try {
		for (const phase of ["design", "implement", "review"] as const) {
			if (cancellation.requested()) {
				throw new Error("Grouped execution cancelled; worktree preserved");
			}
			if (phase === "review" && group.phases.review && reviewNeedsRerun(group, worktree)) {
				note(
					group,
					"Review verdict is missing or the blocked tree changed; reviewing what changed.",
				);
				voidGroupReview(group);
				group.status = "running";
			}
			if (group.phases[phase]) {
				if (phase === "implement") {
					assertGroupCheckpoints(group, "implement");
				}
				continue;
			}
			if (phase === "review") {
				// A replacement review voids the verdict it replaces before it starts.
				delete group.reviewVerdict;
				writeGroup(group);
			}
			const memberNames = members.map((number) => `#${number}`).join(", ");
			const report = progress();
			const update = (): void => {
				const checkpoints =
					phase === "design" ? undefined : readGroup(group.id)?.checkpoints;
				const count =
					phase === "design"
						? 0
						: members.filter((member) => checkpoints?.[member]?.[phase]).length;
				report?.({
					stage:
						phase === "design"
							? `Design · ${memberNames}`
							: `${phase === "review" ? "Review" : "Implement"} · ${count}/${members.length} checked · ${memberNames}`,
				});
			};
			if (report) {
				update();
			}
			note(group, `Starting ${phase}: ${memberNames}`);
			const timer =
				report && phase !== "design"
					? setInterval(() => {
							try {
								update();
							} catch {
								/* A concurrent checkpoint write can be retried on the next tick. */
							}
						}, 5000).unref()
					: undefined;
			try {
				await runPhase(
					`group ${group.id} ${phase}`,
					() => ({
						...(phase === "review" ? { completionContext: { verdict: true } } : {}),
						logPath: groupLog(group),
						digest: false,
						marker: markerPath(`${group.id}.${phase}`),
						name: `${phase} group ${group.id}`,
						promptFile: resolve(templateRoot, `${phase}-group.md`),
						promptArgs: {
							GROUP: group.id,
							BATCH: group.batch,
							ISSUES: members.map((member) => `#${member}`).join(", "),
							BOUNDARY: group.selection!.boundary,
							PLAN_PATHS: planPaths.join("\n"),
							REVIEW_SCOPE: reviewScope(group, worktree),
							BASE_REF: group.base.commit,
							CHECKPOINT: checkpointCommand,
							LEDGER: groupLedgerPath(group.id),
							SETUP_NOTE: group.setupError ?? "Setup succeeded",
							SKILLS: skillsForPrompt(phase, labels),
							QUEUE_RULES: queueRulesForPrompt({ batch: group.batch }),
						},
						run: sandbox.run,
						scope: `${group.id}.session`,
						sessionScope: `${group.id}.session`,
						selection: group.selections?.[phase] ?? reloader.step(phase),
						watchConfig: watchStep(reloader, phase),
					}),
					2,
				);
			} finally {
				clearInterval(timer);
			}
			const verdict =
				phase === "review"
					? readReviewVerdict(markerPath(`${group.id}.review`))
					: undefined;
			if (phase === "review" && verdict === undefined) {
				throw new InvalidReviewVerdictError(`review group ${group.id}`);
			}
			// Plans are committed before reconciliation so they never read as uncommitted dirt.
			if (phase === "design") {
				commitMemberPlans(members, worktree);
			}
			/*
			 * A blocked review owes no member checkpoints, so its reconciliation must not demand them:
			 * the distinct context keeps the final-HEAD checkpoint assertion for approvals only.
			 */
			const context = verdict === "BLOCKED" ? "review-blocked" : phase;
			if (await reconcileChanges(group, worktree, context, reloader)) {
				delete group.retainedChanges;
				await reconcileChanges(group, worktree, context, reloader);
			}
			// Checkpoints are written by a separate CLI process during the phase.
			const fresh = readGroup(group.id)!;
			group.checkpoints = fresh.checkpoints;
			if (phase === "implement" || verdict === "APPROVED") {
				assertGroupCheckpoints(group, phase as "implement" | "review");
			}
			group.selections = { ...group.selections, [phase]: reloader.step(phase) };
			group.phases[phase] = true;
			if (phase === "review") {
				group.reviewVerdict = verdict;
				group.reviewHead = resolveCommit("HEAD", worktree);
				delete group.priorReview;
				if (verdict === "APPROVED") {
					group.status = "reviewed";
				}
			}
			writeGroup(group);
			if (verdict === "BLOCKED") {
				throw new Error(
					`Execution group ${group.id} review is BLOCKED; members are not published. ` +
						"Commit corrections in the group worktree and resume to review again.",
				);
			}
		}
	} finally {
		await sandbox.close();
	}
}
const reconciliationSchema = z.object({
	paths: z.array(z.object({ path: z.string().min(1), reason: z.string().min(1) })),
	replan: z.boolean(),
});

/** Matches `planGroup`'s cap: one initial attempt plus two corrective retries. */
const reconcileAttempts = 3;

async function reconcileChanges(
	group: GroupLedger,
	worktree: string,
	context: string,
	reloader: ConfigReloader,
): Promise<boolean> {
	let diagnostic = "";
	let replan = false;
	for (let attempt = 0; attempt < reconcileAttempts; attempt++) {
		if (cancellation.requested()) {
			throw new Error("Reconciliation cancelled; worktree preserved");
		}

		const before = worktreeChanges(worktree);
		if (!before && diagnostic === "") {
			delete group.retainedChanges;
			group.checkpoints = readGroup(group.id)?.checkpoints ?? group.checkpoints;
			if (context === "review") {
				assertGroupCheckpoints(group, "review");
			}
			writeGroup(group);
			return false;
		}
		if (before && diagnostic === "" && retainedChangesMatch(before, group.retainedChanges)) {
			return replan;
		}
		progress()?.({ stage: "Reconciling changes" });
		note(
			group,
			`Reconciling uncommitted changes (${context}): ${before?.paths.join(", ") ?? "clean; evidence correction required"}`,
		);
		let output: unknown;
		try {
			await runPhase(
				`reconcile ${group.id}`,
				() => ({
					logPath: groupLog(group),
					digest: false,
					marker: markerPath(`${group.id}.reconcile`),
					name: `reconcile group ${group.id}`,
					completionContext: {
						before: "all remaining paths are assessed and the reconciliation JSON is supplied",
					},
					promptFile: resolve(templateRoot, "reconcile-group.md"),
					promptArgs: {
						GROUP: group.id,
						CONTEXT: context,
						CHANGES: JSON.stringify(
							before ?? {
								head: resolveCommit("HEAD", worktree),
								paths: [],
								status: "",
							},
						),
						DIAGNOSTIC: diagnostic,
						MEMBERS: JSON.stringify(group.selection?.issues ?? []),
						CHECKPOINT: `${JSON.stringify(process.execPath)} ${JSON.stringify(resolve(dirname(fileURLToPath(import.meta.url)), "../main.js"))} group-checkpoint --group ${group.id}`,
					},
					run: async (options) => {
						const result = await io.run({
							...options,
							cwd: worktree,
							sandbox: sandboxProvider,
							branchStrategy: { type: "head" },
							output: Output.object({
								schema: reconciliationSchema,
								tag: "reconciliation",
							}),
						});
						({ output } = result);
						return result;
					},
					scope: `${group.id}.session`,
					sessionScope: `${group.id}.session`,
					selection: reloader.step(context === "planner" ? "planner" : "review"),
				}),
				2,
			);
			const decision = reconciliationSchema.parse(output);
			replan ||= decision.replan;
			const after = worktreeChanges(worktree);
			if (after) {
				const approval = { ...after, paths: decision.paths };
				if (!retainedChangesMatch(after, approval)) {
					throw new Error("Assess every remaining dirty path exactly once");
				}
				// A changed dirty tree must be assessed again, not inherit approval of the old snapshot.
				if (before?.fingerprint !== after.fingerprint) {
					diagnostic =
						"Worktree changed during reconciliation. Inspect the new snapshot and assess it again.";
					continue;
				}
				group.retainedChanges = approval;
			} else {
				if (decision.paths.length > 0) {
					throw new Error("Assess every remaining dirty path exactly once");
				}
				delete group.retainedChanges;
			}
			group.checkpoints = readGroup(group.id)?.checkpoints ?? group.checkpoints;
			if (context === "review") {
				try {
					assertGroupCheckpoints(group, "review");
				} catch (err) {
					delete group.retainedChanges;
					diagnostic = `${String(err)}. Refresh every member review checkpoint at final HEAD before finishing reconciliation.`;
					continue;
				}
			}
			writeGroup(group);
			return replan;
		} catch (err) {
			if (
				!(err instanceof StructuredOutputError) &&
				!(err instanceof z.ZodError) &&
				!(
					err instanceof Error &&
					err.message === "Assess every remaining dirty path exactly once"
				)
			) {
				throw err;
			}
			diagnostic =
				err instanceof StructuredOutputError
					? `${err.message}: ${JSON.stringify(err.cause)}`
					: String(err);
			note(group, `Reconciliation needs correction: ${diagnostic}`);
		}
	}
	if (cancellation.requested()) {
		throw new Error("Reconciliation cancelled; worktree preserved");
	}
	throw new Error(
		`Reconciliation failed after ${String(reconcileAttempts)} attempts: ${diagnostic}`,
	);
}

/**
 * Whether a finished group review has to run again before the group can advance.
 *
 * A legacy review recorded no verdict, so it never authorized anything and runs again. A BLOCKED
 * review runs again only once the tree it judged has moved — corrections committed since — so a
 * deliberate rejection is never retried as if it were a failure.
 */
function reviewNeedsRerun(group: GroupLedger, worktree: string): boolean {
	if (group.reviewVerdict === undefined) {
		return true;
	}

	return (
		group.reviewVerdict === "BLOCKED" && group.reviewHead !== resolveCommit("HEAD", worktree)
	);
}

/**
 * What the group review has to examine. After a finished review was invalidated by later commits,
 * only those commits are new: the reviewer starts from them instead of the whole combined diff.
 */
function reviewScope(group: GroupLedger, worktree: string): string {
	const prior = group.priorReview;
	if (!prior || !isAncestor(prior.head, "HEAD", worktree)) {
		return "This is the first review of this tree: review the whole combined diff.";
	}
	const verdict = `A previous review gave ${prior.verdict} at ${prior.head}; only the commits since are new.`;
	const diff = `git diff ${prior.head}..HEAD`;
	return (
		`${verdict} Start from \`${diff}\`, check what those commits touch and how they interact ` +
		"with the rest, and reuse that review's evidence for everything they leave unchanged. " +
		"Do not re-review the whole group from scratch."
	);
}

function assertApproved(group: GroupLedger): void {
	if (group.reviewVerdict !== "APPROVED") {
		throw new Error(
			`Execution group ${group.id} lacks an APPROVED review (verdict: ${group.reviewVerdict ?? "missing"})`,
		);
	}
}
export async function publishGroup(group: GroupLedger, options: CliOptions): Promise<void> {
	progress()?.({ stage: "Publishing branches" });
	const worktree = worktreePathForBranch(group.branch);
	const replan =
		existsSync(worktree) &&
		(await reconcileChanges(group, worktree, "publication", reloaderFor(options)));
	// Commits after review only re-open the review, and only for what they changed.
	if (replan || branchTip(group.branch)?.commit !== group.reviewHead) {
		note(group, "Group head moved after review; reviewing the new commits before publishing.");
		voidGroupReview(group);
		group.status = "running";
		writeGroup(group);
		await executeGroup(group, options, reloaderFor(options));
	}
	assertApproved(group);
	const head = assertGroupCheckpoints(group, "review");
	if (head !== group.reviewHead) {
		throw new Error("Group head changed after review");
	}
	const members = group.selection!.issues;
	/*
	 * Preflight every ref before creating any: never rewrite a legacy member's work. A ref this group
	 * already published fast-forwards to the newly reviewed head instead of refusing it.
	 */
	const commands: Array<string> = [];
	for (const member of members) {
		const ref = `refs/heads/${issueBranch(member)}`;
		const previous = branchTip(issueBranch(member));
		if (!previous?.local) {
			if (previous && previous.commit !== head) {
				throw new Error(`Refusing to overwrite existing branch for #${member}`);
			}
			commands.push(`create ${ref} ${head}`);
		} else if (previous.commit !== head) {
			if (readState(member)?.group?.id !== group.id || !isAncestor(previous.commit, head)) {
				throw new Error(`Refusing to overwrite existing branch for #${member}`);
			}
			commands.push(`update ${ref} ${head} ${previous.commit}`);
		}
	}
	if (commands.length > 0) {
		io.execFileSync("git", ["update-ref", "--stdin"], {
			cwd: repoRoot,
			input: `start\n${commands.join("\n")}\nprepare\ncommit\n`,
			encoding: "utf8",
		});
	}
	for (const member of members) {
		const now = new Date().toISOString();
		writeState({
			issue: member,
			branch: issueBranch(member),
			base: group.base,
			effort: options.effort,
			model: options.model,
			group: { id: group.id, batch: group.batch, head, worktree },
			phasesConfig: {
				design: group.selections?.design ?? options.steps.design,
				implement: group.selections?.implement ?? options.steps.implement,
				review: group.selections?.review ?? options.steps.review,
			},
			phases: {
				design: { status: "done", timestamp: now },
				implement: {
					status: "done",
					timestamp: now,
					extra: {
						commits: [group.checkpoints[member]!.implement!.commit],
						evidence: group.checkpoints[member]!.implement!.evidence,
					},
				},
				review: {
					status: "done",
					timestamp: now,
					extra: {
						verdict: "APPROVED",
						head,
						evidence: group.checkpoints[member]!.review!.evidence,
					},
				},
			},
		});
	}
	delete group.lastError;
	group.cleanupPending = group.cleanupPending === true || options.pushAndDelete === true;
	group.status = "published";
	writeGroup(group);
	if (group.cleanupPending) {
		publishReviewedBackup(head, group.branch, members);
		/*
		 * "May this be deleted" is not "is this spotless": the branches are already pushed, so only
		 * tracked work can be lost. `dirtyPaths` is the predicate `queue clean` and the per-member
		 * reclaim also use, and its `--untracked-files=no` status call is what makes setup-generated
		 * submodule content harmless — `pnpm setup` writes a lockfile inside a submodule the
		 * superproject still records at an unchanged commit, which full status reports as dirt that
		 * no branch can carry. Retaining for that stranded every such group as cleanup-pending.
		 */
		if (existsSync(worktree) && dirtyPaths(worktree).length > 0) {
			note(
				group,
				"All group/member branches pushed; retaining worktree with uncommitted tracked changes. Cleanup remains pending.",
			);
			return;
		}
		note(group, "All group/member branches pushed; removing shared worktree once");
		removeWorktree(worktree, { force: true });
		group.cleanupPending = false;
		group.status = "cleaned";
		writeGroup(group);
	}
}

export async function runGroupedBatch(
	batch: string,
	_initial: Array<string>,
	options: CliOptions,
	remaining?: number,
): Promise<Array<string>> {
	validateBackend(options);
	const processed: Array<string> = [];
	let { base } = options;
	let dispatched = 0;
	const reloader = reloaderFor(options);
	while (!cancellation.requested()) {
		const order = readQueueManifest().sequences.find(
			(sequence) => sequence.name === batch,
		)?.issues;
		if (!order) {
			throw new Error(`Batch ${batch} disappeared`);
		}
		const next = order.find((member) => !processed.includes(member));
		if (!next) {
			return processed;
		}
		let group = activeGroup(batch);
		const previous = readState(next);
		if (group?.candidates[0] !== next && isIssueComplete(next) && isIssueApproved(next)) {
			const tip = branchTip(issueBranch(next));
			const baseCommit = resolveCommit(base);
			if (!tip) {
				throw new Error(`Completed #${next} no longer chains from ${base}`);
			}
			if (!isAncestor(baseCommit, tip.commit)) {
				// The initial base may advance while a batch runs; member predecessors may not.
				const original = previous?.base;
				if (
					processed.length !== 0 ||
					!original?.commit ||
					original.ref !== base ||
					!isAncestor(original.commit, baseCommit) ||
					!isAncestor(original.commit, tip.commit)
				) {
					throw new Error(
						`Completed #${next} no longer chains from ${base}; verify its recorded base and predecessor ancestry before resuming`,
					);
				}
			}
			if (!tip.local && !ensureLocalBranch(issueBranch(next))) {
				throw new Error(`Could not restore completed #${next}`);
			}
			base = issueBranch(next);
			processed.push(next);
			continue;
		}
		if (previous?.group && !group) {
			throw new Error(
				`Grouped member #${next} has stale review evidence; repair its execution group before continuing`,
			);
		}
		if (!group && (previous || branchTip(issueBranch(next)))) {
			// Finish interrupted legacy work before selecting a fresh grouped suffix.
			const result = await processSequentialIssue({
				issueNumber: next,
				currentBase: base,
				index: processed.length,
				total: order.length,
				isLast: false,
				agentBackend: options.agentBackend,
				model: options.model,
				effort: options.effort,
				resume: true,
				pushAndDelete: options.pushAndDelete === true,
				ignoreSetup: options.ignoreSetup,
				skipSetup: options.skipSetup,
				singleSession: options.singleSession,
				steps: options.steps,
				stepOverrides: options.stepOverrides,
				queueProfile: options.queueProfile,
				strictChain: true,
				setupOutput: options.setupOutput,
			});
			if (result.stop) {
				throw new Error(`Legacy member #${next} did not complete`);
			}
			processed.push(next);
			base = result.nextBase;
			dispatched++;
			if (
				dispatched >= (remaining ?? Number.MAX_SAFE_INTEGER) &&
				order.some((member) => !processed.includes(member))
			) {
				throw new Error("Grouped execution budget exhausted");
			}
			continue;
		}
		if (!group) {
			const available = (remaining ?? Number.MAX_SAFE_INTEGER) - dispatched;
			if (available <= 0) {
				throw new Error("Grouped execution budget exhausted; resume the batch to continue");
			}
			const start = order.indexOf(next);
			const candidates: Array<string> = [];
			for (const member of order.slice(
				start,
				start + Math.min(config.execution.groupSize.max, available),
			)) {
				if (readState(member) || branchTip(issueBranch(member))) {
					break;
				}
				candidates.push(member);
			}
			checkReady(order, candidates);
			const id = `${batch}-${next}-${Date.now()}`;
			group = {
				version: 1,
				id,
				batch,
				branch: `sandcastle/group-${id}`,
				base: { ref: base, commit: resolveCommit(base) },
				candidates,
				phases: { design: false, implement: false, review: false },
				checkpoints: {},
				status: "planning",
				setupDone: false,
				createdAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
			};
			writeGroup(group);
		}
		if (group.selection && group.selection.issues[0] !== next) {
			throw new Error("Active execution group is not the pending batch prefix");
		}
		const current = resolveCommit(base);
		if (
			group.base.commit !== current &&
			(group.base.ref !== base || !isAncestor(group.base.commit, current))
		) {
			throw new Error("Active group base was rewritten; refusing to rebase unfinished work");
		}
		// An advanced base keeps the pinned commit; landing merges the newer base forward.
		try {
			await planGroup(group, options, reloader);
			if (
				group.selection!.issues.length >
				(remaining ?? Number.MAX_SAFE_INTEGER) - dispatched
			) {
				throw new Error("Active group exceeds remaining issue budget");
			}
			if (
				(group.status !== "reviewed" && group.status !== "published") ||
				(group.status === "reviewed" && group.reviewVerdict !== "APPROVED")
			) {
				await executeGroup(group, options, reloader);
			}
			await publishGroup(group, options);
			const members = group.selection!.issues;
			processed.push(...members);
			dispatched += members.length;
			base = issueBranch(members.at(-1)!);
		} catch (err) {
			group = readGroup(group.id) ?? group;
			group.lastError = String(err);
			writeGroup(group);
			note(group, `Stopped; resume this command. ${String(err)}`);
			throw err;
		}
	}
	throw new Error("Grouped execution cancelled; checkpoints preserved");
}
