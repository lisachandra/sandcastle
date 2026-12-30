/** Skill-backed, resumable PR drafting; publication remains owned by queue land. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Output } from "@ai-hero/sandcastle";
import { z } from "zod";

import type { CliOptions } from "../cli.js";
import { worktreeChanges } from "../execution/changes.js";
import { git, resolveCommit } from "../git.js";
import {
	integrationBasePath,
	integrationLogPath,
	integrationSession,
	readIntegrationManifest,
} from "../integration/manifest.js";
import { markerPath } from "../markers.js";
import { runPhase } from "../phase.js";
import { config, io, packageRoot, stateRoot } from "../runtime.js";
import { sandboxProvider } from "../worktree.js";
import type { LandTarget } from "./land.js";

const draftSchema = z.object({ body: z.string().min(1) });

/** Validate section structure without manufacturing evidence or risk claims. */
export function validatePrDraft(body: string): string {
	for (const heading of ["Summary", "Evidence", "Merge Danger"]) {
		if (!new RegExp(`^## ${heading}\\s*$`, "m").test(body)) {
			throw new Error(`PR draft lacks ${heading}`);
		}
	}
	if (
		!/^\*\*Door:\*\*\s*(one-way|two-way)\b/im.test(body) ||
		!/^\*\*Blast Radius:\*\*\s*\S+/m.test(body)
	) {
		throw new Error("PR draft lacks merge danger assessment");
	}
	if (/^\s*(?:closes|fixes|resolves)\s+#/im.test(body)) {
		throw new Error("Runner owns issue-closing lines; omit them from the draft");
	}
	return body.trim();
}

/**
 * Draft against exact committed inputs and retain unrelated worktree changes untouched.
 *
 * @rejects {Error} When evidence is stale, drafting fails, or the agent changes the worktree.
 */
export async function draftLandPr(options: CliOptions, target: LandTarget): Promise<string> {
	const manifest = readIntegrationManifest(target.name);
	if (!manifest) {
		throw new Error(`Missing integration ${target.name}`);
	}
	const cwd = integrationBasePath(manifest);
	const head = resolveCommit("HEAD", cwd);
	if (manifest.reviewHead !== head) {
		throw new Error("PR drafting requires the reviewed integration HEAD");
	}
	const before = worktreeChanges(cwd);
	const skillPath = [
		resolve(cwd, ".agents/skills/pr/SKILL.md"),
		resolve(stateRoot, ".agents/skills/pr/SKILL.md"),
	].find(existsSync);
	const skill = skillPath
		? readFileSync(skillPath, "utf8")
		: "Use Summary, Evidence, and Merge Danger sections with Door and Blast Radius. State unavailable evidence explicitly.";
	const evidencePath = integrationLogPath(target.name);
	const evidence = existsSync(evidencePath)
		? readFileSync(evidencePath, "utf8").slice(-60000)
		: "No local integration log is available.";
	const diff = git(["diff", "--stat", `${manifest.base.commit}..${head}`], cwd);
	const inputs = {
		base: manifest.base,
		head,
		sources: manifest.sources,
		target,
		skill,
		evidence,
		diff,
	};
	const fingerprint = createHash("sha256").update(JSON.stringify(inputs)).digest("hex");
	const cache = resolve(
		stateRoot,
		config.dir,
		"pr-drafts",
		`${createHash("sha256").update(target.name).digest("hex")}.json`,
	);
	if (existsSync(cache)) {
		try {
			const saved = JSON.parse(readFileSync(cache, "utf8")) as {
				body?: string;
				fingerprint?: string;
			};
			if (saved.fingerprint === fingerprint && typeof saved.body === "string") {
				return validatePrDraft(saved.body);
			}
		} catch {
			// Invalid or obsolete drafts are regenerated, never published unchecked.
		}
	}
	let output: unknown;
	await runPhase(`draft PR ${target.name}`, () => ({
		logPath: resolve(
			stateRoot,
			config.dir,
			"logs",
			`pr-${createHash("sha256").update(target.name).digest("hex")}.log`,
		),
		marker: markerPath(`${target.name}.pr`),
		name: `draft PR ${target.name}`,
		promptFile: resolve(packageRoot, "prompts/draft-pr.md"),
		promptArgs: {
			INPUTS: JSON.stringify(inputs),
			SKILL_PATH: skillPath ?? "not installed",
			SKILL: skill,
		},
		completionContext: { before: "the validated PR draft JSON is supplied" },
		...integrationSession(target.name),
		selection: options.steps.integrationReview,
		run: async (attempt) => {
			const result = await io.run({
				...attempt,
				cwd,
				sandbox: sandboxProvider,
				branchStrategy: { type: "head" },
				output: Output.object({ schema: draftSchema, tag: "pr-draft" }),
			});
			({ output } = result);
			return result;
		},
	}));
	if (
		resolveCommit("HEAD", cwd) !== head ||
		worktreeChanges(cwd)?.fingerprint !== before?.fingerprint
	) {
		throw new Error(
			"PR drafter changed the integration worktree; preserved for inspection, refusing publication",
		);
	}
	const { body } = draftSchema.parse(output);
	const validated = validatePrDraft(body);
	mkdirSync(dirname(cache), { recursive: true });
	writeFileSync(cache, JSON.stringify({ fingerprint, body: validated }, null, 2));
	return validated;
}
