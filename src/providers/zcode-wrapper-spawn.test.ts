import assert from "node:assert/strict";
import { describe, test } from "vitest";

import { cmdQuote } from "../../assets/cmdQuote.mjs";
import { spawnServerSpec } from "../../assets/zcodeSpawn.mjs";
import { registerTestHooks } from "../test-helpers.js";

registerTestHooks();

describe("zcode wrapper spawn spec", () => {
	test("should quote a .cmd shim path handed to cmd.exe so & cannot split the command", () => {
		const binary = "C:\\Tools\\a & b ^ c\\zcode.cmd";
		const spec = spawnServerSpec(binary, "win32");

		assert.equal(spec.command, "cmd.exe");
		assert.deepEqual(spec.args, ["/c", cmdQuote(binary), "app-server"]);
		assert.equal(
			spec.args.some((argument) => argument === binary),
			false,
			"the bare path appears nowhere in the argv",
		);
		assert.equal(spec.args[1], '"C:\\Tools\\a & b ^^ c\\zcode.cmd"');
	});

	test("keeps the script and native-binary spawn shapes unchanged", () => {
		const script = "C:\\Tools\\a & b\\zcode.cjs";
		assert.deepEqual(spawnServerSpec(script, "win32"), {
			args: [script, "app-server"],
			command: process.execPath,
		});

		const native = "C:\\Program Files\\zcode.exe";
		assert.deepEqual(spawnServerSpec(native, "win32"), {
			args: ["app-server"],
			command: native,
		});

		const cmdOutsideWindows = "C:\\Tools\\zcode.cmd";
		assert.deepEqual(spawnServerSpec(cmdOutsideWindows, "linux"), {
			args: ["app-server"],
			command: cmdOutsideWindows,
		});
	});
});
