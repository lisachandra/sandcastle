/* Exact worktree evidence for agent-approved retained changes. */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readlinkSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

import { resolveCommit } from "../git.js";
import { io } from "../runtime.js";

export const retainedChangesSchema = z.object({
	fingerprint: z.string().min(1),
	head: z.string().min(1),
	paths: z.array(z.object({ path: z.string().min(1), reason: z.string().min(1) })).min(1),
});
export type RetainedChanges = z.infer<typeof retainedChangesSchema>;
export interface WorktreeChanges {
	fingerprint: string;
	head: string;
	paths: Array<string>;
	status: string;
}

function rawGit(args: Array<string>, cwd: string): string {
	return io.execFileSync("git", args, { cwd, encoding: "utf8" }).toString();
}

/** Bind approval to HEAD, diffs, untracked contents, and nested submodule changes. */
export function worktreeChanges(cwd: string): WorktreeChanges | undefined {
	const status = rawGit(
		["status", "--porcelain", "-z", "--untracked-files=all", "--ignore-submodules=none"],
		cwd,
	);
	if (status === "") {
		return undefined;
	}
	const records = status.split("\0");
	const paths: Array<string> = [];
	for (let i = 0; i < records.length; i++) {
		const record = records[i]!;
		if (record === "") {
			continue;
		}
		paths.push(record.slice(3));
		if (record[0] === "R" || record[0] === "C" || record[1] === "R" || record[1] === "C") {
			i++;
		}
	}
	const head = resolveCommit("HEAD", cwd);
	const hash = createHash("sha256").update(head).update(status);
	hash.update(rawGit(["diff", "HEAD", "--binary", "--submodule=diff", "--no-ext-diff"], cwd));
	hash.update(rawGit(["diff", "--cached", "--binary", "--no-ext-diff"], cwd));
	for (const path of paths) {
		const absolute = resolve(cwd, path);
		if (!existsSync(absolute)) {
			continue;
		}
		const stat = lstatSync(absolute);
		if (stat.isSymbolicLink()) {
			hash.update(path).update(readlinkSync(absolute));
		} else if (stat.isFile()) {
			hash.update(path).update(readFileSync(absolute));
		} else if (stat.isDirectory() && existsSync(resolve(absolute, ".git"))) {
			hash.update(path).update(resolveCommit("HEAD", absolute));
			const nested = worktreeChanges(absolute);
			if (nested) {
				hash.update(nested.fingerprint);
			}
		}
	}
	return { fingerprint: hash.digest("hex"), head, paths: [...new Set(paths)].sort(), status };
}

/** A decision applies only to exactly the assessed tree and every remaining dirty path. */
export function retainedChangesMatch(
	changes: WorktreeChanges,
	approval: RetainedChanges | undefined,
): boolean {
	return (
		approval !== undefined &&
		approval.fingerprint === changes.fingerprint &&
		approval.head === changes.head &&
		approval.paths.length === changes.paths.length &&
		changes.paths.every((path) => approval.paths.some((entry) => entry.path === path))
	);
}
