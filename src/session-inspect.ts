/** Read-only, repository-scoped inspection of Sandcastle session evidence. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { loadSession, sessionsDir } from "./providers/session-store.js";
import { config, logsDir, stateRoot } from "./runtime.js";
import { readGroup } from "./execution/ledger.js";

/** Find recorded sessions and page their local log evidence without resuming the host session. */
export function inspectSession(reference: string, offset = 0, limit = 100): unknown {
	if (
		!reference ||
		!Number.isSafeInteger(offset) ||
		offset < 0 ||
		!Number.isSafeInteger(limit) ||
		limit < 1 ||
		limit > 200
	) {
		throw new Error(
			"session-inspect requires a reference, nonnegative --offset, and --limit between 1 and 200",
		);
	}
	const scopes = existsSync(sessionsDir())
		? readdirSync(sessionsDir())
				.filter((name) => name.endsWith(".json"))
				.map((name) => name.slice(0, -5))
		: [];
	const execution = resolve(stateRoot, config.dir, "execution");
	const groupScopes = new Set<string>();
	if (existsSync(execution)) {
		for (const file of readdirSync(execution)) {
			if (!file.endsWith(".json")) {
				continue;
			}
			const group = readGroup(file.slice(0, -5));
			if (group?.selection?.issues.includes(reference.replace(/^#/, ""))) {
				groupScopes.add(`${group.id}.session`);
			}
		}
	}
	const matches = scopes.flatMap((scope) => {
		const session = loadSession(scope);
		const aliases = [
			scope,
			scope.replace(/\.(design|implement|review|resolve|session|integration|pr)$/, ""),
		];
		return session &&
			(aliases.includes(reference.replace(/^#/, "")) ||
				groupScopes.has(scope) ||
				session.sessionId === reference)
			? [{ scope, ...session }]
			: [];
	});
	if (matches.length === 0) {
		throw new Error(`No recorded Sandcastle session for ${reference} in ${sessionsDir()}`);
	}
	const logs = existsSync(logsDir)
		? readdirSync(logsDir).filter((name) => name.endsWith(".log"))
		: [];
	const sources = new Set<string>();
	for (const match of matches) {
		const stem = match.scope.replace(
			/\.(design|implement|review|resolve|session|integration|pr)$/,
			"",
		);
		for (const name of logs) {
			if (
				[
					`${stem}.log`,
					`group-${stem}.log`,
					`integration-${stem}.log`,
					`issue-${stem}.log`,
				].includes(name)
			) {
				sources.add(resolve(logsDir, name));
			}
		}
	}
	return {
		reference,
		sessions: matches,
		coverage:
			"Local Sandcastle logs only; may be partial. This does not read or resume the host transcript.",
		logs: [...sources].map((path) => {
			const lines = readFileSync(path, "utf8").split(/\r?\n/);
			return {
				path,
				offset,
				totalLines: lines.length,
				nextOffset: offset + limit < lines.length ? offset + limit : null,
				lines: lines.slice(offset, offset + limit).map((line) => line.slice(0, 2000)),
			};
		}),
	};
}

/** Parse the standalone read-only command, deliberately separate from queue dispatch. */
export function runSessionInspect(args: Array<string>): void {
	const [reference, ...flags] = args;
	let offset = 0;
	let limit = 100;
	for (let index = 0; index < flags.length; index += 2) {
		const flag = flags[index];
		const value = Number(flags[index + 1]);
		if (flag === "--offset") {
			offset = value;
		} else if (flag === "--limit") {
			limit = value;
		} else {
			throw new Error(`Unknown session-inspect option: ${flag}`);
		}
	}
	console.log(JSON.stringify(inspectSession(reference ?? "", offset, limit), null, 2));
}
