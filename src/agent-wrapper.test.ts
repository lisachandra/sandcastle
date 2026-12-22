import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "vitest";

import { packageRoot } from "./runtime.js";
import { registerTestHooks } from "./test-helpers.js";

registerTestHooks();

const wrapperPath = join(packageRoot, "assets", "agent-wrapper.sh").replaceAll("\\", "/");

function runWrapper(marker: string | undefined, input = "prompt"): string {
	const env = {
		...process.env,
		...(marker !== undefined
			? { SANDCASTLE_MARKER_COMPLETED: marker.replaceAll("\\", "/") }
			: {}),
	};
	return execFileSync("bash", [wrapperPath, "--stdin", "--", "printf hello"], {
		encoding: "utf-8",
		env,
		input,
	});
}

describe("agent-wrapper.sh", () => {
	test("prints the marker protocol line when the marker exists", () => {
		const dir = mkdtempSync(join(tmpdir(), "sandcastle-wrapper-present-"));
		const marker = join(dir, "completed");
		writeFileSync(marker, "", "utf-8");

		try {
			const stdout = runWrapper(marker);
			assert.match(stdout, /hello/);
			assert.match(stdout, /\{"sandcastleMarker":"completed"\}/);
		} finally {
			rmSync(dir, { force: true, recursive: true });
		}
	});

	test("exits 1 with a clear error when the marker is missing", () => {
		assert.throws(
			() => runWrapper(undefined),
			(err: unknown) => {
				const error = err as {
					status?: number;
					stderr?: Buffer | string;
					stdout?: Buffer | string;
				};
				const stderr = error.stderr?.toString() ?? "";
				return (
					error.status === 1 &&
					/completion marker not found/.test(stderr) &&
					(error.stdout?.toString() ?? "").includes('{"sandcastleMarker":"missing"}')
				);
			},
		);
	});

	test("a nonzero provider exit does not emit a missing-marker signal", () => {
		assert.throws(
			() =>
				execFileSync("bash", [wrapperPath, "--", "exit 7"], {
					encoding: "utf8",
					input: "prompt",
				}),
			(err: unknown) => {
				const error = err as { status?: number; stdout?: string | Buffer };
				return (
					error.status === 7 &&
					!(error.stdout?.toString() ?? "").includes('"sandcastleMarker":"missing"')
				);
			},
		);
	});
});
