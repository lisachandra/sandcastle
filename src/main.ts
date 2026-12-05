// oxlint-disable typescript/no-non-null-assertion, typescript/no-unnecessary-condition, typescript/no-unsafe-assignment, typescript/no-unsafe-member-access, typescript/no-unsafe-argument -- Sandcastle bridges dynamic agent/tool JSON at a Node runtime boundary.
/*
 * Sandcastle entry point.
 *
 * Parses the CLI, routes to the requested workflow, and re-exports the full
 * runner API for programmatic consumers and tests. The implementation lives in
 * focused sibling modules (cli, issue, sequential, integrations, ...) so each
 * concern stays small and independently testable.
 *
 * Usage:
 *   pnpm sandcastle:issue -- --issue <number>
 *   pnpm sandcastle:issue -- --issue all        # plan + dispatch unblocked issues
 *   pnpm sandcastle:issue -- --issue <number> --dry-run
 *   pnpm sandcastle:issue -- --issue <number> --resume           # resume from last incomplete phase
 *   pnpm sandcastle:issue -- --issue <number> --resume --model X # resume with a different model
 *   pnpm sandcastle:issue -- --issue <number> --phase implement  # run only one phase
 *   pnpm sandcastle:issue -- --issue <number> --force design     # force re-run a phase
 *   pnpm sandcastle:issue -- --issue <number> --status           # print phase evaluation
 */

