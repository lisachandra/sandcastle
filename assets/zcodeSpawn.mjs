/*
 * Pure spawn specification for the zcode wrapper's app-server child.
 *
 * Kept in a standalone module beside the wrapper so the command/argument construction can be
 * asserted on any host without spawning a real binary.
 */

import { cmdQuote } from "./cmdQuote.mjs";

/**
 * - Builds the command and arguments the wrapper hands to `spawn`.
 * - @param binary - Resolved zcode binary, script, or Windows `.cmd` shim.
 * - @param platform - Host platform; defaults to `process.platform`.
 * - @returns The command and argument list for the app-server child.
 */
export function spawnServerSpec(binary, platform = process.platform) {
	if (/\.(cjs|mjs|js)$/iu.test(binary)) {
		return { args: [binary, "app-server"], command: process.execPath };
	}

	if (platform === "win32" && /\.cmd$/iu.test(binary)) {
		// cmd.exe re-parses /c; the quotes defuse & | > < and ^^ keeps ^ from escaping the close.
		return { args: ["/c", cmdQuote(binary), "app-server"], command: "cmd.exe" };
	}

	return { args: ["app-server"], command: binary };
}
