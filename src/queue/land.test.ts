import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "vitest";

import { parseArgs } from "../cli.js";
import { config, io } from "../runtime.js";
import { registerTestHooks, tmpRoot } from "../test-helpers.js";
import { createQueueContext, type QueueContext } from "./context.js";
import {
	compositionDrift,
	landPrBody,
	landPrCommands,
	landPrTitle,
	resolveLandTarget,
	runQueueLand,
	staleComposition,
} from "./land.js";
import {
	emptyQueueManifest,
	type QueueManifest,
	readQueueManifest,
	writeQueueManifest,
} from "./manifest.js";

registerTestHooks();

function hasControlCharacter(text: string): boolean {
	return [...text].some((character) => {
		const code = character.codePointAt(0) ?? 0;
		return (code < 32 && code !== 10) || (code >= 127 && code <= 159);
	});
}

function manifest(overrides: Partial<QueueManifest> = {}): QueueManifest {
	return {
		...emptyQueueManifest(),
		sequences: [
			{
				issues: ["382", "383"],
				name: "ui-wiring-work",
				notes: "one run\n382 shell → 383 data seam",
				roles: { "382": "shell + ScreenHost" },
				title: "ui wiring",
			},
		],
		...overrides,
	};
}

const primary = join(tmpRoot, "land-primary");
const relativeManifest = "sandcastle.queue.land.json";

/** Source entries as the integration manifest records them. */
const staleMember = {
	branch: "sandcastle/issue-382",
	commit: "abc1234",
	issue: "382",
	name: "issue-382",
	order: 1,
};
const tailMember = {
	branch: "sandcastle/issue-383",
	commit: "def5678",
	issue: "383",
	name: "issue-383",
	order: 1,
};

/** A composition manifest, loose enough for the seams under test. */
function composition(
	status: string,
	sources: Array<Record<string, unknown>>,
	headCommit?: string,
): never {
	return {
		headCommit,
		kind: "issues",
		name: "ui-wiring-work",
		sources,
		status,
	} as never;
}

/** Points the queue at a staged manifest and stubs the one git call path resolution needs. */
function stageQueue(queue: QueueManifest = manifest()): void {
	config.queue.file = relativeManifest;
	config.queue.commit = false;
	config.queue.lease = "off";
	writeQueueManifest(queue, join(primary, relativeManifest));

	io.execSync = ((command: string) => {
		const text = String(command);
		if (text.startsWith("gh issue list")) {
			return "[]";
		}

		throw new Error(`unexpected execSync: ${text}`);
	}) as typeof io.execSync;
	io.execFileSync = ((command: string, args?: string | ReadonlyArray<string>) => {
		const argv = Array.isArray(args) ? args.map(String) : [];
		if (command === "git" && argv.includes("--git-common-dir")) {
			return join(primary, ".git");
		}

		throw new Error(`unexpected execFileSync: ${command} ${argv.join(" ")}`);
	}) as typeof io.execFileSync;
}

/** Production context over staged queue state, with the test's collaborator overrides. */
function contextFor(
	options: ReturnType<typeof parseArgs>,
	overrides: Partial<QueueContext> = {},
): QueueContext {
	return { ...createQueueContext(options), ...overrides };
}

/** Runs a landing while capturing the lines it reports. */
async function capture(run: () => Promise<void>): Promise<string> {
	const lines: Array<string> = [];
	const original = console.log;
	console.log = ((...args: Array<unknown>) => {
		lines.push(args.map(String).join(" "));
	}) as typeof console.log;
	try {
		await run();
	} finally {
		console.log = original;
	}

	return lines.join("\n");
}

/** Sync variant of {@link capture} for the synchronous finish path. */
function captureSync(run: () => void): string {
	const lines: Array<string> = [];
	const original = console.log;
	console.log = ((...args: Array<unknown>) => {
		lines.push(args.map(String).join(" "));
	}) as typeof console.log;
	try {
		run();
	} finally {
		console.log = original;
	}

	return lines.join("\n");
}

