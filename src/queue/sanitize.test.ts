import assert from "node:assert/strict";
import { describe, test } from "vitest";

import { registerTestHooks } from "../test-helpers.js";
import {
	buildQueueGraph,
	renderQueueAscii,
	renderQueueMarkdown,
	renderQueueMermaid,
} from "./graph.js";
import type { LiveIssue, LiveQueueState } from "./live.js";
import { emptyQueueManifest, type QueueManifest } from "./manifest.js";
import { computeQueueView, renderQueueText } from "./render.js";
import { stripControlCharacters } from "./sanitize.js";

registerTestHooks();

const hostile = "\u001b[31m\u009b\u007f\t\r";

function hasControlCharacter(text: string): boolean {
	return [...text].some((character) => {
		const code = character.codePointAt(0) ?? 0;
		return (code < 32 && code !== 10) || (code >= 127 && code <= 159);
	});
}

function issue(number: string, overrides: Partial<LiveIssue> = {}): LiveIssue {
	return {
		doubleState: false,
		found: true,
		number,
		openBlockers: [],
		ready: true,
		state: "OPEN",
		title: `Issue ${number}`,
		wayfinder: false,
		...overrides,
	};
}

function live(...entries: Array<LiveIssue>): LiveQueueState {
	const issues = new Map<string, LiveIssue>();
	for (const entry of entries) {
		issues.set(entry.number, entry);
	}

	return { issues, readyIssues: [], truncated: false };
}

function manifest(overrides: Partial<QueueManifest> = {}): QueueManifest {
	return {
		...emptyQueueManifest(),
		updatedAt: "2026-01-01T00:00:00.000Z",
		...overrides,
	};
}

function stringsIn(value: unknown): Array<string> {
	if (typeof value === "string") {
		return [value];
	}

	if (Array.isArray(value)) {
		return value.flatMap(stringsIn);
	}

	if (value !== null && typeof value === "object") {
		return Object.values(value).flatMap(stringsIn);
	}

	return [];
}

function assertNoControls(value: unknown, label: string): void {
	for (const text of stringsIn(value)) {
		assert.equal(
			hasControlCharacter(text),
			false,
			`${label} carried a control character in ${JSON.stringify(text)}`,
		);
	}
}

describe("queue display sanitization", () => {
	test("computeQueueView strips C0/C1 controls from issue titles, batch notes, roles, and rule reasons while preserving newlines", () => {
		const view = computeQueueView(
			manifest({
				sequences: [
					{
						after: `missing${hostile}work`,
						issues: ["1", "2"],
						name: "A",
						notes: `line one ${hostile}\nline two\u009b`,
						roles: { "1": `Role ${hostile}` },
						title: `Batch ${hostile}Title`,
					},
				],
				serialized: [
					{
						issues: ["1", "9"],
						name: `R${hostile}1`,
						reason: `Why ${hostile}Reason`,
					},
				],
			}),
			{
				...live(issue("1", { title: `Issue ${hostile}Title` })),
				readyIssues: [{ number: "3", title: `Unplaced ${hostile}Title` }],
			},
			{ gates: new Map([[`missing${hostile}work`, `Gate ${hostile}Reason`]]) },
		);

		const sequence = view.sequences[0];
		assert.ok(sequence !== undefined);
		assert.equal(sequence.issues[0]?.title, "Issue [31mTitle");
		assert.equal(sequence.title, "Batch [31mTitle");
		assert.equal(sequence.notes, "line one [31m\nline two");
		assert.equal(sequence.roles?.["1"], "Role [31m");
		assert.equal(sequence.after, "missing[31mwork");
		assert.deepEqual(sequence.reasons, ["Gate [31mReason", "#2 not found on GitHub"]);
		assert.deepEqual(view.rules, [
			{ issues: ["1", "9"], name: "R[31m1", reason: "Why [31mReason" },
		]);
		assert.equal(view.unplaced[0]?.title, "Unplaced [31mTitle");
		assert.ok(
			view.drift.some((line) => line.includes('waits on "missing[31mwork"')),
			"generated drift strings are stripped too",
		);
		assertNoControls(view, "queue view");
	});

	test("strips only actual controls and leaves printable caret-bracket text intact", () => {
		assert.equal(stripControlCharacters("literal ^[ and \u001b[31m"), "literal ^[ and [31m");
	});

	test("queue text, ASCII, and Markdown renderings carry no terminal control characters", () => {
		const view = computeQueueView(
			manifest({
				sequences: [
					{
						after: "gate-work",
						issues: ["1"],
						name: "A",
						notes: `Note ${hostile}line`,
						roles: { "1": `Role ${hostile}value` },
						title: `Batch ${hostile}title`,
					},
				],
				serialized: [
					{
						issues: ["1"],
						name: `R${hostile}1`,
						reason: `Reason ${hostile}brace`,
					},
				],
			}),
			live(issue("1", { title: `Issue ${hostile}title` })),
			{ gates: new Map([["gate-work", `Gate ${hostile}reason`]]) },
		);
		const graph = buildQueueGraph(view, {
			generatedAt: "2026-02-02T00:00:00.000Z",
			repository: { name: "rbxts", owner: "lisachandra" },
		});

		assert.equal(graph.nodes[0]?.issues[0]?.title, "Issue [31mtitle");
		assert.deepEqual(graph.nodes[0]?.notes, ["Note [31mline"]);
		assert.deepEqual(graph.nodes[0]?.reasons, ["Gate [31mreason"]);
		assert.equal(graph.nodes[0]?.roles?.["1"], "Role [31mvalue");
		assert.equal(graph.rules[0]?.reason, "Reason [31mbrace");
		assertNoControls(graph, "queue graph payload");

		assertNoControls(renderQueueText(view), "queue text");
		assertNoControls(renderQueueAscii(graph), "queue ASCII");
		assertNoControls(renderQueueMarkdown(graph, { issues: true }), "queue Markdown");
		assertNoControls(renderQueueMermaid(graph, { issues: true }), "queue Mermaid");
	});

	test("multi-line batch notes remain multi-line in queue text and ASCII output", () => {
		const view = computeQueueView(
			manifest({
				sequences: [
					{
						issues: ["1"],
						name: "A",
						notes: `line one ${hostile}\nline two\u009b`,
					},
				],
			}),
			live(issue("1")),
		);
		const graph = buildQueueGraph(view, {
			generatedAt: "2026-02-02T00:00:00.000Z",
			repository: { name: "rbxts", owner: "lisachandra" },
		});

		assert.deepEqual(graph.nodes[0]?.notes, ["line one [31m", "line two"]);
		const textLines = renderQueueText(view).split("\n");
		assert.ok(textLines.includes("         · line one [31m"), textLines.join("\n"));
		assert.ok(textLines.includes("         · line two"), textLines.join("\n"));

		const asciiLines = renderQueueAscii(graph).split("\n");
		assert.ok(asciiLines.includes("         · line one [31m"), asciiLines.join("\n"));
		assert.ok(asciiLines.includes("         · line two"), asciiLines.join("\n"));
	});
});
