/*
 * `queue land`: compose a batch's integration, then hand its PR to a human.
 *
 * Composition was always automatic — the conflict resolver and the integration review run as agents
 * (`integration/orchestrator.ts`). What was manual was the seam around it: remembering the tail
 * issue to pass to `merge`, then writing the PR by hand. This module owns that seam.
 *
 * The human merge is the boundary this command does not cross. `--create-pr` pushes the integration
 * branch and opens the PR; nothing here runs `gh pr merge`. The PR body carries one `Closes #<n>`
 * line per member, so merging it closes the batch's issues natively — which is also what clears
 * their `blocked-by` edges for the next batch.
 *
 * `--finish` is the other half of the lifecycle: member issues come back CLOSED, the batch is
 * removed, and every `after` gate pointing at it is cleared in the same transaction.
 */

import type { CliOptions } from "../cli.js";
import { branchTip, isAncestor, issueBranch, resolveCommit } from "../git.js";
import {
	integrationBranch,
	readIntegrationManifest,
	resolveIssueIntegrationSource,
	writeIntegrationManifest,
} from "../integration/manifest.js";
import {
	resetIntegration,
	resumeIntegration,
	runNewIntegration,
} from "../integration/orchestrator.js";
import { config, io, repoRoot } from "../runtime.js";
import type { IntegrationManifest } from "../types.js";
import { fetchLiveQueueState } from "./live.js";
import { type QueueManifest, readQueueManifest } from "./manifest.js";
import { clearAfterReferences, deleteSequence, removeIssue } from "./mutations.js";
import { emitText } from "./output.js";
import { draftLandPr } from "./pr-draft.js";
import { transactQueueManifest } from "./persist.js";
import { sanitizeRoleValues, stripControlCharacters } from "./sanitize.js";

/** Integration statuses where the branch is composed and the only work left is the human merge. */
const landedStatuses: ReadonlySet<IntegrationManifest["status"]> = new Set<
	IntegrationManifest["status"]
>(["integrated", "ready-for-human-merge", "review-passed"]);

export interface LandTarget {
	/** Members in run order; the PR closes every one of them on merge. */
	issues: Array<string>;
	/** Batch name, which is the integration name. */
	name: string;
	/** One entry per `notes` line, quoted in the PR body. */
	notes: Array<string>;
	/** Per-issue role phrase, keyed by issue number. */
	roles: undefined | Record<string, string>;
	/** Tail issue: the member whose branch carries every earlier member's commits. */
	tail: string;
	title: string | undefined;
}

function noteLines(notes: string | undefined): Array<string> {
	return (notes ?? "")
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "");
}

/**
 * - Resolves the batch a `land` invocation is composing.
 * - @param manifest - The queue manifest.
 * - @param name - Batch name, which is an integration name.
 * - @returns The tail issue, members, roles, notes, and title the PR is built from.
 * - @throws {Error} When no batch carries that name, or it has no members to compose.
 */
export function resolveLandTarget(manifest: QueueManifest, name: string): LandTarget {
	const sequence = manifest.sequences.find((entry) => entry.name === name);
	if (sequence === undefined) {
		const known = manifest.sequences.map((entry) => entry.name).join(", ") || "none";
		throw new Error(`No batch named "${name}" in the queue manifest. Batches: ${known}.`);
	}

	const tail = sequence.issues.at(-1);
	if (tail === undefined) {
		throw new Error(
			`Batch "${name}" has no members to compose; delete it or add issues to it first.`,
		);
	}

	return {
		issues: [...sequence.issues],
		name,
		notes: noteLines(sequence.notes).map((line) => stripControlCharacters(line)),
		roles: sanitizeRoleValues(sequence.roles),
		tail,
		title: sequence.title === undefined ? undefined : stripControlCharacters(sequence.title),
	};
}

/** The conventional type and scope every integration PR title carries. */
const integrationType = "chore";
const integrationScope = "integration";

