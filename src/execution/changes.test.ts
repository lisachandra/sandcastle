import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "vitest";

import { retainedChangesMatch, worktreeChanges } from "./changes.js";

test("real Git evidence detects source, untracked, and nested submodule changes", () => {
	const root = resolve(".tmp/reconciliation-fixtures");
	mkdirSync(root, { recursive: true });
	const directory = mkdtempSync(resolve(root, "case-"));
	const git = (cwd: string, ...args: Array<string>) =>
		execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });
	const init = (cwd: string) => {
		mkdirSync(cwd, { recursive: true });
		git(cwd, "init");
		git(cwd, "config", "user.name", "Test");
		git(cwd, "config", "user.email", "test@example.invalid");
		git(cwd, "config", "commit.gpgsign", "false");
		writeFileSync(resolve(cwd, "source.txt"), "base");
		git(cwd, "add", ".");
		git(cwd, "commit", "-m", "fixture");
	};
	try {
		const repo = resolve(directory, "repo");
		const upstream = resolve(directory, "upstream");
		init(repo);
		init(upstream);
		git(repo, "-c", "protocol.file.allow=always", "submodule", "add", upstream, "nested");
		git(repo, "commit", "-am", "submodule fixture");
		assert.equal(worktreeChanges(repo), undefined);
		writeFileSync(resolve(repo, "source.txt"), "change");
		const source = worktreeChanges(repo)!;
		const approval = {
			...source,
			paths: source.paths.map((path) => ({ path, reason: "Operator work" })),
		};
		assert.equal(retainedChangesMatch(source, approval), true);
		writeFileSync(resolve(repo, "source.txt"), "different contents");
		assert.equal(retainedChangesMatch(worktreeChanges(repo)!, approval), false);
		writeFileSync(resolve(repo, "untracked.txt"), "first");
		const untracked = worktreeChanges(repo)!;
		writeFileSync(resolve(repo, "untracked.txt"), "second");
		assert.notEqual(worktreeChanges(repo)!.fingerprint, untracked.fingerprint);
		writeFileSync(resolve(repo, "nested", "scratch.txt"), "one");
		const nested = worktreeChanges(repo)!;
		assert.equal(nested.paths.includes("nested"), true);
		writeFileSync(resolve(repo, "nested", "scratch.txt"), "two");
		assert.notEqual(worktreeChanges(repo)!.fingerprint, nested.fingerprint);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});