import { existsSync, lstatSync, realpathSync } from "node:fs";
import { resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";

import { type CliOptions, parseArgs, printHelp } from "./cli.js";
import { helpTopicKey } from "./help.js";
import {
	abortIntegration,
	cleanupIntegration,
	printIntegrationStatus,
	resumeIntegration,
	runNewIntegration,
} from "./integrations.js";
import { runAll, runSingleIssue } from "./issue.js";
import { runQueueCommand } from "./queue/commands.js";
import { createQueueContext } from "./queue/context.js";
import { printQueueDivergence } from "./queue/land.js";
import { io, normalizedPath, worktreePathForBranch } from "./runtime.js";
import { runSequentialIssues } from "./sequential.js";
import { printStatus } from "./status.js";
import { ensurePersistentWorktree, resolveSetupOutput, setupWorktree } from "./worktree.js";

export * from "./agent.js";
export * from "./cli.js";
export {
	escapeRegExp,
	loadConfig,
	phaseNames,
	type PromptFileKey,
	promptFileKeys,
	type ResolvedSandcastleConfig,
	type SandcastleConfig,
	sandcastleConfigSchema,
	type SandcastleUserConfig,
} from "./config.js";
export * from "./evaluate.js";
export * from "./git.js";
export * from "./integrations.js";
export * from "./issue.js";
export * from "./logging.js";
export * from "./queue/commands.js";
export * from "./queue/live.js";
export * from "./queue/manifest.js";
export * from "./queue/mutations.js";
export * from "./queue/render.js";
export * from "./retry.js";
export { config, io, normalizedPath, packageRoot, repoRoot } from "./runtime.js";
export * from "./sequential.js";
export * from "./state.js";
export * from "./status.js";
export * from "./steps.js";
export * from "./types.js";
export * from "./worktree.js";

const mainModulePath = fileURLToPath(import.meta.url);

let deprecationWarningsShown = false;

/**
 * Warns about legacy environment variables that moved into `sandcastle.config.ts`. Only API keys
 * (OPENAI_API_KEY, OPENAI_API_BASE, GH_TOKEN) remain environment-driven.
 */
function warnDeprecatedEnv(): void {
	if (deprecationWarningsShown) {
		return;
	}

	deprecationWarningsShown = true;
	const warnings: Array<string> = [];
	if (process.env.SANDCASTLE_AGENT !== undefined) {
		warnings.push("SANDCASTLE_AGENT is deprecated; set agents.default in sandcastle.config.ts");
	}

	if (process.env.SANDCASTLE_EFFORT !== undefined) {
		warnings.push("SANDCASTLE_EFFORT is deprecated; set effort in sandcastle.config.ts");
	}

	for (const key of ["DIRAC_SANDCASTLE_MODEL", "PI_SANDCASTLE_MODEL"] as const) {
		if (process.env[key] === undefined) {
			continue;
		}

		const backend = key === "DIRAC_SANDCASTLE_MODEL" ? "dirac" : "pi";
		warnings.push(`${key} is deprecated; set agents.models.${backend} in sandcastle.config.ts`);
	}

	if (process.env.SANDCASTLE_MODEL !== undefined) {
		warnings.push(
			"SANDCASTLE_MODEL is not read; set agents.models.<backend> in sandcastle.config.ts",
		);
	}

	for (const warning of warnings) {
		console.warn(`  ⚠ ${warning}`);
	}
}

async function runSetup(options: CliOptions): Promise<void> {
	let worktreePath: string;
	if (options.worktree !== undefined && options.worktree !== "") {
		worktreePath = pathResolve(options.worktree);
	} else if (options.branch !== undefined && options.branch !== "") {
		// Dry-run previews the destination without creating a real worktree.
		worktreePath = options.dryRun
			? worktreePathForBranch(options.branch)
			: ensurePersistentWorktree(options.branch, options.base);
	} else {
		// No flags: prepare the current directory (e.g. a clean paseo worktree).
		worktreePath = process.cwd();
	}

	if (!options.dryRun) {
		if (!existsSync(worktreePath)) {
			throw new Error(`Setup target does not exist: ${worktreePath}`);
		}

		if (!lstatSync(worktreePath).isDirectory()) {
			throw new Error(`Setup target is not a directory: ${worktreePath}`);
		}
	}

	setupWorktree(worktreePath, {
		dryRun: options.dryRun,
		ignoreSetup: options.ignoreSetup,
		/*
		 * A human typing `sandcastle setup` is waiting on this exact output, so inheriting is the
		 * standalone default; `log` is the agent default because those runs fan out into many
		 * installs and the terminal belongs to the phase stream.
		 */
		output: resolveSetupOutput(options.setupOutput, "inherit"),
		skipSetup: options.skipSetup,
	});
}

export async function main(): Promise<void> {
	if (process.argv[2] === "session-inspect") {
		const { runSessionInspect } = await import("./session-inspect.js");
		runSessionInspect(process.argv.slice(3));
		return;
	}
	if (process.argv[2] === "group-checkpoint") {
		const { runCheckpointCommand } = await import("./execution/ledger.js");
		runCheckpointCommand(process.argv.slice(3), process.cwd());
		return;
	}
	warnDeprecatedEnv();
	const options = parseArgs(process.argv.slice(2));

	if (options.help) {
		printHelp(helpTopicKey(options));
		io.exit(0);
	}

	if (options.command === "setup") {
		await runSetup(options);
		return;
	}

	if (options.command === "queue") {
		/*
		 * The composition root: the queue layer's real collaborators are named here, once. The parameter
		 * is optional so programmatic callers of `runQueueCommand` keep working, but this entry point
		 * passes it explicitly so the wiring is visible rather than inferred from a default.
		 */
		await runQueueCommand(options, createQueueContext(options));
		return;
	}

	if (options.dryRun) {
		console.log(
			JSON.stringify(
				{
					agent: options.agentBackend,
					allowUnreviewed: options.allowUnreviewed,
					base: options.base,
					command: options.command,
					concurrency: options.concurrency,
					effort: options.effort,
					force: options.force === true ? "all" : (options.force ?? undefined),
					ignoreSetup: options.ignoreSetup,
					integrationName: options.integrationName ?? undefined,
					integrations: options.integrationNames,
					issueNumber: options.issueNumber || undefined,
					issues: options.issueNumbers,
					model: options.model,
					phase: options.phase ?? undefined,
					phases:
						options.command === "issue"
							? ["design", "implement", "review"]
							: ["preflight", "merge", "conflict-resolution", "review"],
					resume: options.resume,
					sandbox: "no-sandbox",
					skipSetup: options.skipSetup,
					steps: options.steps,
					worktree: options.worktree ?? undefined,
				},
				undefined,
				2,
			),
		);
		io.exit(0);
	}

	if (options.command === "issue") {
		if (!options.issueNumber) {
			printHelp("issue");
			throw new Error("A numeric GitHub issue number (or 'all') is required.");
		}

		if (options.status) {
			printStatus(
				options.issueNumber,
				{
					design: options.steps.design.model,
					implement: options.steps.implement.model,
					review: options.steps.review.model,
				},
				options.base,
				options.worktree,
				options.steps,
			);
			io.exit(0);
		}

		if (options.issueNumber === "all") {
			await runAll(
				options.model,
				options.agentBackend,
				options.effort,
				options.concurrency,
				options.ignoreSetup,
				options.skipSetup,
				options.steps,
				options.setupOutput,
			);
		} else {
			await runSingleIssue(options.issueNumber, options.model, options.effort, {
				agentBackend: options.agentBackend,
				baseRef: options.base,
				force: options.force,
				ignoreSetup: options.ignoreSetup,
				phase: options.phase,
				...(options.queueProfile === undefined
					? {}
					: { queueProfile: options.queueProfile }),
				resume: options.resume,
				setupOutput: options.setupOutput,
				singleSession: options.singleSession,
				skipSetup: options.skipSetup,
				stepOverrides: options.stepOverrides,
				steps: options.steps,
				worktree: options.worktree,
			});
		}

		return;
	}

	if (options.command === "issue-sequence") {
		if (options.sequentialIssues.length === 0) {
			printHelp("issue-sequence");
			throw new Error(
				"--sequential is required for issue-sequence command (comma-separated issue numbers)",
			);
		}

		await runSequentialIssues(
			options.sequentialIssues,
			options.base,
			options.model,
			options.effort,
			options.agentBackend,
			options.resume,
			{
				ignoreSetup: options.ignoreSetup,
				pushAndDelete: options.pushAndDelete === true,
				setupOutput: options.setupOutput,
				singleSession: options.singleSession,
				skipSetup: options.skipSetup,
				stepOverrides: options.stepOverrides,
				steps: options.steps,
				worktree: options.worktree,
			},
		);
		return;
	}

	const name = options.integrationName;
	if (name === undefined || name === "") {
		throw new Error(`--name is required for ${options.command}.`);
	}

	switch (options.command) {
		case "integration-abort": {
			abortIntegration(name);

			break;
		}
		case "integration-cleanup": {
			cleanupIntegration(name, options.force === true);

			break;
		}
		case "integration-resume": {
			await resumeIntegration(
				name,
				options.model,
				options.effort,
				options.agentBackend,
				options.ignoreSetup,
				options.skipSetup,
				options.steps,
				options.quarantineDrift,
				undefined,
				options.setupOutput,
			);

			break;
		}
		case "integration-status": {
			printIntegrationStatus(name);
			printQueueDivergence(name);

			break;
		}
		case "merge": {
			await runNewIntegration(
				"issues",
				name,
				options.issueNumbers,
				options.base,
				options.allowUnreviewed,
				options.model,
				options.effort,
				options.agentBackend,
				options.ignoreSetup,
				options.skipSetup,
				options.steps,
				options.quarantineDrift,
				undefined,
				options.setupOutput,
			);

			break;
		}
		case "merge-integrations": {
			await runNewIntegration(
				"integrations",
				name,
				options.integrationNames,
				options.base,
				options.allowUnreviewed,
				options.model,
				options.effort,
				options.agentBackend,
				options.ignoreSetup,
				options.skipSetup,
				options.steps,
				options.quarantineDrift,
				undefined,
				options.setupOutput,
			);

			break;
		}
		// No default
	}
}

function isDirectRun(): boolean {
	const entry = process.argv[1];
	if (entry === undefined || entry === "") {
		return false;
	}

	try {
		return normalizedPath(realpathSync(entry)) === normalizedPath(realpathSync(mainModulePath));
	} catch {
		return false;
	}
}

if (isDirectRun()) {
	main()
		.then(() => io.exit(0))
		.catch((err: unknown) => {
			console.error(err);
			io.exit(1);
		});
}
