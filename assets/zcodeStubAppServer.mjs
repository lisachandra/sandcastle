/*
 * Stub zcode app-server for wrapper tests.
 *
 * Speaks the subset of the ZCode Protocol the sandcastle wrapper uses: the
 * runtime-preferences and subagents/readRuntimeConfig client-bound requests
 * (issued up front when STUB_RUNTIME_PREFS_FILE is set, capturing the
 * wrapper's answers), session/create, session/resume, session/subscribe,
 * session/send, session/close, session/event streaming, and the selection
 * mutators session/setModel and session/setThoughtLevel.
 * Mirrors the shape of paseo's zcode-provider stub.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createInterface } from "node:readline";

let nextId = 0;
const write = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
const reply = (id, result) => write({ id, result });
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function emit(type, payload, sessionId) {
	return write({
		method: "session/event",
		params: { type, payload, seq: 0, sessionId, turnId: "turn-1" },
	});
}

const seen = [];
const mode = process.env.STUB_MODE ?? "yolo";
const failTurn = process.env.STUB_FAIL_TURN === "1";
const requestPermission = process.env.STUB_REQUEST_PERMISSION === "1";
/*
 * Runtime-header probe: ask the wrapper for the model credential the way the
 * real app-server does before a model attempt, and persist its answer where a
 * test can inspect it.
 */
const requestRuntimeHeaders = process.env.STUB_REQUEST_RUNTIME_HEADERS === "1";
const runtimeHeadersFile = process.env.STUB_RUNTIME_HEADERS_FILE;
const runtimeHeadersProvider =
	process.env.STUB_RUNTIME_HEADERS_PROVIDER ?? "account:zai-start-plan";
const runtimeHeadersMode = process.env.STUB_RUNTIME_HEADERS_MODE ?? "start-plan";
const runtimeHeadersType = process.env.STUB_RUNTIME_HEADERS_TYPE ?? "zhipu-account";
const runtimeHeadersAccountType = process.env.STUB_RUNTIME_HEADERS_ACCOUNT_TYPE ?? "zai";
const reasoningOnly = process.env.STUB_REASONING_ONLY === "1";
const reasoningIntervalMs = Number.parseInt(process.env.STUB_REASONING_INTERVAL_MS ?? "250", 10);
const reasoningDurationMs = Number.parseInt(process.env.STUB_REASONING_DURATION_MS ?? "8000", 10);
/*
 * Completion-marker probe: optionally write the runner's marker file before a
 * turn completes, so a test can prove the wrapper stops rather than sending a
 * continuation. Empty means "leave the marker missing", which is the behavior
 * the continuation path exists for.
 */
const markerFile = process.env.STUB_MARKER_FILE ?? "";
const markerContent = process.env.STUB_MARKER_CONTENT ?? "";

/** Write the configured marker, if any, as the turn is about to complete. */
function writeMarkerIfConfigured() {
	if (markerFile === "") {
		return;
	}

	mkdirSync(dirname(markerFile), { recursive: true });
	writeFileSync(markerFile, markerContent, "utf-8");
}
/*
 * The persisted session a resume lands on: its own model and thought level,
 * distinct from anything the wrapper was started with. A resume restores
 * this selection and ignores the request's `thoughtLevel`, which is the
 * app-server behavior the wrapper compensates for with setModel /
 * setThoughtLevel.
 */
const resumedModel = {
	modelId: process.env.STUB_RESUME_MODEL_ID ?? "resumed-model",
	providerId: process.env.STUB_RESUME_PROVIDER_ID ?? "stub",
};
const resumedThoughtLevel = process.env.STUB_RESUME_THOUGHT_LEVEL ?? "low";
/* Live selection: start as the persisted one, mutate via setModel/setThoughtLevel. */
let currentModel = resumedModel;
let currentThoughtLevel = resumedThoughtLevel;

/** The `session` half of a snapshot: model is the bare providerId/modelId. */
function snapshotSession(sessionId, workspace) {
	return {
		mode,
		model: { modelId: currentModel.modelId, providerId: currentModel.providerId },
		sessionId,
		status: "idle",
		title: "",
		workspace: workspace ?? { workspaceKey: "", workspacePath: "" },
	};
}

/*
 * The `settings` half: `model.current` carries the reasoning level the
 * wrapper's resume fix-up compares against, `thoughtLevel.current` the
 * session's live effort. Both mirror `rDt` in the real app-server.
 * STUB_THOUGHT_LEVELS narrows the advertised levels (empty = a model with no
 * reasoning support), so tests can exercise the unsupported-effort path.
 */
const advertisedLevels =
	process.env.STUB_THOUGHT_LEVELS === undefined
		? ["low", "high", "max"]
		: process.env.STUB_THOUGHT_LEVELS.split(",").filter((value) => value !== "");

function snapshotSettings() {
	return {
		mode: { current: mode },
		model: { current: currentModel, lastUsed: currentModel },
		thoughtLevel: {
			available: advertisedLevels.map((value) => ({ label: value, value })),
			current: currentThoughtLevel,
			enabled: true,
		},
	};
}

