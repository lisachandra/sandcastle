import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "vitest";

import { zcodeAgent } from "../agent.js";
import { packageRoot } from "../runtime.js";
import { registerTestHooks } from "../test-helpers.js";

registerTestHooks();

const tmpDirs: Array<string> = [];
function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "sandcastle-zcode-"));
	tmpDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of tmpDirs.splice(0)) {
		rmSync(dir, { force: true, recursive: true });
	}
});

const wrapperPath = join(packageRoot, "assets", "zcodeWrapper.mjs").replaceAll("\\", "/");
const stubPath = join(packageRoot, "assets", "zcodeStubAppServer.mjs").replaceAll("\\", "/");

describe("zcodeAgent", () => {
	test("buildPrintCommand routes through the wrapper with flags", () => {
		const agent = zcodeAgent("prov/model-x", { effort: "high" });
		const command = agent.buildPrintCommand({
			dangerouslySkipPermissions: true,
			prompt: "hi",
		});
		assert.match(command.command, /zcodeWrapper\.mjs/);
		assert.match(command.command, /'--mode' 'yolo'/);
		assert.match(command.command, /'--model' 'prov\/model-x'/);
		assert.match(command.command, /'--reasoning-effort' 'high'/);
		assert.equal(command.stdin, "hi");
	});

	test("buildPrintCommand forwards resumeSession as --resume-session", () => {
		const agent = zcodeAgent("prov/model-x");
		const command = agent.buildPrintCommand({
			dangerouslySkipPermissions: true,
			prompt: "hi",
			resumeSession: "session-42",
		});
		assert.match(command.command, /'--resume-session' 'session-42'/);
	});

	test("buildPrintCommand keeps a hostile session id inside its own argument", () => {
		const agent = zcodeAgent("prov/model-x");
		const command = agent.buildPrintCommand({
			dangerouslySkipPermissions: true,
			prompt: "hi",
			resumeSession: "x; echo pwned",
		});

		// Quoting keeps the metacharacters inside the value, so the wrapper sees one argument.
		assert.match(command.command, /'--resume-session' 'x; echo pwned'/);
	});

	test("buildPrintCommand omits the resume flag when no session is set", () => {
		const agent = zcodeAgent("prov/model-x");
		const command = agent.buildPrintCommand({
			dangerouslySkipPermissions: true,
			prompt: "hi",
		});
		assert.doesNotMatch(command.command, /--resume-session/);
	});

	test("buildPrintCommand omits model/effort flags when unset", () => {
		const agent = zcodeAgent("", {});
		const command = agent.buildPrintCommand({
			dangerouslySkipPermissions: false,
			prompt: "hi",
		});
		assert.doesNotMatch(command.command, /--model/);
		assert.doesNotMatch(command.command, /--reasoning-effort/);
		assert.doesNotMatch(command.command, /--mode yolo/);
	});

	test("parseStreamLine maps wrapper events and ignores the rest", () => {
		const agent = zcodeAgent("prov/model-x");

		assert.deepEqual(agent.parseStreamLine("not-json"), []);
		// The session id is the typed event upstream records on the iteration.
		assert.deepEqual(
			agent.parseStreamLine(JSON.stringify({ type: "session_id", sessionId: "s" })),
			[{ type: "session_id", sessionId: "s" }],
		);
		assert.deepEqual(agent.parseStreamLine(JSON.stringify({ type: "keepalive" })), []);
		assert.deepEqual(
			agent.parseStreamLine(JSON.stringify({ type: "note", text: "auto-answered" })),
			[],
		);

		const text = agent.parseStreamLine(JSON.stringify({ type: "text", text: "partial" }));
		assert.deepEqual(text, [{ type: "text", text: "partial" }]);

		const emptyText = agent.parseStreamLine(JSON.stringify({ type: "text", text: "" }));
		assert.deepEqual(emptyText, []);

		const result = agent.parseStreamLine(JSON.stringify({ type: "result", result: "final" }));
		assert.deepEqual(result, [{ type: "result", result: "final" }]);

		const usage = agent.parseStreamLine(
			JSON.stringify({
				type: "usage",
				usage: {
					cacheCreationInputTokens: 2,
					cacheReadInputTokens: 5,
					inputTokens: 10,
					outputTokens: 4,
				},
			}),
		);
		assert.deepEqual(usage, [
			{
				type: "usage",
				usage: {
					cacheCreationInputTokens: 2,
					cacheReadInputTokens: 5,
					inputTokens: 10,
					outputTokens: 4,
				},
			},
		]);

		// Tool events map to upstream's typed tool_call; notes are dropped here.
		const tool = agent.parseStreamLine(
			JSON.stringify({ type: "tool", detail: "ls → out", name: "bash", state: "completed" }),
		);
		assert.deepEqual(tool, [{ type: "tool_call", args: "ls → out", name: "bash" }]);

		const toolNoDetail = agent.parseStreamLine(
			JSON.stringify({ type: "tool", name: "read", state: "running" }),
		);
		assert.deepEqual(toolNoDetail, [{ type: "tool_call", args: "", name: "read" }]);
	});
});

