/*
 * Control-character stripping for queue display payloads.
 *
 * Issue titles and batch prose originate in GitHub or the manifest and can carry terminal escape
 * sequences (C0/C1 controls, DEL) into every renderer. Sanitizing at the `QueueView` and
 * `LandTarget` boundaries keeps terminals, Markdown pages, Mermaid diagrams, and PR bodies safe
 * without duplicating a replace call in each renderer.
 */

import type { QueueSequenceView, QueueView } from "./render.js";

/** C0 except LF (newlines stay structural), plus DEL and C1 8-bit controls. */
function isControlCharacter(code: number): boolean {
	return (code < 32 && code !== 10) || (code >= 127 && code <= 159);
}

/**
 * - Removes terminal control characters from display text while preserving newlines.
 * - @param text - Text destined for a terminal, diagram, or published document.
 * - @returns `text` without C0 controls (except LF), DEL, or C1 controls.
 */
export function stripControlCharacters(text: string): string {
	let cleaned = "";
	for (const character of text) {
		const code = character.codePointAt(0) ?? 0;
		if (!isControlCharacter(code)) {
			cleaned += character;
		}
	}

	return cleaned;
}

/**
 * - Sanitizes role phrases while keeping issue-number keys intact.
 * - @param roles - Per-issue role map, or `undefined`.
 * - @returns A copied map with stripped values.
 */
export function sanitizeRoleValues(
	roles: undefined | Record<string, string>,
): undefined | Record<string, string> {
	if (roles === undefined) {
		return undefined;
	}

	return Object.fromEntries(
		Object.entries(roles).map(([issue, role]) => [issue, stripControlCharacters(role)]),
	);
}

function sanitizeSequence(sequence: QueueSequenceView): QueueSequenceView {
	return {
		after: sequence.after === undefined ? undefined : stripControlCharacters(sequence.after),
		issues: sequence.issues.map((issue) => ({
			...issue,
			openBlockers: [...issue.openBlockers],
			title: stripControlCharacters(issue.title),
		})),
		name: stripControlCharacters(sequence.name),
		notes: sequence.notes === undefined ? undefined : stripControlCharacters(sequence.notes),
		reasons: sequence.reasons.map((reason) => stripControlCharacters(reason)),
		roles: sanitizeRoleValues(sequence.roles),
		status: sequence.status,
		title: sequence.title === undefined ? undefined : stripControlCharacters(sequence.title),
	};
}

/**
 * - Copies a queue view with every display string stripped of control characters.
 * - @param view - The live queue view about to be rendered or serialized.
 * - @returns Sanitized view; issue numbers, statuses, and note newlines stay intact.
 */
export function sanitizeQueueView(view: QueueView): QueueView {
	return {
		closed: view.closed.map((entry) => ({
			issue: entry.issue,
			where: stripControlCharacters(entry.where),
		})),
		drift: view.drift.map((line) => stripControlCharacters(line)),
		missing: view.missing.map((entry) => ({
			issue: entry.issue,
			where: stripControlCharacters(entry.where),
		})),
		rules: view.rules.map((rule) => ({
			issues: [...rule.issues],
			...(rule.name === undefined ? {} : { name: stripControlCharacters(rule.name) }),
			reason: stripControlCharacters(rule.reason),
		})),
		sequences: view.sequences.map(sanitizeSequence),
		unplaced: view.unplaced.map((entry) => ({
			number: entry.number,
			title: stripControlCharacters(entry.title),
		})),
		unscanned: view.unscanned.map((entry) => ({
			issue: entry.issue,
			where: stripControlCharacters(entry.where),
		})),
		updated: stripControlCharacters(view.updated),
	};
}