/**
 * - Conventional title for the batch's PR, so commitlint-gated merges accept the squash.
 * - @param target - Output of {@link resolveLandTarget}.
 * - @returns `chore(integration): land <batch> (<title>)`, with the parenthetical only when the batch
 *   carries a title.
 * - @remarks `gh pr squash` titles the merge commit from the PR title, so a repository that runs
 *   commitlint on merges rejects a bare `<name>: <title>`. The batch name is a kebab-case
 *   integration name, not a scope; `integration` is the scope that names what lands.
 * - @example
 *
 *   ```ts
 *   landPrTitle(resolveLandTarget(manifest, "vfx-ephemeral-work"));
 *   // "chore(integration): land vfx-ephemeral-work (ephemeral car VFX + ball trail)"
 *   ```
 */
export function landPrTitle(target: LandTarget): string {
	const subject = target.title === undefined ? target.name : `${target.name} (${target.title})`;
	return `${integrationType}(${integrationScope}): land ${subject}`;
}

/**
 * - The PR body: what the batch is, then one `Closes` line per member.
 * - @param target - Output of {@link resolveLandTarget}.
 * - @returns Markdown body for `gh pr create`.
 * - @remarks `Closes #<n>` per member is the contract that makes merging the PR close the batch's
 *   issues, which in turn clears their `blocked-by` edges for the next batch.
 * - @example
 *
 *   ```markdown
 *   Batch `ui-wiring-work` — ui wiring
 *
 *   Members in run order: #382 shell + ScreenHost, #383 pause + options onto shell
 *
 *   Merging this PR lands the batch on the base branch. Every member closes with it:
 *
 *   Closes #382
 *   Closes #383
 *   ```
 */
export function landPrBody(target: LandTarget): string {
	const members = target.issues
		.map((issue) => {
			const role = target.roles?.[issue];
			return role === undefined ? `#${issue}` : `#${issue} ${role}`;
		})
		.join(", ");
	const titleSuffix = target.title === undefined ? "" : ` — ${target.title}`;
	const lines = [
		`Batch \`${target.name}\`${titleSuffix}`,
		"",
		`Members in run order: ${members}`,
	];
	for (const note of target.notes) {
		lines.push("", `> ${note}`);
	}

	lines.push(
		"",
		"Merging this PR lands the batch on the base branch. Every member closes with it:",
		"",
	);
	for (const issue of target.issues) {
		lines.push(`Closes #${issue}`);
	}

	lines.push("", "---", "", `Composed by \`sandcastle queue land --name ${target.name}\`.`);
	return lines.join("\n");
}

export interface LandCommand {
	args: Array<string>;
	file: string;
	/** Shell-ready rendering for the printed (default) path. */
	line: string;
}

/** Commands that publish the PR; `--create-pr` runs them, the default prints them. */
export function landPrCommands(
	target: LandTarget,
	base: string,
	draft?: string,
): Array<LandCommand> {
	const closing = target.issues.map((issue) => `Closes #${issue}`).join("\n");
	const body =
		draft === undefined
			? landPrBody(target)
			: `${draft}\n\n${closing}\n\nComposed by \`sandcastle queue land --name ${target.name}\`.`;
	const branch = integrationBranch(target.name);
	const title = landPrTitle(target);
	const push = ["push", "-u", "origin", branch];
	const create = [
		"pr",
		"create",
		"--base",
		base,
		"--head",
		branch,
		"--title",
		title,
		"--body",
		body,
	];
	return [
		{ args: push, file: "git", line: `git ${push.join(" ")}` },
		{
			args: create,
			file: "gh",
			line: [
				`gh pr create --base ${base} --head ${branch} \\`,
				`  --title ${JSON.stringify(title)} \\`,
				"  --body \"$(cat <<'EOF'",
				body,
				"EOF",
				')"',
			].join("\n"),
		},
	];
}

