import assert from "node:assert/strict";
import { describe, test } from "vitest";

import { createAgent } from "../agent.js";
import { io } from "../runtime.js";
import { registerTestHooks } from "../test-helpers.js";
import type { AgentBackend } from "../types.js";
import { upstreamBackends } from "./upstream.js";

registerTestHooks();

const MARKER = "C:/sandcastle/markers/1.design.completed";

function words(command: string): Array<string> {
	return command.split(" ").map((word) => word.replaceAll(/^'|'$/g, ""));
}

/** The argv the marker wrapper hands to `bash -c`, decoded the same way as `resume-flags.test.ts`. */
function wrapperArgv(command: string): Array<string> {
	const separator = "'--' ";
	const start = command.indexOf(separator);
	assert.notEqual(start, -1, `no '--' before the inner command in ${command}`);
	const quoted = command.slice(start + separator.length);
	assert.ok(
		quoted.startsWith("'") && quoted.endsWith("'"),
		`unquoted inner command in ${command}`,
	);
	const unescaped = quoted.slice(1, -1).replaceAll(String.raw`'\''`, "'");
	return words(unescaped);
}

function valueOf(argv: Array<string>, flag: string): string | undefined {
	const index = argv.indexOf(flag);
	return index === -1 ? undefined : argv[index + 1];
}

describe("upstream provider table", () => {
	test("the upstream table maps each backend's effort and unsupported-effort warning", () => {
		assert.deepEqual(upstreamBackends["claude-code"].resolveEffort("max"), { effort: "max" });
		assert.deepEqual(upstreamBackends["claude-code"].resolveEffort("low"), { effort: "low" });

		assert.deepEqual(upstreamBackends.codex.resolveEffort("max"), {
			effort: "xhigh",
			warning:
				'  ⚠ Effort "max" is not supported by codex; using "xhigh" (highest supported).',
		});
		assert.deepEqual(upstreamBackends.codex.resolveEffort("xhigh"), { effort: "xhigh" });

		assert.deepEqual(upstreamBackends.pi.resolveEffort("max"), {
			effort: "xhigh",
			warning: '  ⚠ Effort "max" is not supported by pi; using "xhigh" (highest supported).',
		});
		assert.deepEqual(upstreamBackends.pi.resolveEffort("high"), { effort: "high" });

		assert.deepEqual(upstreamBackends.copilot.resolveEffort("low"), { effort: "low" });
		assert.deepEqual(upstreamBackends.copilot.resolveEffort("medium"), { effort: "medium" });
		assert.deepEqual(upstreamBackends.copilot.resolveEffort("high"), { effort: "high" });
		assert.deepEqual(upstreamBackends.copilot.resolveEffort("xhigh"), {
			effort: "high",
			warning:
				'  ⚠ Effort "xhigh" is not supported by copilot; using "high" (highest supported).',
		});
		assert.deepEqual(upstreamBackends.copilot.resolveEffort("max"), {
			effort: "high",
			warning:
				'  ⚠ Effort "max" is not supported by copilot; using "high" (highest supported).',
		});

		assert.deepEqual(upstreamBackends.cursor.resolveEffort("max"), {
			warning: '  ⚠ Effort "max" is not supported by cursor; ignoring.',
		});
		assert.deepEqual(upstreamBackends.cursor.resolveEffort("low"), {
			warning: '  ⚠ Effort "low" is not supported by cursor; ignoring.',
		});
		assert.deepEqual(upstreamBackends.opencode.resolveEffort("max"), {
			warning: '  ⚠ Effort "max" is not supported by opencode; ignoring.',
		});
		assert.deepEqual(upstreamBackends.opencode.resolveEffort("low"), {
			warning: '  ⚠ Effort "low" is not supported by opencode; ignoring.',
		});
	});

	test("the upstream table builds each provider with the right effort option shape and leaves session capture at upstream's default", () => {
		const received: Array<{ backend: string; model: string; options: unknown }> = [];
		const recorder = (backend: string) => (model: string, options?: unknown) => {
			received.push({ backend, model, options });
			return {
				buildPrintCommand: () => ({ command: "stub", stdin: "p" }),
				captureSessions: false,
				env: {},
				name: `${backend}:stub`,
				parseStreamLine: () => [],
			};
		};

		io.claudeCode = recorder("claude-code") as unknown as typeof io.claudeCode;
		io.codex = recorder("codex") as unknown as typeof io.codex;
		io.copilot = recorder("copilot") as unknown as typeof io.copilot;
		io.cursor = recorder("cursor") as unknown as typeof io.cursor;
		io.opencode = recorder("opencode") as unknown as typeof io.opencode;
		io.pi = recorder("pi") as unknown as typeof io.pi;

		upstreamBackends["claude-code"].provider("claude-model", "max");
		upstreamBackends.codex.provider("codex-model", "xhigh");
		upstreamBackends.copilot.provider("copilot-model", "high");
		upstreamBackends.cursor.provider("cursor-model", "max");
		upstreamBackends.opencode.provider("opencode-model", "max");
		upstreamBackends.pi.provider("pi-model", "xhigh");

		assert.deepEqual(received, [
			{ backend: "claude-code", model: "claude-model", options: { effort: "max" } },
			{ backend: "codex", model: "codex-model", options: { effort: "xhigh" } },
			{ backend: "copilot", model: "copilot-model", options: { effort: "high" } },
			{ backend: "cursor", model: "cursor-model", options: {} },
			{ backend: "opencode", model: "opencode-model", options: {} },
			{ backend: "pi", model: "pi-model", options: { thinking: "xhigh" } },
		]);
	});

	test("createAgent composes each upstream backend's effort argv from the table", () => {
		const argvFor = (backend: AgentBackend, effort = "max"): Array<string> =>
			wrapperArgv(
				createAgent(backend, "m", effort, MARKER).buildPrintCommand({
					dangerouslySkipPermissions: false,
					prompt: "p",
				}).command,
			);

		const warnings: Array<string> = [];
		const originalWarn = console.warn;
		console.warn = (...args: Array<unknown>) => {
			warnings.push(args.map(String).join(" "));
		};

		try {
			assert.equal(valueOf(argvFor("claude-code"), "--effort"), "max");
			assert.equal(valueOf(argvFor("codex"), "-c"), 'model_reasoning_effort="xhigh"');
			assert.equal(valueOf(argvFor("pi"), "--thinking"), "xhigh");
			assert.equal(valueOf(argvFor("copilot"), "--effort"), "high");

			for (const backend of ["cursor", "opencode"] as const) {
				const argv = argvFor(backend);
				assert.equal(argv.includes("--effort"), false, backend);
				assert.equal(argv.includes("--variant"), false, backend);
			}
		} finally {
			console.warn = originalWarn;
		}

		assert.ok(
			warnings.includes('  ⚠ Effort "max" is not supported by cursor; ignoring.'),
			JSON.stringify(warnings),
		);
		assert.ok(
			warnings.includes('  ⚠ Effort "max" is not supported by opencode; ignoring.'),
			JSON.stringify(warnings),
		);
	});
});
