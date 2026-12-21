/*
 * Writing the rendered `queue graph` Markdown page to a repository path.
 *
 * `--write` is for a committed repository doc, so the target is confined to `repoRoot` before any
 * directory is created or file is written. `assertWithin` is the package's lexical containment seam,
 * matching every other path builder.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve as pathResolve } from "node:path";

import { assertWithin } from "../containment.js";
import { repoRoot } from "../runtime.js";

/**
 * - Writes the Markdown graph page below `root`, creating parent directories as needed.
 * - @param path - Target path, absolute or relative to `root`.
 * - @param contents - Markdown page contents.
 * - @param root - Repository root the target must stay inside; defaults to `repoRoot`.
 * - @returns The absolute path written.
 * - @throws {Error} When the resolved target is outside `root`; checked before any filesystem write.
 */
export function writeGraphPage(path: string, contents: string, root = repoRoot): string {
	const target = pathResolve(root, path);
	assertWithin(root, target, "queue graph page");
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(target, contents, "utf-8");
	return target;
}
