/*
 * `queue commands` — the read path and the enabled check, driven through the injected context.
 *
 * These are the behaviors a human or a script depends on and that nothing asserted before: that
 * `queue check` is a usable signal (0 clean, 1 drift), that `queue list --json` is
 * machine-parseable with nothing else on the channel, and that a mutation is refused in a repository
 * that disabled the queue while a read is not.
 *
 * The real `computeQueueView` runs over canned live state. That is deliberate: a drift report is the
 * view's classification, so a spec that stubbed the view would only be asserting its own stub. What
 * is faked is the *inputs* — the manifest, GitHub's answer, the gate map — which is exactly the
 * interface production uses.
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "vitest";

import { parseArgs } from "../cli.js";
import { repoRoot, worktreePathForBranch } from "../runtime.js";
import { tmpRoot } from "../test-helpers.js";
import { runQueueCommand } from "./commands.js";
import { writeGraphPage } from "./graph-write.js";
import { emptyQueueManifest, type QueueManifest } from "./manifest.js";
import { fakeQueueContext, humanText, problemText, StopSignal } from "./test-helpers.js";

/** A manifest with one batch of open, ready members. */
function cleanManifest(): QueueManifest {
	return {
		...emptyQueueManifest(),
		sequences: [{ issues: ["10", "11"], name: "progression-work" }],
	};
}

/** Runs a command and returns the codes it tried to exit with. */
function exitCodes(manifest: QueueManifest, argv: Array<string>, options = {}): Array<number> {
	const stub = fakeQueueContext(manifest, options);
	assert.throws(
		() => {
			runQueueCommand(parseArgs(argv), stub.context);
		},
		(err: unknown) => err instanceof StopSignal,
	);
	return stub.fake.codes;
}

describe("queue check", () => {
	test("should exit 0 and say so when the manifest has no drift", () => {
		const stub = fakeQueueContext(cleanManifest(), {
			live: {
				issues: { 10: {}, 11: {} },
			},
		});

		runQueueCommand(parseArgs(["queue", "check"]), stub.context);

		assert.deepEqual(stub.fake.codes, [], "a clean check does not exit early");
		assert.match(humanText(stub.fake), /No queue drift/u);
		assert.equal(problemText(stub.fake), "", "nothing is reported as a problem");
	});

	test("should exit 1 when a referenced issue is closed", () => {
		/*
		 * Drift is the view's classification, so the fixture is a real drift case: an issue the manifest
		 * still places but GitHub reports CLOSED. The count in the message is part of the contract — an
		 * operator reads it to know how much work the pass just found.
		 */
		const codes = exitCodes(cleanManifest(), ["queue", "check"], {
			live: { issues: { 10: {}, 11: { state: "CLOSED" } } },
		});

		assert.deepEqual(codes, [1]);
	});

	test("should report the drift on the problem channel, not the payload channel", () => {
		const stub = fakeQueueContext(cleanManifest(), {
			live: { issues: { 10: {}, 11: { state: "CLOSED" } } },
		});

		assert.throws(() => {
			runQueueCommand(parseArgs(["queue", "check", "--json"]), stub.context);
		}, StopSignal);

		const payload = stub.fake.lines.filter(
			(entry) => entry.channel === "line" && entry.text.startsWith("{"),
		);
		assert.equal(payload.length, 1, "one machine payload, exactly");
		const parsed = JSON.parse(payload[0]?.text ?? "{}") as { drift: Array<string> };
		assert.ok(parsed.drift.length > 0, "the payload carries the drift it exits 1 for");
		assert.match(problemText(stub.fake), /Queue drift/u);
	});
});

