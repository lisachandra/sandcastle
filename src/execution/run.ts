/* Rolling grouped execution beneath one unchanged integration batch. */
import { Output } from "@ai-hero/sandcastle";
import { appendFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { cancellation } from "../cancel.js";
import type { CliOptions } from "../cli.js";
import {
	branchTip,
	ensureLocalBranch,
	git,
	isAncestor,
	issueBranch,
	resolveCommit,
} from "../git.js";
import { formatRunStarted } from "../logging.js";
import { markerPath } from "../markers.js";
import { runPhase } from "../phase.js";
import { queueRulesForPrompt } from "../prompts/queue.js";
import { skillsForPrompt } from "../prompts/skills.js";
import { fetchLiveQueueState } from "../queue/live.js";
import { readQueueManifest } from "../queue/manifest.js";
import { ConfigReloader, launchSelection, watchStep } from "../reload.js";
import { config, io, logsDir, repoRoot, stateRoot, worktreePathForBranch } from "../runtime.js";
import { processSequentialIssue } from "../sequential.js";
import { assertCommitSigned, readCommitSigningPolicy, signingArgs } from "../signing.js";
import { getLatestReviewMarker, isIssueComplete, readState, writeState } from "../state.js";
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
	groupPlanSchema,
	readGroup,
	validateGroupPlan,
	writeGroup,
} from "./ledger.js";

const templateRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../prompts");

