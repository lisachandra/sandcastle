/*
 * The completion contract every marker-backed phase ends on.
 *
 * The block used to be copied into all six prompt files, which made the runner's only completion
 * signal a six-way maintenance hazard: a phase whose copy drifted, or whose copy an edit dropped,
 * runs to the end of its work and then fails on a missing marker. One renderer now owns the
 * wording, and `agent.test.ts` fails any prompt file that stops referencing `{{COMPLETION}}`.
 */

import { dirname } from "node:path";

/** POSIX-style paths for prompt substitution; agents run under bash. */
function posix(value: string): string {
	return value.replaceAll("\\", "/");
}

/** What a phase must have finished before its marker may appear. */
export interface CompletionContext {
	/** Phrase completing "once …", e.g. "the `<plan>` block is printed". */
	before?: string;
	/** Focused follow-up after a clean agent exit omitted the marker. */
	reminder?: boolean;
	/** A review phase: the marker must hold exactly `APPROVED` or `BLOCKED`. */
	verdict?: boolean;
}

/** The reminder preamble, present only on the same-session follow-up after a missing marker. */
function reminderLines(context: CompletionContext): Array<string> {
	if (context.reminder !== true) {
		return [];
	}

	return [
		context.verdict === true
			? "COMPLETION REMINDER: Your previous turn ended without a valid verdict marker (exactly APPROVED or BLOCKED)."
			: "COMPLETION REMINDER: Your previous turn ended without the required completion marker.",
		"Check whether every requirement of this phase is finished. If so, create the marker now.",
		"Otherwise finish only the remaining work first. Do not repeat completed work, post duplicate",
		"reports, or claim unfinished checks passed. Required structured output and review evidence",
		"must still be supplied; the marker does not replace them.",
		"",
		"Ending a turn is not a pause: this run sends no background notification, so nothing wakes",
		"you when a command finishes. If anything is still running, poll it with further tool calls",
		"in this turn until it exits. Do not end the turn with work still pending.",
		"",
	];
}

/**
 * The one-turn contract shared by every marker-backed phase.
 *
 * A phase is one session driven by one prompt, and ending the turn has no notification to resume
 * it. Models routinely start long verification detached and then end the turn waiting for a
 * notification a headless run never delivers — the failure that turned a twenty-minute test battery
 * into an hour of missing-marker retries. The completion block is rendered into every phase prompt,
 * so the warning belongs here rather than copied into each prompt file.
 */
function singleTurnLines(): Array<string> {
	return [
		"This phase is one continuous turn: no notification arrives when a background command",
		"finishes, and ending your turn is not a pause — it ends the attempt. If a command runs",
		"longer than one call allows, start it detached and keep polling it with further calls in",
		"this same turn until it exits. Never end the turn with work still pending.",
	];
}

/**
 * - Renders the completion block a marker-backed phase ends on.
 * - @param path - Host path of the marker file the phase must create last.
 * - @param context - The step the marker must follow, when it is not the whole phase.
 * - @returns The block's text, with the marker command ready to paste into a shell.
 * - @remarks The marker file is the runner's only completion signal, so the block states the work
 *   that must already be done, the command that creates it, and the state the phase leaves behind.
 */
export function completionRules(path: string, context: CompletionContext = {}): string {
	const before = context.before ?? "every required step above is finished";
	const directory = posix(dirname(path));
	const file = posix(path);

	if (context.verdict === true) {
		return [
			...reminderLines(context),
			`Write your verdict to the completion marker as your final action, once ${before}:`,
			"",
			"```",
			`mkdir -p "${directory}" && printf 'APPROVED\\n' > "${file}.tmp" && mv "${file}.tmp" "${file}"`,
			"```",
			"",
			"Replace `APPROVED` with `BLOCKED` when the branch must not advance. The file holds exactly",
			"one of those two words and nothing else: it is the runner's only verdict, and anything",
			"else counts as no marker at all. Issue comments are reports for humans; the runner never",
			"reads a verdict from them, and a comment that fails to post does not change this one.",
			"",
			"That file comes last: any process you spawned has already exited, nothing is still",
			"running behind it, and your final response carries the summary — no completion token,",
			"no marker path.",
			"",
			...singleTurnLines(),
		].join("\n");
	}

	return [
		...reminderLines(context),
		`Create the completion marker as your final action, once ${before}:`,
		"",
		"```",
		`mkdir -p "${directory}" && touch "${file}"`,
		"```",
		"",
		"That file is how the runner knows the phase is done, so it comes last: any process you",
		"spawned has already exited, nothing is still running behind it, and your final response",
		"carries the summary — no completion token, no marker path.",
		"",
		...singleTurnLines(),
	].join("\n");
}

/**
 * - Builds the prompt arguments a marker-backed phase needs.
 * - @param path - Host path of the marker file the phase must create last.
 * - @param context - The step the marker must follow, when it is not the whole phase.
 * - @returns `{{COMPLETION}}`'s value.
 * - @remarks The path is interpolated here rather than left as a placeholder, so a nested
 *   substitution is never what the agent ends up reading.
 */
export function completionPromptArgs(
	path: string,
	context: CompletionContext = {},
): { COMPLETION: string } {
	return { COMPLETION: completionRules(path, context) };
}