/** Injectable seams: agent composition, the integration manifest, the reset, and the shell. */
export interface LandDeps {
	draft?: (options: CliOptions, target: LandTarget) => Promise<string>;
	compose?: (options: CliOptions, target: LandTarget) => Promise<void>;
	integration?: (name: string) => undefined | IntegrationManifest;
	reset?: (name: string) => void;
	advance?: (manifest: IntegrationManifest, target: LandTarget, drift: CompositionDrift) => void;
	drift?: (manifest: IntegrationManifest, target: LandTarget) => CompositionDrift;
	run?: (file: string, args: Array<string>) => string;
}

function defaultRun(file: string, args: Array<string>): string {
	return io
		.execFileSync(file, args, {
			cwd: repoRoot,
			encoding: "utf-8",
			stdio: ["pipe", "pipe", "pipe"],
		})
		.toString()
		.trim();
}

/**
 * - Composes (or resumes) a batch's integration with the conflict resolver and integration review.
 * - @param options - Parsed CLI options: model, effort, agent backend, steps, base, setup flags.
 * - @param target - The batch being landed.
 * - @rejects {Error} When a source is unapproved, the worktree is missing, or composition fails.
 * - @remarks Idempotent by status: a composition already at `integrated`/`review-passed`/
 *   `ready-for-human-merge` is left alone, so re-running `land` after the agents finished goes
 *   straight to the PR.
 */
export async function composeLandTarget(options: CliOptions, target: LandTarget): Promise<void> {
	/*
	 * Landing always tolerates drift. The review agent's leftover edits are churn, and failing the
	 * whole hand-off for them is what left an integration aborted with no pull request. They are
	 * stashed and recorded on the manifest, never discarded.
	 */
	const quarantineDrift = true;
	const existing = readIntegrationManifest(target.name);
	if (existing !== undefined && landedStatuses.has(existing.status)) {
		emitText(
			options,
			`  ✓ Integration "${target.name}" is already composed (${existing.status})`,
		);
		return;
	}

	if (existing === undefined) {
		emitText(options, `  ▶ Composing "${target.name}" from #${target.tail}`);
		await runNewIntegration(
			"issues",
			target.name,
			[target.tail],
			options.base,
			options.allowUnreviewed,
			options.model,
			options.effort,
			options.agentBackend,
			options.ignoreSetup,
			options.skipSetup,
			options.steps,
			quarantineDrift,
			undefined,
			options.setupOutput,
		);
		return;
	}

	emitText(options, `  ↻ Resuming integration "${target.name}" (${existing.status})`);
	await resumeIntegration(
		target.name,
		options.model,
		options.effort,
		options.agentBackend,
		options.ignoreSetup,
		options.skipSetup,
		options.steps,
		quarantineDrift,
		undefined,
		options.setupOutput,
	);
}

/** Why the composition cannot be handed to a human yet; `undefined` when it can. */
function compositionBlocker(
	manifest: undefined | IntegrationManifest,
	name: string,
): string | undefined {
	if (manifest === undefined) {
		return `integration "${name}" has no manifest`;
	}

	if (!landedStatuses.has(manifest.status)) {
		const error = manifest.lastError === undefined ? "" : ` — ${manifest.lastError}`;
		return `integration "${name}" is ${manifest.status}${error}`;
	}

	if (manifest.headCommit === undefined || manifest.headCommit === "") {
		return `integration "${name}" recorded no head commit`;
	}

	return undefined;
}

/** Reads a member branch's head commit; injected so this check needs no repository. */
export type BranchHead = (branch: string) => string | undefined;

/**
 * Head commit of a branch, or `undefined` when it no longer resolves.
 *
 * Local first, `origin/<branch>` second: a cleanup that pushed a member branch and dropped the
 * local copy leaves the work safe on the remote, and reading only the local ref would report the
 * member as gone and refuse a hand-off that is still perfectly reconstructible.
 */