/*
 * Client-bound requests issued at startup to capture the wrapper's answers:
 * the runtime preferences it would deliver to a real app-server, and the
 * subagent definitions the session's agent runtime requests when
 * subagentRuntimeConfigEnabled is set. Responses land (keyed by method) in
 * STUB_RUNTIME_PREFS_FILE.
 */
const runtimePrefsFile = process.env.STUB_RUNTIME_PREFS_FILE;
const capturedResponses = {};
const issuedRequests = new Map(); // id → method of a client-bound request we sent
if (runtimePrefsFile !== undefined && runtimePrefsFile !== "") {
	for (const method of ["session/requestRuntimePreferences", "subagents/readRuntimeConfig"]) {
		const requestId = ++nextId;
		issuedRequests.set(requestId, method);
		write({ id: requestId, method });
	}
}

// Snapshot the spawn env early: tests assert on the wrapper's env injection.
if (process.env.STUB_ENV_FILE !== undefined && process.env.STUB_ENV_FILE !== "") {
	writeFileSync(
		process.env.STUB_ENV_FILE,
		JSON.stringify({
			builtin: process.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE ?? null,
			personal: process.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE ?? null,
			retryMaxRetries: process.env.ZCODE_MODEL_RETRY_MAX_RETRIES ?? null,
		}),
	);
}

