import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "vitest";

import { createAgent, diracAgent, fetchIssueLabels, resolveBackendEffort } from "./agent.js";
import { io, packageRoot } from "./runtime.js";
import { registerTestHooks, stubExecSync, tmpRoot, withEnv } from "./test-helpers.js";
import type { AgentBackend } from "./types.js";

registerTestHooks();

const MARKER = "C:/sandcastle/markers/1.design.completed";
const SOME_TOKEN = "completion-token";

describe("skills and issue metadata", () => {
	test("fetchIssueLabels returns [] on failure and parses labels", () => {
		io.execSync = () => {
			throw new Error("gh down");
		};

		assert.deepEqual(fetchIssueLabels("1"), []);

		stubExecSync(JSON.stringify({ labels: [{ name: "ecs" }, { name: "" }, {}] }));
		assert.deepEqual(fetchIssueLabels("1"), ["ecs"]);
	});
});

describe("diracAgent", () => {
	test("buildPrintCommand and parseStreamLine", () => {
		const agent = diracAgent("gpt", {
			effort: "high",
			env: { OPENAI_API_KEY: "k" },
		});
		const command = agent.buildPrintCommand({
			dangerouslySkipPermissions: true,
			prompt: "hi",
		});
		assert.match(command.command, /dirac-wrapper\.sh/);
		assert.match(command.command, /-y/);
		assert.match(command.command, /'--reasoning-effort' 'high'/);
		assert.match(command.command, /'--api-error-max-retries' '0'/);
		assert.equal(command.stdin, "hi");

		assert.deepEqual(agent.parseStreamLine("not-json"), []);
		assert.deepEqual(agent.parseStreamLine(JSON.stringify({ type: "task_started" })), []);

		const userEvents = agent.parseStreamLine(
			JSON.stringify({
				content: {
					type: "markdown",
					content: `user prompt with ${SOME_TOKEN}`,
					isReasoning: false,
					role: "user",
				},
			}),
		);
		assert.deepEqual(userEvents, []);

		const assistantEvents = agent.parseStreamLine(
			JSON.stringify({
				content: {
					type: "markdown",
					content: "partial",
					isReasoning: false,
					role: "assistant",
				},
			}),
		);
		assert.deepEqual(assistantEvents, [{ type: "text", text: "partial" }]);

		const card = agent.parseStreamLine(
			JSON.stringify({
				content: {
					type: "card",
					card: { body: "plan body" },
				},
			}),
		);
		assert.deepEqual(card, [{ type: "result", result: "plan body" }]);

		const usage = agent.parseStreamLine(
			JSON.stringify({
				content: {
					type: "api_status",
					status: {
						cacheReads: 1,
						cacheWrites: 2,
						tokensIn: 3,
						tokensOut: 4,
					},
				},
			}),
		);
		assert.deepEqual(usage, [
			{
				type: "usage",
				usage: {
					cacheCreationInputTokens: 2,
					cacheReadInputTokens: 1,
					inputTokens: 3,
					outputTokens: 4,
				},
			},
		]);
	});

	test("diracAgent forwards max effort untouched (natively supported)", () => {
		const agent = diracAgent("gpt", { effort: "max" });
		const command = agent.buildPrintCommand({
			dangerouslySkipPermissions: false,
			prompt: "hi",
		});
		assert.match(command.command, /'--reasoning-effort' 'max'/);
		assert.doesNotMatch(command.command, /--reasoning-effort xhigh/);
	});

	test("resolveBackendEffort keeps xhigh only for a zcode model that declares it", () => {
		// claude-sonnet-5-5 registers xhigh|max, so lowering xhigh to high would be refused.
		assert.equal(resolveBackendEffort("xhigh", "zcode", ["max", "xhigh"]), "xhigh");
		assert.equal(resolveBackendEffort("max", "zcode", ["max", "xhigh"]), "max");
		// glm/deepseek register low|high|max, so xhigh still maps down to high.
		assert.equal(resolveBackendEffort("xhigh", "zcode", ["high", "low", "max"]), "high");
		assert.equal(resolveBackendEffort("xhigh", "zcode", []), "high");
		// Declared levels are a zcode concern; other backends keep their own mapping.
		assert.equal(resolveBackendEffort("max", "pi", ["max", "xhigh"]), "xhigh");
		assert.equal(resolveBackendEffort("max", "dirac", ["xhigh"]), "max");
	});
});