const branchHead: BranchHead = (branch) => branchTip(branch)?.commit;

/**
 * - Every way a composed integration has drifted from the batch the queue now defines.
 * - @param manifest - The composed integration manifest.
 * - @param target - The batch as the queue manifest defines it now.
 * - @param head - Branch-head lookup; defaults to the repository.
 * - @returns The divergences, empty when the composition still matches the batch.
 * - @remarks Only drift a forward merge cannot absorb counts here; see {@link compositionDrift}.
 */
export function staleComposition(
	manifest: IntegrationManifest,
	target: LandTarget,
	head: BranchHead = branchHead,
	ancestor: Ancestry = isAncestor,
): Array<string> {
	return compositionDrift(manifest, target, head, ancestor).divergent;
}

/** Whether the first commit is an ancestor of the second; injected so drift needs no repository. */
export type Ancestry = (commit: string, descendant: string) => boolean;

/** How a composition differs from its batch, split by whether merging forward can absorb it. */
export interface CompositionDrift {
	/** Composed sources whose branch only gained commits, with the commit each moved to. */
	advanced: Array<{ commit: string; index: number }>;
	/** Drift a forward merge cannot absorb; the composition has to be rebuilt. */
	divergent: Array<string>;
	/** Whether the batch grew a tail that carries every composed source, so it can be appended. */
	grownTail: boolean;
}

/**
 * - Every way a composed integration has drifted from the batch the queue now defines.
 * - @param manifest - The composed integration manifest.
 * - @param target - The batch as the queue manifest defines it now.
 * - @param head - Branch-head lookup; defaults to the repository.
 * - @param ancestor - Ancestry check; defaults to the repository.
 * - @returns Forward moves the composition can merge, and the drift it cannot.
 * - @remarks New commits never void a composition by themselves. A member branch that only moved
 *   forward, or a batch whose new tail still carries every composed source, is merged on top of the
 *   existing composition and re-reviewed for what changed. A rewritten or rewound branch, or a
 *   member the batch dropped, cannot be merged forward: the composition has to be rebuilt.
 */
export function compositionDrift(
	manifest: IntegrationManifest,
	target: LandTarget,
	head: BranchHead = branchHead,
	ancestor: Ancestry = isAncestor,
): CompositionDrift {
	const drift: CompositionDrift = { advanced: [], divergent: [], grownTail: false };
	if (manifest.kind !== "issues") {
		return drift;
	}

	for (const [index, source] of manifest.sources.entries()) {
		if (source.issue !== undefined && !target.issues.includes(source.issue)) {
			drift.divergent.push(`the batch no longer carries #${source.issue}`);
			continue;
		}

		const moved = head(source.branch);
		if (moved === undefined || moved === source.commit) {
			continue;
		}

		if (ancestor(source.commit, moved)) {
			drift.advanced.push({ commit: moved, index });
			continue;
		}

		drift.divergent.push(
			`${source.name} was rewritten to ${moved.slice(0, 7)} since it was composed at ${source.commit.slice(0, 7)}`,
		);
	}

	if (!manifest.sources.some((source) => source.issue === target.tail)) {
		const tail = head(issueBranch(target.tail));
		if (
			tail !== undefined &&
			manifest.sources.length > 0 &&
			manifest.sources.every((source) => ancestor(source.commit, tail))
		) {
			drift.grownTail = true;
		} else {
			const composed = manifest.sources.map((source) => source.name).join(", ") || "nothing";
			drift.divergent.push(
				`integration "${target.name}" was composed from ${composed}, but the batch's tail is now #${target.tail}`,
			);
		}
	}

	return drift;
}

/**
 * - Merges forward moves into an existing composition instead of rebuilding it.
 * - @param manifest - The composition to extend; rewritten in place and persisted.
 * - @param target - The batch as the queue manifest defines it now.
 * - @param drift - Output of {@link compositionDrift} with no divergence.
 * - @remarks Each moved member is re-resolved, so its approval is checked again at the new commit.
 *   The composition resumes from the first changed source; sources already merged are skipped, and
 *   its review starts from the previously reviewed head.
 */