const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
	const trimmed = line.trim();
	if (trimmed === "") {
		return;
	}

	let frame;
	try {
		frame = JSON.parse(trimmed);
	} catch {
		return;
	}

	if (frame.method === undefined) {
		// Response to one of our client-bound requests.
		const issuedMethod = issuedRequests.get(frame.id);
		if (issuedMethod === "interaction/requestProviderRuntimeHeaders") {
			issuedRequests.delete(frame.id);
			if (runtimeHeadersFile !== undefined && runtimeHeadersFile !== "") {
				writeFileSync(
					runtimeHeadersFile,
					JSON.stringify(frame.result ?? { error: frame.error }),
				);
			}

			return;
		}

		if (issuedMethod !== undefined) {
			issuedRequests.delete(frame.id);
			if (runtimePrefsFile !== undefined) {
				capturedResponses[issuedMethod] = frame.result ?? { error: frame.error };
				writeFileSync(runtimePrefsFile, JSON.stringify(capturedResponses));
			}
		}
		return;
	}

	recordFrame(frame);
	const { id, method, params } = frame;

	if (method === "session/create") {
		if (params?.model !== undefined) {
			currentModel = params.model;
		}

		if (typeof params?.thoughtLevel === "string" && params.thoughtLevel !== "") {
			currentThoughtLevel = params.thoughtLevel;
		}

		reply(id, {
			session: snapshotSession("stub-session-1", params?.workspace),
			settings: snapshotSettings(),
		});
		return;
	}

	if (method === "session/resume") {
		/*
		 * The real app-server's resume schema rejects a root `model` key with
		 * "Invalid params — (root): Unrecognized key: model" (unlike create,
		 * which accepts it). Mirror that so wrapper tests catch regressions to
		 * forwarding the model on resume.
		 */
		if (params?.model !== undefined) {
			write({
				id,
				error: {
					code: -32602,
					data: { message: 'Unrecognized key: "model"', name: "ZodError" },
					message: 'Invalid params — (root): Unrecognized key: "model"',
				},
			});
			return;
		}

		/*
		 * A resume restores the persisted selection and ignores the request's
		 * `thoughtLevel` — the wrapper must fix both up explicitly.
		 */
		reply(id, {
			session: snapshotSession(
				params?.sessionId ?? "stub-session-resumed",
				params?.workspace,
			),
			settings: snapshotSettings(),
		});
		return;
	}

	if (method === "session/setModel") {
		const requested = params?.model;
		if (requested?.providerId === undefined || requested?.modelId === undefined) {
			write({
				id,
				error: {
					code: -32602,
					message: "Invalid params — model.providerId and model.modelId are required",
				},
			});
			return;
		}

		currentModel = requested;
		if (typeof requested.options?.reasoningLevel === "string") {
			currentThoughtLevel = requested.options.reasoningLevel;
		}

		reply(id, { previousModel: null, thoughtLevel: currentThoughtLevel });
		return;
	}

	if (method === "session/setThoughtLevel") {
		if (typeof params?.thoughtLevel !== "string" || params.thoughtLevel === "") {
			write({
				id,
				error: { code: -32602, message: "Invalid params — thoughtLevel is required" },
			});
			return;
		}

		currentThoughtLevel = params.thoughtLevel;
		reply(id, { previousThoughtLevel: null, thoughtLevel: currentThoughtLevel });
		return;
	}

	if (method === "session/subscribe") {
		reply(id, { events: [], eventSeq: 0, sessionId: params?.sessionId });
		return;
	}

	if (method === "session/send") {
		reply(id, {});
		const sessionId = params?.sessionId;

		if (requestRuntimeHeaders) {
			const requestId = ++nextId;
			issuedRequests.set(requestId, "interaction/requestProviderRuntimeHeaders");
			write({
				id: requestId,
				method: "interaction/requestProviderRuntimeHeaders",
				params: {
					accountAccess: {
						mode: runtimeHeadersMode,
						type: runtimeHeadersType,
						accountType: runtimeHeadersAccountType,
					},
					modelSelection: { modelId: "stub-model", providerId: runtimeHeadersProvider },
					providerId: runtimeHeadersProvider,
					reason: "model-request",
					requestId: "00000000-0000-4000-8000-000000000001",
					sessionId,
				},
			});
		}

		if (reasoningOnly) {
			/*
			 * Simulates a long pure-thinking turn: a continuous reasoning_delta
			 * stream with no text/tool output at all. This is the production
			 * signature of the idle-timeout failures (e.g. issue #174 design
			 * attempt 1) — the model is alive and streaming, but nothing reaches
			 * the runner's stdout.
			 */
			const deadline = Date.now() + reasoningDurationMs;
			while (Date.now() < deadline) {
				emit(
					"model.streaming",
					{
						assistantMessageId: "msg-1",
						delta: "thinking",
						kind: "reasoning_delta",
					},
					sessionId,
				);
				await delay(reasoningIntervalMs);
			}

			writeMarkerIfConfigured();
			emit(
				"turn.completed",
				{
					response: "thinking-done",
					tokenCount: 10,
					toolCallCount: 0,
					usage: {
						cacheReadTokens: 5,
						cacheWriteTokens: 2,
						inputTokens: 10,
						outputTokens: 4,
					},
				},
				sessionId,
			);
			return;
		}

		if (requestPermission) {
			// Client-bound permission request answered by the wrapper.
			nextId += 1;
			write({
				id: nextId,
				method: "interaction/requestPermission",
				params: {
					input: { command: "ls" },
					options: [
						{
							kind: "allow",
							name: "Allow",
							optionId: "allow-once",
							response: { decision: "allow" },
						},
					],
					riskLevel: "medium",
					toolCallId: "tc-1",
					toolName: "bash",
				},
			});
		}

		emit("message.upserted", { content: "working", messageId: "msg-1" }, sessionId);

		/*
		 * Desktop-continuous delivery: the shapes a real app-server streams
		 * (model.streaming deltas + tool.updated lifecycle). The part.* shapes
		 * below cover the legacy contract.
		 */
		emit(
			"model.streaming",
			{ kind: "text_delta", delta: "working ", assistantMessageId: "msg-1" },
			sessionId,
		);
		emit(
			"model.streaming",
			{ kind: "tool_input_start", toolCallId: "tc-1", delta: "echo stub-run" },
			sessionId,
		);
		emit(
			"model.streaming",
			{ kind: "tool_call", toolCallId: "tc-1", toolName: "Bash" },
			sessionId,
		);
		emit(
			"tool.updated",
			{
				toolCallId: "tc-1",
				toolName: "Bash",
				kind: "progress",
				outputPreview: { text: "" },
			},
			sessionId,
		);
		emit(
			"tool.updated",
			{
				toolCallId: "tc-1",
				toolName: "Bash",
				kind: "result",
				success: true,
				result: {
					success: true,
					content: "stub-run",
					perf: { detail: { kind: "command", command: { exitCode: 0 } } },
				},
			},
			sessionId,
		);
		emit(
			"model.streaming",
			{ kind: "text_delta", delta: "hard", assistantMessageId: "msg-1" },
			sessionId,
		);
		emit(
			"session.titleUpdated",
			{ previousTitle: "", source: "first_input", title: "stub title" },
			sessionId,
		);

		if (process.env.STUB_LEGACY_TOOL_PART === "1") {
			emit(
				"part.upserted",
				{
					part: {
						partId: "part-1",
						state: { output: "legacy-out", status: "completed" },
						tool: "Grep",
						type: "tool",
					},
				},
				sessionId,
			);
		}

		if (failTurn) {
			emit("turn.failed", { error: { type: "stub", message: "stub explosion" } }, sessionId);
			return;
		}

		writeMarkerIfConfigured();
		emit(
			"turn.completed",
			{
				response: "stub-pong",
				tokenCount: 10,
				toolCallCount: 1,
				usage: {
					cacheReadTokens: 5,
					cacheWriteTokens: 2,
					inputTokens: 10,
					outputTokens: 4,
				},
			},
			sessionId,
		);
		return;
	}

	// session/close and anything else
	reply(id, {});
});

/*
 * Record frames as they arrive: the wrapper terminates the stub abruptly on
 * shutdown, so a process-"exit" write would never run.
 */
function recordFrame(frame) {
	seen.push(frame);
	if (process.env.STUB_SEEN_FILE !== undefined) {
		writeFileSync(process.env.STUB_SEEN_FILE, JSON.stringify(seen));
	}
}
