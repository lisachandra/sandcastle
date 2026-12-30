import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "../cli.js";
import { config, io, stateRoot } from "../runtime.js";
import { integrationManifestPath, writeIntegrationManifest } from "../integration/manifest.js";
import { emptyRun, registerTestHooks, uniqueIssue } from "../test-helpers.js";
import { draftLandPr, validatePrDraft } from "./pr-draft.js";
import { landPrCommands } from "./land.js";
import { runConflictResolver, runIntegrationReview } from "../integration/orchestrator.js";
import type { IntegrationManifest } from "../types.js";
import { markerPath } from "../markers.js";
import { createAgent } from "../agent.js";

const phases: Array<import("../phase.js").PhaseAttempt> = [];
vi.mock(import("../phase.js"), () => ({
	runPhase: async (_label: string, build: () => import("../phase.js").PhaseAttempt) => {
		const attempt = build();
		phases.push(attempt);
		return attempt.run({
			agent: createAgent(
				attempt.selection.agentBackend,
				attempt.selection.model,
				attempt.selection.effort,
				attempt.marker,
			),
		});
	},
}));
registerTestHooks();

test("drafting reuses exact evidence and refuses agent mutations before publication", async () => {
	const name = `draft-${uniqueIssue()}`;
	const head = "a".repeat(40);
	let dirty = false;
	let calls = 0;
	const manifest: IntegrationManifest = {
		name,
		worktree: `${config.dir}/integrations/${name}/${name}`,
		branch: `sandcastle/integration/${name}`,
		base: { ref: "main", commit: "b".repeat(40) },
		kind: "issues",
		sources: [],
		status: "ready-for-human-merge",
		reviewHead: head,
		createdAt: "now",
		updatedAt: "now",
	};
	writeIntegrationManifest(manifest);
	const cache = resolve(
		stateRoot,
		config.dir,
		"pr-drafts",
		`${createHash("sha256").update(name).digest("hex")}.json`,
	);
	io.execFileSync = ((_file: string, args: Array<string>) =>
		args[0] === "rev-parse"
			? head
			: args[0] === "status" && dirty
				? "?? operator.txt\0"
				: "") as typeof io.execFileSync;
	io.run = (async () => {
		calls++;
		return { ...emptyRun(), branch: `sandcastle/integration/${name}`, output: { body } };
	}) as unknown as typeof io.run;
	const target = {
		name,
		issues: ["1"],
		notes: [],
		roles: undefined,
		tail: "1",
		title: undefined,
	};
	const options = parseArgs(["queue", "land", "--name", name]);
	try {
		const { model, effort, agentBackend } = options.steps.integrationReview;
		const source = { name: "issue-1", branch: "issue-1", order: 1, commit: head };
		await runConflictResolver(manifest, source, model, effort, agentBackend);
		await runIntegrationReview(manifest, model, effort, agentBackend);
		calls = 0;
		assert.equal(await draftLandPr(options, target), body);
		assert.equal(await draftLandPr(options, target), body);
		assert.equal(calls, 1);
		assert.deepEqual(
			phases.map(({ scope, sessionScope, marker }) => [scope, sessionScope, marker]),
			["resolve", "review", "pr"].map((phase) => [
				`${name}.integration`,
				`${name}.integration`,
				markerPath(`${name}.${phase}`),
			]),
		);
		io.run = (async () => {
			dirty = true;
			return { ...emptyRun(), branch: `sandcastle/integration/${name}`, output: { body } };
		}) as unknown as typeof io.run;
		await assert.rejects(
			draftLandPr(options, { ...target, notes: ["changed input"] }),
			/changed the integration worktree/,
		);
	} finally {
		rmSync(cache, { force: true });
		rmSync(integrationManifestPath(name), { force: true });
	}
});

const body =
	"## Summary\n```text\na -> b\n```\n## Evidence\nBefore evidence unavailable. After: recorded checks passed.\n## Merge Danger\n**Door:** two-way\n**Blast Radius:** integration";

test("PR draft requires skill sections and runner-owned closing directives", () => {
	assert.equal(validatePrDraft(body), body);
	const capitalised = body.replace("two-way", "Two-way");
	assert.equal(validatePrDraft(capitalised), capitalised);
	assert.throws(() => validatePrDraft(body.replace("## Evidence", "## Checks")), /Evidence/);
	assert.throws(() => validatePrDraft(`${body}\nCloses #1`), /Runner owns/);
	assert.throws(() => validatePrDraft(body.replace("**Door:** two-way", "")), /merge danger/);
});

test("publication commands preserve drafted content and append deterministic closing lines", () => {
	const commands = landPrCommands(
		{
			name: "test",
			issues: ["1", "2"],
			notes: [],
			roles: undefined,
			tail: "2",
			title: undefined,
		},
		"main",
		body,
	);
	const { args } = commands[1]!;
	const published = args[args.indexOf("--body") + 1]!;
	assert.match(published, /## Evidence/);
	assert.match(published, /Closes #1\nCloses #2/);
	assert.match(commands[1]!.line, /## Merge Danger/);
});