export function advanceComposition(
	manifest: IntegrationManifest,
	target: LandTarget,
	drift: CompositionDrift,
): void {
	const allowUnreviewed = manifest.allowUnreviewed === true;
	const changed: Array<number> = [];
	for (const { index } of drift.advanced) {
		const source = manifest.sources[index]!;
		source.commit =
			source.issue === undefined
				? resolveCommit(source.branch)
				: resolveIssueIntegrationSource(source.issue, allowUnreviewed).commit;
		changed.push(index);
	}

	if (drift.grownTail) {
		const tail = resolveIssueIntegrationSource(target.tail, allowUnreviewed);
		manifest.sources.push({ ...tail, order: manifest.sources.length });
		changed.push(manifest.sources.length - 1);
	}

	if (changed.length === 0) {
		return;
	}

	manifest.currentSource = Math.min(...changed);
	manifest.status = "merging";
	delete manifest.lastError;
	writeIntegrationManifest(manifest);
}

interface CompositionInspection {
	/** Forward moves to merge into the kept composition, when there are any. */
	advance: CompositionDrift | undefined;
	/** Ways the composition has drifted from the batch; empty when the two agree. */
	divergent: Array<string>;
	/** Why the composition would be reset before composing, or `undefined` to keep it. */
	rebuild: string | undefined;
}

/**
 * - Decides whether an existing composition can be used as it stands or has to be rebuilt.
 * - @param composed - The composition on disk, if there is one.
 * - @param target - The batch as the queue manifest defines it now.
 * - @param recompose - Whether `--recompose` asked for a rebuild.
 * - @returns The divergences, and why the composition would be reset.
 * - @remarks `--recompose` rebuilds a composition that has drifted and one that never finished. A
 *   composition already ready for the human merge is rebuilt only when it has drifted, because
 *   resetting it otherwise would throw away an approved review of finished work. Members that only
 *   gained commits never force a rebuild: they are merged forward into the kept composition.
 */
function inspectComposition(
	composed: undefined | IntegrationManifest,
	target: LandTarget,
	recompose: boolean,
	driftOf: (
		manifest: IntegrationManifest,
		target: LandTarget,
	) => CompositionDrift = compositionDrift,
): CompositionInspection {
	if (composed === undefined) {
		return { advance: undefined, divergent: [], rebuild: undefined };
	}

	const drift = driftOf(composed, target);
	const { divergent } = drift;
	const advance =
		divergent.length === 0 && (drift.advanced.length > 0 || drift.grownTail)
			? drift
			: undefined;
	if (!recompose) {
		return { advance, divergent, rebuild: undefined };
	}

	if (divergent.length > 0) {
		return { advance, divergent, rebuild: divergent.join("; ") };
	}

	if (advance !== undefined || landedStatuses.has(composed.status)) {
		return { advance, divergent, rebuild: undefined };
	}

	return { advance, divergent, rebuild: `the composition is ${composed.status}` };
}

/** An already-open PR for the branch, if there is one: re-running `land` must not open a second. */
function existingPullRequest(run: LandDeps["run"], branch: string): string | undefined {
	try {
		const url = run?.("gh", ["pr", "view", branch, "--json", "url", "--jq", ".url"]) ?? "";
		return url === "" || url === "null" ? undefined : url;
	} catch {
		// No PR, no remote, or no `gh`: all mean "nothing to report yet".
		return undefined;
	}
}