function note(group: GroupLedger, message: string): void {
	const file = groupLog(group);
	mkdirSync(dirname(file), { recursive: true });
	appendFileSync(file, `\n[${formatRunStarted()}] ${message}\n`);
	console.log(message);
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
			group.cleanupPending === true,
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
	if (group.plan) {
		return;
	}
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
		const before = resolveCommit("HEAD", sandbox.worktreePath);
		let output: unknown;
		try {
			await runPhase(
				`group planner ${group.id}`,
				() => ({
					logPath: groupLog(group),
					digest: false,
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
							output: Output.object({ schema: groupPlanSchema, tag: "plan" }),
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
		} finally {
			await sandbox.close();
		}
		try {
			if (
				resolveCommit("HEAD", sandbox.worktreePath) !== before ||
				git(["status", "--porcelain"], sandbox.worktreePath) !== ""
			) {
				throw new Error(
					"Planner changed the worktree; preserve it for inspection before resuming",
				);
			}
			const plan = groupPlanSchema.parse(output);
			validateGroupPlan(plan, group.candidates, config.execution.groupSize);
			group.plan = plan;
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
function commitGroupPlan(group: GroupLedger, worktree: string): string {
	// Keep committed plans outside configured state-directory junctions. Git cannot stage through them.
	const relative = `.sandcastle-group-plans/${group.id}.md`;
	const file = resolve(worktree, relative);
	if (existsSync(file)) {
		return file;
	}
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(
		file,
		`# Execution group ${group.id}\n\n${JSON.stringify(group.plan, null, 2)}\n`,
	);
	git(["add", "-f", "--", relative], worktree);
	if (git(["diff", "--cached", "--name-only", "--", relative], worktree) !== "") {
		const policy = readCommitSigningPolicy(worktree);
		const subject = `docs(sandcastle): plan execution group ${group.id}`;
		git(["commit", ...signingArgs(policy), "-m", subject, "--", relative], worktree);
		assertCommitSigned(subject, policy, worktree);
	}
	return file;
}
async function executeGroup(
	group: GroupLedger,
	options: CliOptions,
	reloader: ConfigReloader,
): Promise<void> {
	const members = group.plan!.issues.map((member) => member.issue);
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
	const planPath = group.phases.design
		? resolve(worktree, ".sandcastle-group-plans", `${group.id}.md`)
		: commitGroupPlan(group, worktree);
	const checkpointCommand = `${JSON.stringify(process.execPath)} ${JSON.stringify(resolve(dirname(fileURLToPath(import.meta.url)), "../main.js"))} group-checkpoint --group ${group.id}`;
	try {
		for (const phase of ["design", "implement", "review"] as const) {
			if (cancellation.requested()) {
				throw new Error("Grouped execution cancelled; worktree preserved");
			}
			if (group.phases[phase]) {
				if (phase === "implement") {
					assertGroupCheckpoints(group, "implement");
				}
				continue;
			}
			const memberNames = members.map((number) => `#${number}`).join(", ");
			note(group, `Starting ${phase}: ${memberNames}`);
			await runPhase(
				`group ${group.id} ${phase}`,
				() => ({
					logPath: groupLog(group),
					digest: false,
					marker: markerPath(`${group.id}.${phase}`),
					name: `${phase} group ${group.id}`,
					promptFile: resolve(templateRoot, `${phase}-group.md`),
					promptArgs: {
						GROUP: group.id,
						BATCH: group.batch,
						ISSUES: JSON.stringify(group.plan),
						PLAN_PATH: planPath,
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
			// Checkpoints are written by a separate CLI process during the phase.
			const fresh = readGroup(group.id)!;
			group.checkpoints = fresh.checkpoints;
			if (phase !== "design") {
				assertGroupCheckpoints(group, phase);
			}
			if (git(["status", "--porcelain"], worktree) !== "") {
				throw new Error("Group phase left uncommitted changes");
			}
			group.selections = { ...group.selections, [phase]: reloader.step(phase) };
			group.phases[phase] = true;
			if (phase === "review") {
				assertApproved(members);
				group.reviewHead = resolveCommit("HEAD", worktree);
				group.status = "reviewed";
			}
			writeGroup(group);
		}
	} finally {
		await sandbox.close();
	}
}
function assertApproved(members: Array<string>): void {
	for (const member of members) {
		if (getLatestReviewMarker(member) !== "APPROVED") {
			throw new Error(`#${member} lacks an APPROVED review`);
		}
	}
}
export function publishGroup(group: GroupLedger, options: CliOptions): void {
	const head = assertGroupCheckpoints(group, "review");
	if (head !== group.reviewHead) {
		throw new Error("Group head changed after review");
	}
	const members = group.plan!.issues.map((member) => member.issue);
	assertApproved(members);
	const worktree = worktreePathForBranch(group.branch);
	if (existsSync(worktree) && git(["status", "--porcelain"], worktree) !== "") {
		throw new Error("Group is dirty; refusing publication or cleanup");
	}
	// Preflight every ref before creating any: never rewrite a legacy member's work.
	for (const member of members) {
		const previous = branchTip(issueBranch(member));
		if (previous && previous.commit !== head) {
			throw new Error(`Refusing to overwrite existing branch for #${member}`);
		}
	}
	const missing = members.filter((member) => !branchTip(issueBranch(member))?.local);
	const commands = missing
		.map((member) => `create refs/heads/${issueBranch(member)} ${head}`)
		.join("\n");
	if (missing.length > 0) {
		io.execFileSync("git", ["update-ref", "--stdin"], {
			cwd: repoRoot,
			input: `start\n${commands}\nprepare\ncommit\n`,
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
						commentPosted: true,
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
		git([
			"push",
			"--atomic",
			"origin",
			...[group.branch, ...members.map(issueBranch)].map(
				(branch) => `${branch}:refs/heads/${branch}`,
			),
		]);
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
		if (
			group?.candidates[0] !== next &&
			isIssueComplete(next) &&
			getLatestReviewMarker(next) === "APPROVED"
		) {
			const tip = branchTip(issueBranch(next));
			if (!tip || !isAncestor(resolveCommit(base), tip.commit)) {
				throw new Error(`Completed #${next} no longer chains from ${base}`);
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
		if (group.plan && group.plan.issues[0]?.issue !== next) {
			throw new Error("Active execution group is not the pending batch prefix");
		}
		if (group.base.commit !== resolveCommit(base)) {
			throw new Error("Active group base changed; refusing to rebase unfinished work");
		}
		try {
			await planGroup(group, options, reloader);
			if (group.plan!.issues.length > (remaining ?? Number.MAX_SAFE_INTEGER) - dispatched) {
				throw new Error("Active group exceeds remaining issue budget");
			}
			if (group.status !== "reviewed" && group.status !== "published") {
				await executeGroup(group, options, reloader);
			}
			publishGroup(group, options);
			const members = group.plan!.issues.map((member) => member.issue);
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