describe("createAgent", () => {
	const backends: ReadonlyArray<AgentBackend> = [
		"claude-code",
		"codex",
		"copilot",
		"cursor",
		"dirac",
		"opencode",
		"pi",
		"zcode",
	];

	test("createAgent and resolveBackendEffort drive the upstream table while preserving dirac and zcode exceptions", () => {
		assert.equal(resolveBackendEffort("max", "dirac"), "max");
		assert.equal(resolveBackendEffort("max", "claude-code"), "max");
		assert.equal(resolveBackendEffort("max", "zcode"), "max");
		assert.equal(resolveBackendEffort("xhigh", "zcode"), "high");
		assert.equal(resolveBackendEffort("high", "zcode"), "high");
		assert.equal(resolveBackendEffort("low", "zcode"), "low");
		assert.equal(resolveBackendEffort("max", "pi"), "xhigh");
		assert.equal(resolveBackendEffort("max", "codex"), "xhigh");
		assert.equal(resolveBackendEffort("max", "copilot"), "high");
		assert.equal(resolveBackendEffort("xhigh", "copilot"), "high");
		assert.equal(resolveBackendEffort("low", "copilot"), "low");
		assert.equal(resolveBackendEffort("max", "cursor"), "max");
		assert.equal(resolveBackendEffort("max", "opencode"), "max");
		assert.equal(resolveBackendEffort("max"), "xhigh");
		assert.equal(resolveBackendEffort("high", "dirac"), "high");

		const stubProvider = (name: string) => ({
			buildPrintCommand: () => ({ command: "stub", stdin: "prompt" }),
			captureSessions: false,
			env: {},
			name,
			parseStreamLine: () => [],
		});
		io.claudeCode = ((model: string) =>
			stubProvider(`claude-code:${model}`)) as unknown as typeof io.claudeCode;
		io.codex = ((model: string) =>
			stubProvider(`codex:${model}`)) as unknown as typeof io.codex;
		io.copilot = ((model: string) =>
			stubProvider(`copilot:${model}`)) as unknown as typeof io.copilot;
		io.cursor = ((model: string) =>
			stubProvider(`cursor:${model}`)) as unknown as typeof io.cursor;
		io.opencode = ((model: string) =>
			stubProvider(`opencode:${model}`)) as unknown as typeof io.opencode;
		io.pi = ((model: string) => stubProvider(`pi:${model}`)) as unknown as typeof io.pi;

		const warnings: Array<string> = [];
		const originalWarn = console.warn;
		console.warn = (...args: Array<unknown>) => {
			warnings.push(args.map(String).join(" "));
		};

		try {
			createAgent("claude-code", "m", "max", MARKER);
			createAgent("codex", "m", "max", MARKER);
			createAgent("codex", "m", "high", MARKER);
			createAgent("pi", "m", "max", MARKER);
			createAgent("copilot", "m", "max", MARKER);
			createAgent("cursor", "m", "max", MARKER);
			createAgent("opencode", "m", "low", MARKER);
		} finally {
			console.warn = originalWarn;
		}

		assert.deepEqual(warnings, [
			'  ⚠ Effort "max" is not supported by codex; using "xhigh" (highest supported).',
			'  ⚠ Effort "max" is not supported by pi; using "xhigh" (highest supported).',
			'  ⚠ Effort "max" is not supported by copilot; using "high" (highest supported).',
			'  ⚠ Effort "max" is not supported by cursor; ignoring.',
			'  ⚠ Effort "low" is not supported by opencode; ignoring.',
		]);
	});

	test("returns a marker-wrapped provider for every backend", () => {
		const stubProvider = <T>(name: string) =>
			((model: string) => ({
				buildPrintCommand: () => ({ command: "stub", stdin: "prompt" }),
				captureSessions: false,
				env: {},
				name: `${name}:${model}`,
				parseStreamLine: () => [],
			})) as unknown as T;

		io.pi = stubProvider<typeof io.pi>("pi");
		io.codex = stubProvider<typeof io.codex>("codex");
		io.claudeCode = stubProvider<typeof io.claudeCode>("claude-code");
		io.cursor = stubProvider<typeof io.cursor>("cursor");
		io.opencode = stubProvider<typeof io.opencode>("opencode");
		io.copilot = stubProvider<typeof io.copilot>("copilot");

		for (const backend of backends) {
			// A well-formed zcode model (the preflight rejects bare stubs like "m").
			const model = backend === "zcode" ? "prov/model-m" : "m";
			const agent = createAgent(backend, model, "low", MARKER);
			assert.equal(
				agent.name,
				backend === "dirac" || backend === "zcode" ? backend : `${backend}:m`,
			);
			assert.equal(agent.env.SANDCASTLE_MARKER_COMPLETED, MARKER);
			assert.match(
				agent.buildPrintCommand({ dangerouslySkipPermissions: false, prompt: "p" }).command,
				/agent-wrapper\.sh/,
			);
		}
	});

	test("maps copilot effort to its supported range", () => {
		let receivedEffort: string | undefined;
		io.copilot = ((_model: string, options?: { effort?: string }) => {
			receivedEffort = options?.effort;
			return {
				buildPrintCommand: () => ({ command: "stub", stdin: "prompt" }),
				captureSessions: false,
				env: {},
				name: "copilot",
				parseStreamLine: () => [],
			};
		}) as unknown as typeof io.copilot;

		createAgent("copilot", "m", "max", MARKER);
		assert.equal(receivedEffort, "high");
	});

	describe("zcode effort against the levels the model declares", () => {
		const providerId = "71fe3b98-87e8-4798-ac98-8985c12de697";
		const sonnet = `${providerId}/claude/claude-sonnet-5-5`;
		const glm = `${providerId}/th/glm-5.3-flash`;

		/** Writes a personal provider config and points the preflight at it alone. */
		function withProviderConfig(run: () => void): void {
			const dir = join(tmpRoot, "agent-zcode-effort");
			mkdirSync(dir, { recursive: true });
			const personal = join(dir, "provider_config.json");
			const modelRule = (modelId: string, values: Array<string>) => ({
				config: { optionSpecs: { reasoningLevel: { values } } },
				modelId,
				providerId,
			});
			writeFileSync(
				personal,
				JSON.stringify({
					config: {
						// Installed configs declare per-model levels here, not under providerConfigRules.
						modelConfigRules: {
							providerModelRules: [
								modelRule("claude/claude-sonnet-5-5", ["xhigh", "max"]),
								modelRule("th/glm-5.3-flash", ["low", "high", "max"]),
							],
						},
						providerConfigRules: {
							providerRules: [
								{
									config: {
										personalModelIds: [
											"claude/claude-sonnet-5-5",
											"th/glm-5.3-flash",
										],
									},
									enabled: true,
									providerId,
								},
							],
						},
					},
				}),
				"utf-8",
			);

			withEnv(
				{
					ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: join(dir, "absent-builtin.json"),
					ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: personal,
				},
				run,
			);
		}

		const commandFor = (model: string, effort: string): string =>
			createAgent("zcode", model, effort, MARKER).buildPrintCommand({
				dangerouslySkipPermissions: false,
				prompt: "p",
			}).command;

		test("keeps xhigh for a model that registers xhigh and max", () => {
			withProviderConfig(() => {
				assert.match(commandFor(sonnet, "xhigh"), /--reasoning-effort\S*\s+\S*xhigh/);
			});
		});

		test("lowers xhigh to high for a model that registers low, high and max", () => {
			withProviderConfig(() => {
				const command = commandFor(glm, "xhigh");
				assert.match(command, /--reasoning-effort\S*\s+\S*high/);
				assert.doesNotMatch(command, /xhigh/);
			});
		});

		test("rejects an effort the model does not register before any run starts", () => {
			withProviderConfig(() => {
				assert.throws(() => commandFor(sonnet, "high"), /high.*not one of max, xhigh/);
			});
		});
	});
});

describe("prompt files", () => {
	test("all prompts reference the injected completion block and no completion signal", () => {
		const promptsDir = join(packageRoot, "prompts");
		const files = readdirSync(promptsDir).filter((file) => file.endsWith(".md"));
		assert.ok(files.length >= 6);
		for (const file of files) {
			const content = readFileSync(join(promptsDir, file), "utf-8");
			assert.match(content, /\{\{COMPLETION\}\}/, `${file} should reference COMPLETION`);
			assert.doesNotMatch(
				content,
				/\{\{MARKER_/u,
				`${file} should leave marker paths to the injected block`,
			);
			assert.doesNotMatch(
				content,
				/\{\{COMPLETION_SIGNAL\}\}/,
				`${file} should not reference COMPLETION_SIGNAL`,
			);
		}
	});
});