/** Prints the next human action: the commands that open the PR, or the URL that already exists. */
async function reportPullRequest(
	options: CliOptions,
	target: LandTarget,
	run: LandDeps["run"],
	draft: NonNullable<LandDeps["draft"]>,
): Promise<void> {
	const branch = integrationBranch(target.name);
	const open = existingPullRequest(run, branch);
	if (open !== undefined) {
		// A composition that merged new member commits updates its open PR rather than opening another.
		if (options.createPr === true) {
			const [push] = landPrCommands(target, options.base);
			run?.(push!.file, push!.args);
		}
		emitText(options, `  ✓ Pull request already open for "${target.name}": ${open}`);
		return;
	}

	if (options.createPr !== true) {
		emitText(
			options,
			[
				"",
				"  Compose ready. Open the pull request yourself — sandcastle never merges:",
				...landPrCommands(target, options.base).map((command) =>
					command.line
						.split("\n")
						.map((line) => `    ${line}`)
						.join("\n"),
				),
				"",
				"  Or re-run this with --create-pr to push and open it, and let the merge stay yours.",
			].join("\n"),
		);
		return;
	}

	const url = existingPullRequest(run, branch);
	const urlSuffix = url === undefined ? "" : `: ${url}`;
	const body = await draft(options, target);
	for (const command of landPrCommands(target, options.base, body)) {
		run?.(command.file, command.args);
	}

	emitText(options, `  ✓ Opened the pull request for "${target.name}"${urlSuffix}`);
}

/**
 * - Removes a landed batch and clears every gate waiting on it.
 * - @param options - Parsed CLI options; `--dry-run` reports without writing.
 * - @param target - The batch whose members have closed on GitHub.
 * - @param run - Shell seam, unused here but kept so a caller passes one dependency set.
 * - @remarks Faithful to the lifecycle: GitHub closed the members through the PR's `Closes` lines, so
 *   this is the step that takes them out of the manifest and removes the now-meaningless `after`
 *   references. While members are still open nothing is written — a batch is not landed until it
 *   is.
 */
export function finishLand(options: CliOptions, target: LandTarget, run: LandDeps["run"]): void {
	void run;
	const live = fetchLiveQueueState({
		humanLabel: config.labels.readyForHuman,
		numbers: new Set(target.issues),
		readyLabel: config.labels.readyForAgent,
	});
	const open = target.issues.filter((issue) => live.issues.get(issue)?.state !== "CLOSED");
	const openList = open.map((issue) => `#${issue}`).join(", ");
	if (open.length > 0) {
		emitText(options, `  ⏳ "${target.name}" is not landed yet; still open: ${openList}`);
		return;
	}

	const landed = target.issues.filter((issue) => live.issues.get(issue)?.found === true);
	transactQueueManifest(options, (manifest) => {
		let next: QueueManifest = manifest;
		for (const issue of landed) {
			try {
				next = removeIssue(next, issue);
			} catch {
				// Already absent; nothing to remove.
			}
		}

		/*
		 * Consumers must lose their `after` gate before this sequence is deleted:
		 * deleteSequence refuses a batch that is still waited on, so clearing the
		 * references afterwards would throw on every gated landing.
		 */
		const cleared = next.sequences.filter((sequence) => sequence.after === target.name).length;
		next = clearAfterReferences(next, target.name);

		if (next.sequences.some((sequence) => sequence.name === target.name)) {
			next = deleteSequence(next, target.name);
		}

		return {
			message: `  ✓ Landed "${target.name}": removed ${landed.length} member(s), cleared ${cleared} after gate(s)`,
			next,
			summary: `land "${target.name}"`,
		};
	});
}

/**
 * - Reports divergence between a composed integration and the batch the queue now defines.
 * - @param name - Integration name, which is the batch name when the queue composed it.
 * - @remarks Quiet when the two agree, so `integration-status` reads as a plain report on the common
 *   path. The queue owns the batch, so the comparison lives here rather than in the integration
 *   module, and a name with no batch of its own has nothing to compare.
 */