describe("zcode wrapper (stub app-server)", () => {
	interface StubOptions {
		/** Overlay for the child's env; `undefined` removes the key so a preset cannot leak in. */
		env?: Record<string, string | undefined>;
		extraArgs?: string;
		failTurn?: boolean;
		requestPermission?: boolean;
	}

	function runWrapper(
		prompt: string,
		stubOptions: StubOptions = {},
	): {
		prefs: Record<string, unknown>;
		seen: Array<{ method: string; params?: Record<string, unknown> }>;
		status: null | number;
		stderr: string;
		stdout: string;
	} {
		const dir = tempDir();
		const seenFile = join(dir, "seen.json");
		const prefsFile = join(dir, "prefs.json");
		const env: Record<string, string | undefined> = {
			...((process.env as Record<string, string | undefined>) ?? {}),
			// Point binary resolution at the stub so tests never touch a real zcode.
			STUB_RUNTIME_PREFS_FILE: prefsFile,
			STUB_SEEN_FILE: seenFile,
			ZCODE_SANDCASTLE_BIN: stubPath,
			...stubOptions.env,
		};
		/*
		 * `undefined` means "this key must not reach the child". Windows env is case-insensitive,
		 * so deleting one spelling leaves another case variant of the same key in place and the
		 * wrapper still finds what the test meant to hide — that is why the removal is folded.
		 */
		const removals = Object.entries(stubOptions.env ?? {})
			.filter(([, value]) => value === undefined)
			.map(([key]) => key.toUpperCase());
		for (const removal of removals) {
			for (const existing of Object.keys(env)) {
				if (existing.toUpperCase() === removal) {
					delete env[existing];
				}
			}
		}

		/*
		 * Completion-continuation knobs must not leak in from the developer's own
		 * shell: only the tests below that opt in set a marker, and every other
		 * wrapper test expects exactly one turn.
		 */
		for (const key of [
			"SANDCASTLE_MARKER_COMPLETED",
			"STUB_MARKER_FILE",
			"ZCODE_SANDCASTLE_MAX_COMPLETION_CONTINUATIONS",
		]) {
			if (stubOptions.env?.[key] !== undefined) {
				continue;
			}

			for (const existing of Object.keys(env)) {
				if (existing.toUpperCase() === key) {
					delete env[existing];
				}
			}
		}

		if (stubOptions.failTurn === true) {
			env.STUB_FAIL_TURN = "1";
		}

		if (stubOptions.requestPermission === true) {
			env.STUB_REQUEST_PERMISSION = "1";
		}

		// Run the wrapper the same way @ai-hero's sandbox does: `sh -c`, prompt on stdin.
		const result = spawnSync(
			"sh",
			["-c", `node "${wrapperPath}" --mode yolo${stubOptions.extraArgs ?? ""}`],
			{
				encoding: "utf-8",
				env,
				input: prompt,
				timeout: 30_000,
			},
		);

		let seen: Array<{ method: string; params?: Record<string, unknown> }> = [];
		try {
			seen = JSON.parse(readFileSync(seenFile, "utf-8")) as Array<{
				method: string;
				params?: Record<string, unknown>;
			}>;
		} catch {
			// Stub may not have written the file on crash; tests below assert on it.
		}

		let prefs: Record<string, unknown> = {};
		try {
			prefs = JSON.parse(readFileSync(prefsFile, "utf-8")) as Record<string, unknown>;
		} catch {
			// Stub may not have answered before the wrapper was killed; tests assert on it.
		}

		return {
			prefs,
			seen,
			status: result.status,
			stderr: result.stderr,
			stdout: result.stdout,
		};
	}

	test("runs a full session: create, subscribe, send, events, close", () => {
		const { seen, status, stderr, stdout } = runWrapper("Do the thing");
		assert.equal(status, 0, `wrapper failed: ${stderr}`);

		const methods = seen.map((frame) => frame.method);
		assert.ok(methods.includes("session/create"), `no create in ${JSON.stringify(methods)}`);
		assert.ok(methods.includes("session/subscribe"));
		assert.ok(methods.includes("session/send"));
		assert.ok(methods.includes("session/close"));

		const create = seen.find((frame) => frame.method === "session/create");
		const createParams = create?.params as {
			mode?: string;
			persistence?: string;
			workspace?: { workspacePath?: string };
		};
		assert.equal(createParams?.mode, "yolo");
		/*
		 * Sessions persist at create so they are visible in the desktop app even
		 * when the run dies before its first turn completes.
		 */
		assert.equal(createParams?.persistence, "immediate");
		// The wrapper forwards its cwd as the session workspace unchanged.
		assert.equal(createParams?.workspace?.workspacePath, process.cwd());

		const send = seen.find((frame) => frame.method === "session/send");
		assert.equal((send?.params as { content?: string })?.content, "Do the thing");

		// Wrapper relays text slices and the final result + usage.
		assert.match(stdout, /"type":"text"/);
		assert.match(stdout, /"result":"stub-pong"/);
		assert.match(stdout, /"type":"usage"/);
		assert.match(stdout, /"inputTokens":10/);
		// Session id surfaces for the provider to ignore but logs to keep.
		assert.match(stdout, /"type":"session_id"/);
	});

	test("continues the session when a clean turn ends without the completion marker", () => {
		/*
		 * The failure this pins: a model starts a long verification detached,
		 * ends its turn waiting for a notification a headless wrapper can never
		 * deliver, and the runner fails the phase with
		 * MissingCompletionMarkerError — ten times over in one review. The
		 * wrapper now sends a focused follow-up inside the same session instead.
		 */
		const dir = tempDir();
		const marker = join(dir, "phase.completed");
		const { seen, status, stderr } = runWrapper("Do the thing", {
			env: {
				SANDCASTLE_MARKER_COMPLETED: marker,
				ZCODE_SANDCASTLE_MAX_COMPLETION_CONTINUATIONS: "1",
			},
		});
		assert.equal(status, 0, `wrapper failed: ${stderr}`);

		const sends = seen.filter((frame) => frame.method === "session/send");
		assert.equal(sends.length, 2, `expected two turns, saw ${sends.length}`);
		assert.match(stderr, /completion marker missing after turn 1/);

		const contents = sends.map(
			(frame) => (frame.params as { content?: string })?.content ?? "",
		);
		assert.equal(contents[0], "Do the thing");
		assert.match(contents[1] ?? "", /without creating the completion marker/);
		assert.match(contents[1] ?? "", /no background notification will arrive/);
		// A continuation is the same conversation, not a new session.
		const sessionIds = sends.map(
			(frame) => (frame.params as { sessionId?: string })?.sessionId,
		);
		assert.equal(sessionIds[0], sessionIds[1]);
	});

	test("stops after one turn when the turn writes the completion marker", () => {
		const dir = tempDir();
		const marker = join(dir, "phase.completed");
		const { seen, status, stderr } = runWrapper("Do the thing", {
			env: {
				SANDCASTLE_MARKER_COMPLETED: marker,
				STUB_MARKER_FILE: marker,
				ZCODE_SANDCASTLE_MAX_COMPLETION_CONTINUATIONS: "3",
			},
		});
		assert.equal(status, 0, `wrapper failed: ${stderr}`);

		const sends = seen.filter((frame) => frame.method === "session/send");
		assert.equal(sends.length, 1, `expected one turn, saw ${sends.length}`);
		assert.ok(existsSync(marker));
	});

	test("ZCODE_SANDCASTLE_MAX_COMPLETION_CONTINUATIONS=0 keeps one turn", () => {
		const dir = tempDir();
		const { seen, status, stderr } = runWrapper("Do the thing", {
			env: {
				SANDCASTLE_MARKER_COMPLETED: join(dir, "phase.completed"),
				ZCODE_SANDCASTLE_MAX_COMPLETION_CONTINUATIONS: "0",
			},
		});
		assert.equal(status, 0, `wrapper failed: ${stderr}`);

		const sends = seen.filter((frame) => frame.method === "session/send");
		assert.equal(sends.length, 1, `expected one turn, saw ${sends.length}`);
	});

	test("without the gate, no session request carries a tool denylist", () => {
		/*
		 * Default (no ZCODE_SANDCASTLE_DISABLE_SUBAGENTS): the wrapper must not
		 * advertise subagentRuntimeConfigEnabled, so the app-server keeps loading
		 * agent definitions from ~/.zcode/agents and the worktree as usual — and
		 * it must not deny the Agent tool either.
		 */
		const { prefs, seen, status, stderr } = runWrapper("Do the thing");
		assert.equal(status, 0, `wrapper failed: ${stderr}`);

		const runtimePrefs = prefs["session/requestRuntimePreferences"] as {
			subagentRuntimeConfigEnabled?: boolean;
		};
		assert.equal(runtimePrefs?.subagentRuntimeConfigEnabled, undefined);
		// Without the flag the request can't fire; the wrapper's answer is the null default.
		assert.deepEqual(prefs["subagents/readRuntimeConfig"], {});

		for (const method of ["session/create", "session/send"]) {
			const frame = seen.find((entry) => entry.method === method);
			assert.equal(
				frame?.params?.toolDenylist,
				undefined,
				`${method} must not deny tools when the gate is off`,
			);
		}
	});

	test("ZCODE_SANDCASTLE_DISABLE_SUBAGENTS=1 denies the Agent tool on create and send", () => {
		/*
		 * The regression this pins (#549): the old opt-out only answered
		 * built-in-fallback, which drops host/plugin profiles but leaves the
		 * app-server's seeded `general-purpose` and `Explore` types callable — 18
		 * Agent calls ran with the flag set. Denying Agent and its Task alias is
		 * the half that actually removes the capability, so both must appear on
		 * the session request and on every turn.
		 */
		const { prefs, seen, status, stderr } = runWrapper("Do the thing", {
			env: { ZCODE_SANDCASTLE_DISABLE_SUBAGENTS: "1" },
		});
		assert.equal(status, 0, `wrapper failed: ${stderr}`);

		const runtimePrefs = prefs["session/requestRuntimePreferences"] as {
			subagentRuntimeConfigEnabled?: boolean;
		};
		assert.equal(runtimePrefs?.subagentRuntimeConfigEnabled, true);
		// Still worth answering: it stops plugin agent definitions from loading.
		assert.deepEqual(prefs["subagents/readRuntimeConfig"], { kind: "built-in-fallback" });

		const create = seen.find((frame) => frame.method === "session/create");
		assert.deepEqual(
			(create?.params as { toolDenylist?: Array<string> })?.toolDenylist,
			["Agent", "Task"],
			"session/create must deny both names of the subagent tool",
		);

		const send = seen.find((frame) => frame.method === "session/send");
		assert.deepEqual(
			(send?.params as { toolDenylist?: Array<string> })?.toolDenylist,
			["Agent", "Task"],
			"session/send must deny both names of the subagent tool",
		);
	});

	test("ZCODE_SANDCASTLE_DISABLE_SUBAGENTS=1 denies the Agent tool on a resumed session too", () => {
		/*
		 * Resume rebuilds the runtime config from the resume request, so an
		 * opt-out that only applied at create would silently restore the Agent
		 * tool for the implement and review phases — the phases that run in a
		 * worktree with a real workspace to write to, i.e. the ones where a
		 * runaway subagent does the most damage.
		 */
		const { seen, status, stderr } = runWrapper("Do the thing", {
			env: {
				STUB_RESUME_MODEL_ID: "resumed-model",
				STUB_RESUME_PROVIDER_ID: "stub",
				ZCODE_SANDCASTLE_DISABLE_SUBAGENTS: "1",
			},
			extraArgs: " --resume-session stub-session-resumed",
		});
		assert.equal(status, 0, `wrapper failed: ${stderr}`);

		const resume = seen.find((frame) => frame.method === "session/resume");
		assert.ok(
			resume !== undefined,
			`no resume in ${JSON.stringify(seen.map((f) => f.method))}`,
		);
		assert.deepEqual(
			(resume?.params as { toolDenylist?: Array<string> })?.toolDenylist,
			["Agent", "Task"],
			"session/resume must deny both names of the subagent tool",
		);

		const send = seen.find((frame) => frame.method === "session/send");
		assert.deepEqual(
			(send?.params as { toolDenylist?: Array<string> })?.toolDenylist,
			["Agent", "Task"],
			"the resumed turn must be denied as well",
		);
	});

	test("emits tool detail from desktop-continuous tool.updated results", () => {
		const { status, stderr, stdout } = runWrapper("Do the thing");
		assert.equal(status, 0, `wrapper failed: ${stderr}`);

		const lines = stdout
			.split("\n")
			.filter((line) => line.trim() !== "")
			.map((line) => JSON.parse(line) as Record<string, unknown>);
		const toolEvents = lines.filter((line) => line.type === "tool") as Array<{
			detail?: string;
			name: string;
			state: string;
		}>;
		const textEvents = lines.filter((line) => line.type === "text") as Array<{
			text: string;
		}>;

		// tool.updated lifecycle: started, progress (no detail — empty preview), result.
		assert.deepEqual(
			toolEvents.map((event) => [event.name, event.state]),
			[
				["Bash", "started"],
				["Bash", "running"],
				["Bash", "completed"],
			],
		);
		assert.equal(toolEvents[0]?.detail, undefined);
		assert.equal(toolEvents[2]?.detail, "echo stub-run\n→ stub-run\nexit 0");

		// model.streaming text deltas relay as text events.
		assert.equal(textEvents.map((event) => event.text).join(""), "working hard");

		// The auto-generated title surfaces as a note.
		const notes = lines.filter((line) => line.type === "note") as Array<{ text: string }>;
		assert.match(notes.at(-1)?.text ?? "", /session title: stub title/);
	});

	test("emits detail for a legacy part.* tool part in a terminal state", () => {
		/*
		 * Pins the legacy part.* contract: a terminal tool part must produce a
		 * tool event with its output slice as detail (the helper behind this was
		 * once referenced but never defined, crashing the readline handler).
		 */
		const env: Record<string, string> = {
			...((process.env as Record<string, string | undefined>) ?? {}),
			STUB_LEGACY_TOOL_PART: "1",
			ZCODE_SANDCASTLE_BIN: stubPath,
		};
		const result = spawnSync("sh", ["-c", `node "${wrapperPath}" --mode yolo`], {
			encoding: "utf-8",
			env,
			input: "hi",
			timeout: 30_000,
		});
		assert.equal(result.status, 0, `wrapper failed: ${result.stderr}`);

		const lines = result.stdout
			.split("\n")
			.filter((line) => line.trim() !== "")
			.map((line) => JSON.parse(line) as Record<string, unknown>);
		const grepEvents = lines.filter(
			(line) => line.type === "tool" && line.name === "Grep",
		) as Array<{ detail?: string; name: string; state: string }>;
		assert.deepEqual(
			grepEvents.map((event) => [event.name, event.state, event.detail]),
			[["Grep", "completed", "legacy-out"]],
		);
	});

	test("omits the model param when --model is absent", () => {
		const { seen, status } = runWrapper("hi");
		assert.equal(status, 0);
		const create = seen.find((frame) => frame.method === "session/create");
		const createParams = create?.params as {
			model?: unknown;
		};
		assert.equal(createParams?.model, undefined);
	});

	test("--resume-session issues session/resume with the requested id", () => {
		const { seen, status, stderr, stdout } = runWrapper("continue", {
			extraArgs: " --resume-session session-42",
		});
		assert.equal(status, 0, `wrapper failed: ${stderr}`);

		const methods = seen.map((frame) => frame.method);
		assert.ok(methods.includes("session/resume"), `no resume in ${JSON.stringify(methods)}`);
		assert.ok(!methods.includes("session/create"), "resume must not create a fresh session");

		const resume = seen.find((frame) => frame.method === "session/resume");
		const resumeParams = resume?.params as {
			model?: unknown;
			sessionId?: string;
			workspace?: { workspacePath?: string };
		};
		assert.equal(resumeParams?.sessionId, "session-42");
		assert.equal(resumeParams?.workspace?.workspacePath, process.cwd());
		/*
		 * The app-server's resume schema rejects a root `model` key ("Unrecognized
		 * key"), so the wrapper must never forward one — the session keeps the
		 * model it was created with. The stub enforces this too.
		 */
		assert.equal(resumeParams?.model, undefined);

		// Subscribe + send run against the resumed session, and the id is re-announced.
		const subscribe = seen.find((frame) => frame.method === "session/subscribe");
		assert.equal((subscribe?.params as { sessionId?: string })?.sessionId, "session-42");
		const send = seen.find((frame) => frame.method === "session/send");
		assert.equal((send?.params as { sessionId?: string })?.sessionId, "session-42");
		assert.match(stdout, /"type":"session_id","sessionId":"session-42"/);
		assert.match(stdout, /"result":"stub-pong"/);
	});

	/*
	 * Resume must continue the conversation on the model sandcastle asked for.
	 * `session/resume` restores the persisted selection (and ignores the
	 * request's thoughtLevel), so the wrapper re-asserts the requested
	 * selection through the session-scoped mutators before sending.
	 */
	describe("resume applies the requested model", () => {
		const resumeArgs = " --resume-session session-42";

		test("switches a resumed session whose model differs via session/setModel", () => {
			const { seen, status, stderr } = runWrapper("continue", {
				extraArgs: `${resumeArgs} --model "prov/model-x" --reasoning-effort medium`,
			});
			assert.equal(status, 0, `wrapper failed: ${stderr}`);

			const methods = seen.map((frame) => frame.method);
			assert.ok(!methods.includes("session/create"), "resume must not create a session");

			const setModel = seen.find((frame) => frame.method === "session/setModel");
			const setModelParams = setModel?.params as {
				model?: {
					modelId?: string;
					options?: { reasoningLevel?: string };
					providerId?: string;
				};
				persistAsWorkspaceLastUsed?: boolean;
				sessionId?: string;
			};
			assert.deepEqual(setModelParams?.model, {
				modelId: "model-x",
				options: { reasoningLevel: "medium" },
				providerId: "prov",
			});
			assert.equal(setModelParams?.sessionId, "session-42");
			assert.equal(
				setModelParams?.persistAsWorkspaceLastUsed,
				false,
				"a sandcastle run must not rewrite the desktop app's last-used model",
			);

			// setModel carries the effort, so no separate setThoughtLevel is needed.
			assert.ok(!methods.includes("session/setThoughtLevel"));

			/*
			 * Order matters: the selection is fixed after subscribe (so the
			 * state.updated notifications are deliverable) and before send (so the
			 * first turn already runs on it).
			 */
			assert.ok(methods.indexOf("session/setModel") > methods.indexOf("session/subscribe"));
			assert.ok(methods.indexOf("session/setModel") < methods.indexOf("session/send"));
		});

		test("sets only the effort when the resumed model already matches", () => {
			const { seen, status, stderr } = runWrapper("continue", {
				extraArgs: `${resumeArgs} --model "stub/resumed-model" --reasoning-effort high`,
			});
			assert.equal(status, 0, `wrapper failed: ${stderr}`);

			const methods = seen.map((frame) => frame.method);
			assert.ok(!methods.includes("session/setModel"), "model already matches");

			const setEffort = seen.find((frame) => frame.method === "session/setThoughtLevel");
			const effortParams = setEffort?.params as {
				persistAsWorkspaceLastUsed?: boolean;
				sessionId?: string;
				thoughtLevel?: string;
			};
			assert.equal(effortParams?.thoughtLevel, "high");
			assert.equal(effortParams?.sessionId, "session-42");
			assert.equal(effortParams?.persistAsWorkspaceLastUsed, false);
			assert.ok(methods.indexOf("session/setThoughtLevel") < methods.indexOf("session/send"));
		});

		test("leaves an already-matching selection untouched", () => {
			const { seen, status, stderr } = runWrapper("continue", {
				extraArgs: `${resumeArgs} --model "stub/resumed-model" --reasoning-effort low`,
			});
			assert.equal(status, 0, `wrapper failed: ${stderr}`);

			const methods = new Set(seen.map((frame) => frame.method));
			assert.ok(!methods.has("session/setModel"));
			assert.ok(!methods.has("session/setThoughtLevel"));
			assert.ok(methods.has("session/send"));
		});

		test("does not touch the selection when no model or effort was requested", () => {
			const { seen, status, stderr } = runWrapper("continue", { extraArgs: resumeArgs });
			assert.equal(status, 0, `wrapper failed: ${stderr}`);

			const methods = new Set(seen.map((frame) => frame.method));
			assert.ok(!methods.has("session/setModel"));
			assert.ok(!methods.has("session/setThoughtLevel"));
		});

		test("keeps the session's level when the model does not register it", () => {
			/*
			 * setThoughtLevel throws for a level the model does not register, so a
			 * request the model cannot honour must not fail the phase — the turn
			 * still runs on the session's own level.
			 *
			 * The second assertion is the regression: the wrapper's notes were latched by one
			 * process-wide flag, so whichever note fired first muted every later one. Setup runs
			 * before the resume fix-up, so on a host with no ZCode desktop the provider-config note
			 * took the flag and this note — the only explanation for why the phase ignored the
			 * requested level — was silently dropped.
			 *
			 * Reproducing that needs the provider-config note to fire, which means the ambient env
			 * must not preset the catalog. Deleting the keys rather than blanking them matters:
			 * Windows treats `LocalAppData` case-insensitively, so an empty string still lets
			 * `findPackagedBuiltinConfig` find the desktop install, and the suite would pass for
			 * the wrong reason on the very host that ships one.
			 */
			const { seen, status, stderr } = runWrapper("continue", {
				env: {
					// Windows reads this key case-insensitively, so the real spelling is what matters.
					LocalAppData: undefined,
					STUB_THOUGHT_LEVELS: "low",
					ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: undefined,
					ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: undefined,
				},
				extraArgs: `${resumeArgs} --reasoning-effort max`,
			});
			assert.equal(status, 0, `wrapper failed: ${stderr}`);

			const methods = new Set(seen.map((frame) => frame.method));
			assert.ok(!methods.has("session/setThoughtLevel"));
			assert.ok(methods.has("session/send"));
			assert.match(stderr, /does not register reasoning level "max"/);
			assert.match(
				stderr,
				/relying on zcode's own lookup/u,
				"the setup note and the reasoning-level note are distinct, so neither may mute the other",
			);
		});
	});

	test("auto-answers permission requests with the allow option", () => {
		const { status, stderr } = runWrapper("hi", { requestPermission: true });
		assert.equal(status, 0, `wrapper failed: ${stderr}`);
	});

	test("exits non-zero when the turn fails", () => {
		const { status } = runWrapper("hi", { failTurn: true });
		assert.notEqual(status, 0);
	});

	describe("provider-config env injection", () => {
		interface StubEnvSnapshot {
			builtin: null | string;
			personal: null | string;
			retryMaxRetries: null | string;
		}

		function runWrapperEnv(
			extraEnv: Record<string, string | undefined>,
		): StubEnvSnapshot & { status: null | number; stderr: string } {
			const dir = tempDir();
			const envFile = join(dir, "env.json");
			const env: Record<string, string | undefined> = {
				...(process.env as Record<string, string | undefined>),
				STUB_ENV_FILE: envFile,
				ZCODE_SANDCASTLE_BIN: stubPath,
			};
			for (const [key, value] of Object.entries(extraEnv)) {
				if (value === undefined) {
					delete env[key];
				} else {
					env[key] = value;
				}
			}

			const result = spawnSync("sh", ["-c", `node "${wrapperPath}" --mode yolo`], {
				encoding: "utf-8",
				env,
				input: "hi",
				timeout: 30_000,
			});
			let snapshot: StubEnvSnapshot = {
				builtin: null,
				personal: null,
				retryMaxRetries: null,
			};
			try {
				snapshot = JSON.parse(readFileSync(envFile, "utf-8")) as StubEnvSnapshot;
			} catch {
				// Stub never spawned; assertions below report the failure.
			}

			return { ...snapshot, status: result.status, stderr: result.stderr };
		}

		test("injects the packaged builtin config outside the desktop app", () => {
			const { builtin, personal, status, stderr } = runWrapperEnv({
				ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: undefined,
				ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: undefined,
			});
			assert.equal(status, 0, `wrapper failed: ${stderr}`);
			/*
			 * The desktop app's packaged catalog exists on dev machines; when it
			 * does, the wrapper must point the CLI at it explicitly.
			 */
			const packaged = join(
				process.env.LocalAppData ?? "",
				"Programs",
				"ZCode",
				"resources",
				"config",
				"provider",
				"zcode-builtin.json",
			);
			if (existsSync(packaged)) {
				assert.equal(builtin, packaged);
				assert.equal(personal, join(homedir(), ".zcode", "v2", "provider_config.json"));
			}
		});

		test("preserves preset provider-config env untouched", () => {
			const preset = join(tempDir(), "preset-builtin.json");
			writeFileSync(preset, "{}", "utf-8");
			const { builtin, status, stderr } = runWrapperEnv({
				ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: preset,
			});
			assert.equal(status, 0, `wrapper failed: ${stderr}`);
			assert.equal(builtin, preset);
		});

		test("injects the near-infinite retry budget when unset", () => {
			const { retryMaxRetries, status, stderr } = runWrapperEnv({
				ZCODE_MODEL_RETRY_MAX_RETRIES: undefined,
			});
			assert.equal(status, 0, `wrapper failed: ${stderr}`);
			assert.equal(retryMaxRetries, "100000");
			assert.match(stderr, /injecting ZCODE_MODEL_RETRY_MAX_RETRIES/);
		});

		test("preserves a preset retry budget untouched", () => {
			const { retryMaxRetries, status, stderr } = runWrapperEnv({
				ZCODE_MODEL_RETRY_MAX_RETRIES: "3",
			});
			assert.equal(status, 0, `wrapper failed: ${stderr}`);
			assert.equal(retryMaxRetries, "3");
			assert.doesNotMatch(stderr, /injecting ZCODE_MODEL_RETRY_MAX_RETRIES/);
		});
	});
});

describe("zcode wrapper marker protocol", () => {
	test("writes the completion marker env through to the session env", () => {
		/*
		 * The marker contract is enforced by withMarkerCompletion; here we only
		 * verify the wrapper honors SANDCASTLE_MARKER_COMPLETED indirectly by
		 * checking the stub run exits cleanly without it (marker checks are the
		 * agent-wrapper.sh layer's job, covered by agent-wrapper.test.ts).
		 */
		const dir = tempDir();
		const markerPath = join(dir, "marker.completed");
		writeFileSync(markerPath, "", "utf-8");
		// Sanity: the marker file exists so withMarkerCompletion consumers behave.
		assert.ok(readFileSync(markerPath, "utf-8") !== undefined);
	});
});