describe("queue landing", () => {
	test("resolves the tail, members, roles, and quoted notes of a batch", () => {
		const target = resolveLandTarget(manifest(), "ui-wiring-work");

		assert.equal(target.tail, "383");
		assert.deepEqual(target.issues, ["382", "383"]);
		assert.deepEqual(target.notes, ["one run", "382 shell → 383 data seam"]);
		assert.equal(target.roles?.["382"], "shell + ScreenHost");
	});

	test("refuses an unknown batch, naming the ones that exist", () => {
		assert.throws(
			() => resolveLandTarget(manifest(), "nope-work"),
			/No batch named "nope-work" in the queue manifest\. Batches: ui-wiring-work\./u,
		);
	});

	test("refuses a batch with no members rather than composing nothing", () => {
		assert.throws(
			() =>
				resolveLandTarget(
					manifest({ sequences: [{ issues: [], name: "empty-work" }] }),
					"empty-work",
				),
			/has no members to compose/u,
		);
	});

	test("titles the pull request in conventional format so commitlint-gated merges accept it", () => {
		assert.equal(
			landPrTitle(resolveLandTarget(manifest(), "ui-wiring-work")),
			"chore(integration): land ui-wiring-work (ui wiring)",
		);
		assert.equal(
			landPrTitle(
				resolveLandTarget(
					manifest({ sequences: [{ issues: ["1"], name: "solo-work" }] }),
					"solo-work",
				),
			),
			"chore(integration): land solo-work",
		);
	});

	test("land PR body note lines carry stripped text and preserve line structure", () => {
		const hostile = "\u001b[31m\u009b\u007f\t\r";
		const target = resolveLandTarget(
			manifest({
				sequences: [
					{
						issues: ["382", "383"],
						name: "ui-wiring-work",
						notes: `one ${hostile}run\n382 \u009bsecond\u001b`,
						roles: { "382": `shell ${hostile}role` },
						title: `ui ${hostile}wiring`,
					},
				],
			}),
			"ui-wiring-work",
		);

		assert.deepEqual(target.notes, ["one [31mrun", "382 second"]);
		assert.equal(target.roles?.["382"], "shell [31mrole");
		assert.equal(target.title, "ui [31mwiring");

		const title = landPrTitle(target);
		const body = landPrBody(target);
		const lines = body.split("\n");
		assert.equal(hasControlCharacter(title), false);
		assert.equal(hasControlCharacter(body), false);
		assert.ok(lines.includes("> one [31mrun"), lines.join("\n"));
		assert.ok(lines.includes("> 382 second"), lines.join("\n"));
		assert.match(body, /Members in run order: #382 shell \[31mrole, #383/u);
		assert.deepEqual(
			lines.filter((line) => line.startsWith("Closes #")),
			["Closes #382", "Closes #383"],
		);

		const commands = landPrCommands(target, "main");
		assert.equal(
			hasControlCharacter(commands.map((command) => command.line).join("\n")),
			false,
		);
	});

	test("closes every member from the body, and says what each member did", () => {
		const body = landPrBody(resolveLandTarget(manifest(), "ui-wiring-work"));

		assert.match(body, /Members in run order: #382 shell \+ ScreenHost, #383/u);
		assert.match(body, /> one run/u);
		assert.deepEqual(
			body.split("\n").filter((line) => line.startsWith("Closes #")),
			["Closes #382", "Closes #383"],
		);
	});

	test("reports a composition built from a tail the batch has moved past", () => {
		const target = resolveLandTarget(manifest(), "ui-wiring-work");
		const stale = staleComposition(
			composition("aborted", [staleMember]),
			target,
			() => undefined,
		);

		assert.equal(stale.length, 1);
		assert.match(stale[0] ?? "", /composed from issue-382, but the batch's tail is now #383/u);
	});

	test("reports a member branch that was rewritten after it was composed", () => {
		const target = resolveLandTarget(manifest(), "ui-wiring-work");
		const stale = staleComposition(
			composition("aborted", [tailMember]),
			target,
			() => "c0ffee7",
			() => false,
		);

		assert.equal(stale.length, 1);
		assert.match(
			stale[0] ?? "",
			/issue-383 was rewritten to c0ffee7 since it was composed at def5678/u,
		);
	});

	test("a member branch that only gained commits is merged forward, not rebuilt", () => {
		const target = resolveLandTarget(manifest(), "ui-wiring-work");
		const drift = compositionDrift(
			composition("ready-for-human-merge", [tailMember], "def5678"),
			target,
			() => "c0ffee7",
			() => true,
		);

		assert.deepEqual(drift.divergent, []);
		assert.deepEqual(drift.advanced, [{ commit: "c0ffee7", index: 0 }]);
		assert.equal(drift.grownTail, false);
	});

	test("a new tail that carries every composed source is appended, not rebuilt", () => {
		const target = resolveLandTarget(manifest(), "ui-wiring-work");
		const drift = compositionDrift(
			composition("ready-for-human-merge", [staleMember], "abc1234"),
			target,
			(branch) => (branch === "sandcastle/issue-383" ? "def5678" : "abc1234"),
			() => true,
		);

		assert.deepEqual(drift.divergent, []);
		assert.equal(drift.grownTail, true);
	});

	test("queue land merges new member commits into a finished composition", async () => {
		stageQueue();
		const resets: Array<string> = [];
		const advanced: Array<string> = [];

		const output = await capture(async () => {
			const options = parseArgs(["queue", "land", "--name", "ui-wiring-work"]);
			await runQueueLand(
				options,
				contextFor(options, {
					advanceIntegration: (composed) => {
						advanced.push(composed.name);
					},
					composeLand: () => Promise.resolve(),
					compositionDrift: () => ({
						advanced: [{ commit: "c0ffee7", index: 0 }],
						divergent: [],
						grownTail: false,
					}),
					readIntegration: () =>
						composition("ready-for-human-merge", [tailMember], "def5678"),
					resetIntegration: (name: string) => {
						resets.push(name);
					},
					runCommand: () => "",
				}),
			);
		});

		assert.deepEqual(resets, [], "new commits must not throw the composition away");
		assert.deepEqual(advanced, ["ui-wiring-work"]);
		assert.match(output, /Merging new member commits/u);
	});

	test("reports a member the batch no longer carries", () => {
		const target = resolveLandTarget(manifest(), "ui-wiring-work");
		const stale = staleComposition(
			composition("aborted", [
				tailMember,
				{
					branch: "sandcastle/issue-999",
					commit: "f00d123",
					issue: "999",
					name: "issue-999",
					order: 2,
				},
			]),
			target,
			() => undefined,
		);

		assert.deepEqual(stale, ["the batch no longer carries #999"]);
	});

	test("keeps a composition that still matches its batch", () => {
		const target = resolveLandTarget(manifest(), "ui-wiring-work");

		assert.deepEqual(
			staleComposition(composition("aborted", [tailMember]), target, () => "def5678"),
			[],
		);
		assert.deepEqual(
			staleComposition(
				{ kind: "integrations", name: "ui-wiring-work", sources: [] } as never,
				target,
				() => "def5678",
			),
			[],
			"an integration of integrations has no tail to compare",
		);
	});

	test("authorized publication drafts before push and preserves runner-owned issue closures", async () => {
		stageQueue();
		const calls: Array<string> = [];
		const options = parseArgs(["queue", "land", "--name", "ui-wiring-work", "--create-pr"]);
		await runQueueLand(
			options,
			contextFor(options, {
				composeLand: async () => {},
				readIntegration: () =>
					composition("ready-for-human-merge", [tailMember], "def5678"),
				draftLand: async () => {
					calls.push("draft");
					return "## Summary\nSkill-backed draft";
				},
				runCommand: (file, args) => {
					if (args[0] === "pr" && args[1] === "view") {
						return "";
					}
					calls.push(file);
					if (file === "gh") {
						assert.match(
							args[args.indexOf("--body") + 1]!,
							/Skill-backed draft[\s\S]*Closes #382/,
						);
					}
					return "";
				},
			}),
		);
		assert.deepEqual(calls, ["draft", "git", "gh"]);
	});

	test("publishes with one push and one PR: sandcastle never merges", () => {
		const commands = landPrCommands(resolveLandTarget(manifest(), "ui-wiring-work"), "main");

		assert.deepEqual(
			commands.map((command) => command.file),
			["git", "gh"],
		);
		assert.deepEqual(commands[0]?.args, [
			"push",
			"-u",
			"origin",
			"sandcastle/integration/ui-wiring-work",
		]);
		assert.equal(commands[1]?.args[0], "pr");
		assert.ok(commands[1]?.args.includes("sandcastle/integration/ui-wiring-work"));
		assert.ok(
			commands.some((command) => command.line.includes("gh pr create --base main")),
			"the printed path must be runnable by hand",
		);
		assert.ok(
			!commands.some((command) => command.args.includes("merge")),
			"landing hands the merge to a human",
		);
	});

	test("refuses to hand over a composition built from a tail the batch has moved past", async () => {
		stageQueue();
		let composed = false;

		const options = parseArgs(["queue", "land", "--name", "ui-wiring-work"]);
		await assert.rejects(
			runQueueLand(
				options,
				contextFor(options, {
					composeLand: () => {
						composed = true;
						return Promise.resolve();
					},
					readIntegration: () => composition("aborted", [staleMember]),
				}),
			),
			/Rebuild it with `pnpm sandcastle queue land --name ui-wiring-work --recompose`/u,
		);
		assert.equal(composed, false, "a stale composition must not be resumed before it is reset");
	});

	test("--recompose resets a stale composition and composes the batch again", async () => {
		stageQueue();
		const resets: Array<string> = [];
		let composed = false;

		const output = await capture(async () => {
			const options = parseArgs(["queue", "land", "--name", "ui-wiring-work", "--recompose"]);
			await runQueueLand(
				options,
				contextFor(options, {
					composeLand: () => {
						composed = true;
						return Promise.resolve();
					},
					readIntegration: () =>
						composed
							? composition("ready-for-human-merge", [tailMember], "def5678")
							: composition("aborted", [staleMember]),
					resetIntegration: (name: string) => {
						resets.push(name);
					},
					runCommand: () => "",
				}),
			);
		});

		assert.deepEqual(resets, ["ui-wiring-work"]);
		assert.equal(composed, true);
		assert.match(output, /↺ Recomposing "ui-wiring-work"/u);
		assert.match(output, /Open the pull request yourself/u);
	});

	test("--recompose rebuilds an unfinished composition that still matches the batch", async () => {
		stageQueue();
		const resets: Array<string> = [];
		let composed = false;

		await capture(async () => {
			const options = parseArgs(["queue", "land", "--name", "ui-wiring-work", "--recompose"]);
			await runQueueLand(
				options,
				contextFor(options, {
					composeLand: () => {
						composed = true;
						return Promise.resolve();
					},
					readIntegration: () =>
						composed
							? composition("ready-for-human-merge", [tailMember], "def5678")
							: composition("blocked", [tailMember]),
					resetIntegration: (name: string) => {
						resets.push(name);
					},
					runCommand: () => "",
				}),
			);
		});

		assert.deepEqual(resets, ["ui-wiring-work"]);
		assert.equal(composed, true);
	});

	test("--recompose leaves a composition that is ready for the human merge alone", async () => {
		stageQueue();
		const resets: Array<string> = [];

		const output = await capture(async () => {
			const options = parseArgs(["queue", "land", "--name", "ui-wiring-work", "--recompose"]);
			await runQueueLand(
				options,
				contextFor(options, {
					composeLand: () => Promise.resolve(),
					readIntegration: () =>
						composition("ready-for-human-merge", [tailMember], "def5678"),
					resetIntegration: (name: string) => {
						resets.push(name);
					},
					runCommand: () => "",
				}),
			);
		});

		assert.deepEqual(
			resets,
			[],
			"rebuilding a finished composition would throw its review away",
		);
		assert.match(output, /Open the pull request yourself/u);
		assert.doesNotMatch(output, /Recomposing/u);
	});

	test("--finish clears the gates waiting on the batch before deleting it", () => {
		config.queue.file = relativeManifest;
		config.queue.commit = false;
		config.queue.lease = "off";
		writeQueueManifest(
			manifest({
				sequences: [
					{ issues: ["382", "383"], name: "ui-wiring-work" },
					{ after: "ui-wiring-work", issues: ["414"], name: "club-system-work" },
				],
			}),
			join(primary, relativeManifest),
		);

		const originalExecSync = io.execSync;
		const originalExecFileSync = io.execFileSync;
		io.execSync = ((command: string) => {
			const text = String(command);
			if (text.startsWith("gh issue list")) {
				return JSON.stringify([
					{ labels: [], number: 382, state: "CLOSED", title: "shell" },
					{ labels: [], number: 383, state: "CLOSED", title: "data seam" },
					{ labels: [], number: 414, state: "OPEN", title: "club schema" },
				]);
			}

			if (text.startsWith("gh repo view")) {
				return "owner/repo";
			}

			throw new Error(`unexpected execSync: ${text}`);
		}) as typeof io.execSync;
		io.execFileSync = ((command: string, args?: string | ReadonlyArray<string>) => {
			const argv = Array.isArray(args) ? args.map(String) : [];
			if (command === "git" && argv.includes("--git-common-dir")) {
				return join(primary, ".git");
			}

			if (command === "gh" && argv[0] === "api") {
				return JSON.stringify({
					data: { repository: { i382: null, i383: null } },
				});
			}

			throw new Error(`unexpected execFileSync: ${command} ${argv.join(" ")}`);
		}) as typeof io.execFileSync;
		try {
			const options = parseArgs(["queue", "land", "--name", "ui-wiring-work", "--finish"]);
			const output = captureSync(() => {
				runQueueLand(options, contextFor(options, { runCommand: () => "" }));
			});

			assert.match(output, /Landed "ui-wiring-work"/u);
			assert.match(output, /cleared 1 after gate/u);
			const next = readQueueManifest(join(primary, relativeManifest));
			assert.deepEqual(
				next.sequences.map((sequence) => sequence.name),
				["club-system-work"],
				"the landed batch leaves the queue",
			);
			assert.equal(
				next.sequences[0]?.after,
				undefined,
				"a gate on a landed integration is stale bookkeeping, not information",
			);
			assert.deepEqual(next.sequences[0]?.issues, ["414"], "the consumer keeps its members");
		} finally {
			io.execSync = originalExecSync;
			io.execFileSync = originalExecFileSync;
		}
	});
});