export function printQueueDivergence(name: string): void {
	const manifest = readIntegrationManifest(name);
	if (manifest === undefined) {
		return;
	}

	let target: LandTarget;
	try {
		target = resolveLandTarget(readQueueManifest(), name);
	} catch {
		return;
	}

	const drift = compositionDrift(manifest, target);
	if (drift.divergent.length === 0) {
		if (drift.advanced.length > 0 || drift.grownTail) {
			console.log(
				`Members gained commits since composition; \`pnpm sandcastle queue land --name ${name}\` merges them in.`,
			);
		}
		return;
	}

	console.log(`Divergence: ${drift.divergent.join("; ")}`);
	console.log(`  Rebuild it with \`pnpm sandcastle queue land --name ${name} --recompose\`.`);
}

/**
 * - Runs `queue land`: compose, then print (or open) the batch's pull request.
 * - @param options - Parsed CLI options; `--name` selects the batch.
 * - @param deps - Composition, integration-manifest, reset, and shell seams for tests.
 * - @remarks Nothing in this path merges to the base branch. Landing is the human's act; the next
 *   `queue run` sees the batch's `after` gate open once the merge commit is an ancestor of base.
 *   `--recompose` drops a composition that has drifted from its batch or never finished, then
 *   composes the batch again from its current tail.
 *
 * @rejects {Error} When `--name` is missing, the batch is unknown or empty, or composition fails.
 */
export async function runQueueLand(options: CliOptions, deps: LandDeps = {}): Promise<void> {
	const name = options.integrationName;
	if (name === undefined || name === "") {
		throw new Error(
			"queue land requires --name <batch-name>; see `queue list` for batch names.",
		);
	}

	const target = resolveLandTarget(readQueueManifest(), name);
	const run = deps.run ?? defaultRun;
	if (options.landFinish === true) {
		finishLand(options, target, run);
		return;
	}

	/*
	 * Inspected before composing, not after: a resume re-merges exactly the sources the manifest
	 * records, so a composition that no longer matches its batch has to be dropped first, and
	 * checking afterwards would let that useless resume run to completion.
	 */
	const readIntegration = deps.integration ?? readIntegrationManifest;
	const composed = readIntegration(target.name);
	const inspection = inspectComposition(
		composed,
		target,
		options.landRecompose === true,
		deps.drift,
	);

	if (inspection.divergent.length > 0 && inspection.rebuild === undefined) {
		throw new Error(
			`Cannot hand "${target.name}" to a human: ${inspection.divergent.join("; ")}. Rebuild it with \`pnpm sandcastle queue land --name ${target.name} --recompose\`.`,
		);
	}

	if (options.dryRun) {
		emitText(options, `  (dry run) would compose "${target.name}" from #${target.tail}`);
		if (inspection.rebuild !== undefined) {
			emitText(options, `  (dry run) would reset it first: ${inspection.rebuild}`);
		} else if (inspection.advance !== undefined) {
			emitText(options, "  (dry run) would merge the members' new commits into it first");
		}

		for (const command of landPrCommands(target, options.base)) {
			emitText(options, command.line);
		}

		return;
	}

	if (inspection.rebuild !== undefined) {
		(deps.reset ?? resetIntegration)(target.name);
		emitText(options, `  ↺ Recomposing "${target.name}": ${inspection.rebuild}`);
	} else if (composed !== undefined && inspection.advance !== undefined) {
		(deps.advance ?? advanceComposition)(composed, target, inspection.advance);
		emitText(
			options,
			`  ↻ Merging new member commits into "${target.name}"; review covers only what changed`,
		);
	}

	const compose = deps.compose ?? composeLandTarget;
	await compose(options, target);

	const blocker = compositionBlocker(readIntegration(target.name), target.name);
	if (blocker !== undefined) {
		throw new Error(
			`Cannot hand "${target.name}" to a human yet: ${blocker}. Resume it with \`pnpm sandcastle integration-resume --name ${target.name}\`.`,
		);
	}

	await reportPullRequest(options, target, run, deps.draft ?? draftLandPr);
}