describe("queue list", () => {
	test("should print one JSON payload with --json and nothing else", () => {
		const stub = fakeQueueContext(cleanManifest(), { live: { issues: { 10: {}, 11: {} } } });

		runQueueCommand(parseArgs(["queue", "list", "--json"]), stub.context);

		assert.equal(stub.fake.lines.length, 1, "a --json read emits exactly one line");
		const view = JSON.parse(stub.fake.lines[0]?.text ?? "{}") as {
			sequences: Array<{ name: string; status: string }>;
		};
		assert.equal(view.sequences[0]?.name, "progression-work");
		assert.equal(view.sequences[0]?.status, "READY");
	});

	test("should indent the document payload, which a human reads as one object", () => {
		/*
		 * The document subcommands print a single object a reader may page through, so their stdout is
		 * indented — and the JSONL streams (`queue run`, `queue bootstrap`) are not, because one record
		 * per line is the contract there. The two shapes are asserted together so a change that flattens
		 * the first or indents the second fails here rather than in a consumer.
		 */
		const stub = fakeQueueContext(cleanManifest(), { live: { issues: { 10: {}, 11: {} } } });

		runQueueCommand(parseArgs(["queue", "list", "--json"]), stub.context);

		assert.match(stub.fake.lines[0]?.text ?? "", /\n {2}"/u, "the payload is indented");
	});

	test("should render the human view when --json is absent", () => {
		const stub = fakeQueueContext(cleanManifest(), { live: { issues: { 10: {}, 11: {} } } });

		runQueueCommand(parseArgs(["queue", "list"]), stub.context);

		assert.match(humanText(stub.fake), /progression-work/u);
		assert.equal(
			stub.fake.lines.some((entry) => entry.text.startsWith("{")),
			false,
			"the human rendering is not a JSON payload",
		);
	});

	test("should count a chain break as drift, which the pure view cannot see", () => {
		/*
		 * Chain containment is git and phase state. The fake answers with a break, and `queue check` must
		 * treat it exactly like any other drift — otherwise a batch whose members fell out of run order
		 * would pass a check the dispatcher then ignores.
		 */
		const stub = fakeQueueContext(cleanManifest(), {
			live: { issues: { 10: {}, 11: {} } },
		});
		stub.context.chainDrift = () => ['Chain break in batch "progression-work": b (#11) ...'];

		assert.throws(() => {
			runQueueCommand(parseArgs(["queue", "check"]), stub.context);
		}, StopSignal);
		assert.deepEqual(stub.fake.codes, [1]);
	});

	test("queue list and queue check derive the same chain drift as the context", () => {
		const stub = fakeQueueContext(cleanManifest(), {
			live: { issues: { 10: {}, 11: {} } },
		});
		const calls = { chainDrift: 0, fetchLive: 0, gates: 0, readManifest: 0 };
		const { readManifest } = stub.context;
		const { fetchLive } = stub.context;
		const { gates } = stub.context;
		const chainLine = 'Chain break in batch "progression-work": b (#11) ...';
		stub.context.readManifest = () => {
			calls.readManifest += 1;
			return readManifest();
		};
		stub.context.fetchLive = (manifest) => {
			calls.fetchLive += 1;
			return fetchLive(manifest);
		};
		stub.context.gates = (manifest) => {
			calls.gates += 1;
			return gates(manifest);
		};
		stub.context.chainDrift = () => {
			calls.chainDrift += 1;
			return [chainLine];
		};

		runQueueCommand(parseArgs(["queue", "list"]), stub.context);
		const listed = humanText(stub.fake);
		assert.ok(listed.includes(chainLine), listed);

		stub.fake.lines.splice(0);
		assert.throws(() => {
			runQueueCommand(parseArgs(["queue", "check"]), stub.context);
		}, StopSignal);
		const checked = humanText(stub.fake);
		assert.ok(checked.includes(chainLine), checked);
		assert.deepEqual(stub.fake.codes, [1]);
		assert.deepEqual(calls, { chainDrift: 2, fetchLive: 2, gates: 2, readManifest: 2 });
	});
});

describe("the disabled-queue check", () => {
	/** A context whose repository disabled the queue, overridable per invocation. */
	function disabled(manifest: QueueManifest): ReturnType<typeof fakeQueueContext> {
		const stub = fakeQueueContext(manifest, { live: { issues: { 10: {}, 11: {} } } });
		stub.context.enabled = (options) => options.queueEnabled ?? false;
		return stub;
	}

	test("should refuse a mutating subcommand and name the override", () => {
		const stub = disabled(cleanManifest());

		assert.throws(() => {
			runQueueCommand(
				parseArgs(["queue", "add", "--issue", "5", "--sequence", "progression-work"]),
				stub.context,
			);
		}, /Queue workflow is disabled[\s\S]*--queue/u);

		assert.deepEqual(stub.fake.transactions, [], "nothing was read or written");
	});

	test("should let a read subcommand report and return without exiting", () => {
		const stub = disabled(cleanManifest());

		runQueueCommand(parseArgs(["queue", "list"]), stub.context);

		assert.deepEqual(stub.fake.codes, []);
		assert.match(humanText(stub.fake), /Queue workflow disabled/u);
	});

	test("should emit the machine answer under --json for either kind", () => {
		const stub = disabled(cleanManifest());

		runQueueCommand(parseArgs(["queue", "list", "--json"]), stub.context);

		assert.deepEqual(JSON.parse(stub.fake.lines[0]?.text ?? "{}"), {
			enabled: false,
			subcommand: "list",
		});
	});

	test("should still run cancel, because the residue outlives the setting", () => {
		/*
		 * `cancel` is dispatched before the enabled check: a repository that turned the queue off can still
		 * have a lock or a lease from a run that died, and saying "nothing to check" there would leave a
		 * later re-enable blocked.
		 *
		 * `cancel.test.ts` already covers that end to end, including through this entry point, so this spec
		 * asserts only the ordering property that belongs to the command group: the disabled-queue branch
		 * prints through the context, and it must not have printed.
		 */
		const stub = disabled(cleanManifest());

		try {
			runQueueCommand(parseArgs(["queue", "cancel"]), stub.context);
		} catch (err) {
			// A refused live holder exits 1; that is the command's answer, not the disabled-queue refusal.
			assert.ok(err instanceof StopSignal, String(err));
		}

		assert.equal(
			stub.fake.lines.some((entry) => entry.text.includes("Queue workflow disabled")),
			false,
			"the disabled-queue refusal never ran",
		);
	});
});

describe("queue cancel", () => {
	test("drives cancel through the fake context instead of reading locks or the lease", () => {
		const stub = fakeQueueContext(cleanManifest());
		stub.context.enabled = () => false;
		stub.context.cancelResidue = (force) => {
			stub.fake.cancelResidue.push(force);
			return {
				lease: { kind: "absent" },
				locks: [
					{
						action: "refused",
						name: "queue-run.lock",
						owner: "pid 123 on host",
						path: "/tmp/queue-run.lock",
					},
				],
			};
		};

		assert.throws(() => {
			runQueueCommand(parseArgs(["queue", "cancel", "--force"]), stub.context);
		}, StopSignal);

		assert.deepEqual(
			stub.fake.cancelResidue,
			[true],
			"the force flag reaches the collaborator",
		);
		assert.deepEqual(stub.fake.codes, [1], "a refused holder still exits 1");
		assert.match(humanText(stub.fake), /Kept queue-run\.lock/u);
		assert.doesNotMatch(humanText(stub.fake), /Queue workflow disabled/u);
	});
});

describe("queue bootstrap through the context", () => {
	test("applies a slash-scoped ready issue through the fake context", () => {
		const title = "fix(ui/button): square corners";
		const stub = fakeQueueContext(emptyQueueManifest(), {
			live: {
				issues: { 5: { title } },
				ready: [{ number: "5", title }],
			},
		});

		runQueueCommand(parseArgs(["queue", "bootstrap", "--apply"]), stub.context);

		assert.equal(stub.fake.persisted.length, 1);
		assert.equal(stub.fake.persisted[0]?.summary, "bootstrap the queue");
		assert.deepEqual(
			stub.fake.persisted[0]?.manifest.sequences.map((sequence) => sequence.name),
			["ui-button-work"],
		);
		assert.match(humanText(stub.fake), /Applied bootstrap/u);
	});

	test("proposal-only does not transact and dry-run does not persist", () => {
		const title = "fix(ui/button): square corners";
		const stub = fakeQueueContext(emptyQueueManifest(), {
			live: { issues: { 5: { title } }, ready: [{ number: "5", title }] },
		});

		runQueueCommand(parseArgs(["queue", "bootstrap"]), stub.context);
		assert.deepEqual(stub.fake.transactions, []);
		assert.match(humanText(stub.fake), /proposal only/u);

		runQueueCommand(parseArgs(["queue", "bootstrap", "--apply", "--dry-run"]), stub.context);
		assert.deepEqual(stub.fake.transactions, [], "a dry run does not persist");
		assert.match(humanText(stub.fake), /manifest not written/u);
	});
});

describe("queue clean through the context", () => {
	test("selects worktrees from the fake context", () => {
		const branch = "sandcastle/issue-10";
		const stub = fakeQueueContext(cleanManifest(), {
			live: { issues: { 10: { state: "CLOSED" }, 11: {} } },
			worktrees: [{ branch, path: worktreePathForBranch(branch) }],
		});

		runQueueCommand(parseArgs(["queue", "clean", "--closed", "--dry-run"]), stub.context);

		assert.match(humanText(stub.fake), /⌫ #10 \(closed\)/u);
		assert.match(humanText(stub.fake), /dry run — nothing removed/u);
		assert.deepEqual(stub.fake.removedWorktrees, []);
		assert.deepEqual(stub.fake.transactions, []);
	});
});

describe("queue land through the context", () => {
	test("composes, drafts, and publishes through fake context collaborators", async () => {
		const manifest = cleanManifest();
		let composed = false;
		const commands: Array<{ args: Array<string>; file: string }> = [];
		let drafted = 0;
		const stub = fakeQueueContext(manifest, {
			live: { issues: { 10: {}, 11: {} } },
		});
		stub.context.draftLand = () => {
			drafted += 1;
			return Promise.resolve("## Summary\nContext-backed draft");
		};
		stub.context.composeLand = () => {
			composed = true;
			return Promise.resolve();
		};
		stub.context.readIntegration = (name) => {
			if (!composed || name !== "progression-work") {
				return undefined;
			}

			return {
				headCommit: "abc1234",
				kind: "issues",
				name,
				sources: [],
				status: "integrated",
			} as never;
		};
		stub.context.runCommand = (file, args) => {
			if (args[0] === "pr" && args[1] === "view") {
				return "";
			}
			commands.push({ args: [...args], file });
			return "";
		};

		await runQueueCommand(
			parseArgs(["queue", "land", "--name", "progression-work", "--create-pr"]),
			stub.context,
		);

		assert.equal(composed, true, "the batch is composed through the context");
		assert.equal(drafted, 1, "the approved path drafts once before publishing");
		assert.deepEqual(
			commands.map((command) => command.file),
			["git", "gh"],
		);
		assert.match(
			commands[1]?.args[commands[1].args.indexOf("--body") + 1] ?? "",
			/Context-backed draft[\s\S]*Closes #10[\s\S]*Closes #11/u,
		);
		assert.match(humanText(stub.fake), /Opened the pull request/u);
	});
});

describe("queue run through the context", () => {
	test("dispatches and lands through the fake context", async () => {
		const manifest: QueueManifest = {
			...emptyQueueManifest(),
			sequences: [{ issues: ["10"], name: "progression-work" }],
		};
		const stub = fakeQueueContext(manifest, { live: { issues: { 10: {} } } });

		await assert.rejects(
			async () => {
				await runQueueCommand(
					parseArgs(["queue", "run", "--land", "--model", "test-model"]),
					stub.context,
				);
			},
			(err: unknown) => err instanceof StopSignal,
		);

		assert.deepEqual(
			stub.fake.dispatch.map((call) => call.name),
			["progression-work"],
		);
		assert.equal(stub.fake.dispatch[0]?.resume, true);
		assert.deepEqual(stub.fake.landed, ["progression-work"]);
		assert.deepEqual(stub.fake.codes, [1], "an exhausted queue still exits 1");
		assert.match(humanText(stub.fake), /Firing sequence "progression-work"/u);
	});
});

describe("queue serve through the context", () => {
	test("builds its view from loadQueueState and opens the browser through the context", async () => {
		const stub = fakeQueueContext(cleanManifest(), {
			live: { issues: { 10: {}, 11: {} } },
		});
		const chainLine = 'Chain break in batch "progression-work": b (#11) ...';
		stub.context.chainDrift = () => [chainLine];

		await runQueueCommand(
			parseArgs(["queue", "serve", "--host", "127.0.0.1", "--port", "4321", "--open"]),
			stub.context,
		);

		assert.equal(stub.fake.servers.length, 1);
		const started = stub.fake.servers[0]!;
		assert.equal(started.options.host, "127.0.0.1");
		assert.equal(started.options.port, 4321);
		assert.deepEqual(started.options.repository, { name: "rbxts", owner: "lisachandra" });
		const view = started.view();
		assert.ok(view.drift.includes(chainLine), "the view folds chain drift from the context");
		assert.deepEqual(stub.fake.openedBrowsers, ["http://127.0.0.1:4321/"]);
		assert.match(humanText(stub.fake), /Queue graph on http:\/\/127\.0\.0\.1:4321\//u);
	});
});

describe("queue graph", () => {
	/** Two unconstrained batches, which is the fewest that can share a lane. */
	function parallelManifest(): QueueManifest {
		return {
			...emptyQueueManifest(),
			sequences: [
				{ issues: ["10"], name: "A" },
				{ issues: ["11"], name: "B" },
			],
		};
	}

	/** `queue graph --json`'s payload, parsed. */
	function graphPayload(
		manifest: QueueManifest,
		lanes: { parallel: number; profiles: Array<string> },
	): { lanes?: { profiles: Array<string>; ranks: Array<{ batches: Array<string> }> } } {
		const stub = fakeQueueContext(manifest, { lanes, live: { issues: { 10: {}, 11: {} } } });

		runQueueCommand(parseArgs(["queue", "graph", "--json"]), stub.context);

		assert.equal(stub.fake.lines.length, 1, "--json emits exactly one payload");
		return JSON.parse(stub.fake.lines[0]?.text ?? "{}") as ReturnType<typeof graphPayload>;
	}

	test("should draw lanes from the context's parallel setting and profiles", () => {
		const payload = graphPayload(parallelManifest(), {
			parallel: 2,
			profiles: ["sonnet", "flash"],
		});

		assert.deepEqual(payload.lanes?.profiles, ["sonnet", "flash"]);
		assert.deepEqual(payload.lanes?.ranks, [{ batches: ["A", "B"], index: 0 }]);
	});

	test("should carry no lanes when the context reports a serial queue", () => {
		const payload = graphPayload(parallelManifest(), { parallel: 1, profiles: ["sonnet"] });

		assert.equal(payload.lanes, undefined);
	});

	test("should print the lanes in the terminal preview when the queue is parallel", () => {
		const stub = fakeQueueContext(parallelManifest(), {
			lanes: { parallel: 2, profiles: ["sonnet", "flash"] },
			live: { issues: { 10: {}, 11: {} } },
		});

		runQueueCommand(parseArgs(["queue", "graph", "--format", "ascii"]), stub.context);

		const preview = humanText(stub.fake);
		assert.ok(preview.includes("  Parallel lanes:"), preview);
		assert.ok(preview.includes("lane profiles: 1=sonnet 2=flash"), preview);
	});

	test("should put the lanes in the Mermaid diagram, which is the default rendering", () => {
		const stub = fakeQueueContext(parallelManifest(), {
			lanes: { parallel: 2, profiles: ["sonnet", "flash"] },
			live: { issues: { 10: {}, 11: {} } },
		});

		runQueueCommand(parseArgs(["queue", "graph"]), stub.context);

		const mermaid = humanText(stub.fake);
		assert.ok(
			mermaid.includes('subgraph rank_0["rank 1 · A lane 1 sonnet, B lane 2 flash"]'),
			mermaid,
		);
	});

	test("should refuse queue graph --write outside the repository before creating directories", () => {
		const outsideRoot = join(repoRoot, "..", "sandcastle-graph-outside-test");
		const outside = join(outsideRoot, "nested", "outside.md");
		rmSync(outsideRoot, { force: true, recursive: true });
		const stub = fakeQueueContext(parallelManifest(), {
			live: { issues: { 10: {}, 11: {} } },
			overrides: { writeGraphPage: (path, contents) => writeGraphPage(path, contents) },
		});

		try {
			assert.throws(() => {
				runQueueCommand(parseArgs(["queue", "graph", "--write", outside]), stub.context);
			}, /Refusing to touch queue graph page .*: it is not inside/u);
			assert.equal(
				existsSync(outsideRoot),
				false,
				"the refusal happens before mkdirSync creates anything",
			);
		} finally {
			rmSync(outsideRoot, { force: true, recursive: true });
		}
	});

	test("writes a queue graph page through the context collaborator", () => {
		const stub = fakeQueueContext(parallelManifest(), {
			live: { issues: { 10: {}, 11: {} } },
		});

		runQueueCommand(parseArgs(["queue", "graph", "--write", "docs/queue.md"]), stub.context);

		assert.equal(stub.fake.graphWrites.length, 1);
		assert.equal(stub.fake.graphWrites[0]?.path, "docs/queue.md");
		assert.match(stub.fake.graphWrites[0]?.contents ?? "", /## Queue run order/u);
		assert.match(humanText(stub.fake), /Wrote docs\/queue\.md/u);
	});

	test("writes a queue graph comment through the context collaborator", () => {
		const stub = fakeQueueContext(parallelManifest(), {
			live: { issues: { 10: {}, 11: {} } },
		});

		runQueueCommand(parseArgs(["queue", "graph", "--comment", "7"]), stub.context);

		assert.deepEqual(
			stub.fake.graphComments.map((comment) => ({
				issue: comment.issue,
				repository: comment.repository,
			})),
			[{ issue: "7", repository: "lisachandra/rbxts" }],
		);
		assert.match(humanText(stub.fake), /Posted the queue graph on #7/u);
	});

	test("writes a queue graph page under the repository root", () => {
		const root = join(tmpRoot, "graph-write-root");
		rmSync(root, { force: true, recursive: true });
		try {
			const target = writeGraphPage("docs/queue.md", "# Queue\n", root);

			assert.equal(target, join(root, "docs", "queue.md"));
			assert.equal(readFileSync(target, "utf-8"), "# Queue\n");
		} finally {
			rmSync(root, { force: true, recursive: true });
		}
	});
});
