/* The six thin upstream backends: their dispatch, effort mapping, and warnings. */

import type { AgentProvider } from "@ai-hero/sandcastle";

import { io } from "../runtime.js";
import type { AgentBackend, SandcastleEffort } from "../types.js";

/** The upstream backends whose dispatch is one exhaustive table row each. */
export type UpstreamBackend = Exclude<AgentBackend, "dirac" | "zcode">;

/** The effort result a table row hands to `createAgent`. */
export interface EffortMapping {
	/** The level the upstream provider receives; absent when the backend ignores effort. */
	effort?: SandcastleEffort;
	/** Warning to print when the requested level is unsupported. */
	warning?: string;
}

/** One row of the upstream backend table. */
export interface UpstreamBackendSpec {
	/** Maps a requested workflow effort to what this backend accepts. */
	resolveEffort(effort: string): EffortMapping;
	/** Builds the provider for one phase. */
	provider(model: string, effort: SandcastleEffort | undefined): AgentProvider;
}

const forwardEffort = (effort: string): EffortMapping => ({
	effort: effort as SandcastleEffort,
});

const capAtXhigh =
	(backend: string) =>
	(effort: string): EffortMapping =>
		effort === "max"
			? {
					effort: "xhigh",
					warning: `  ⚠ Effort "${effort}" is not supported by ${backend}; using "xhigh" (highest supported).`,
				}
			: { effort: effort as SandcastleEffort };

const clampToHigh =
	(backend: string) =>
	(effort: string): EffortMapping =>
		effort === "low" || effort === "medium" || effort === "high"
			? { effort }
			: {
					effort: "high",
					warning: `  ⚠ Effort "${effort}" is not supported by ${backend}; using "high" (highest supported).`,
				};

const ignoreEffort =
	(backend: string) =>
	(effort: string): EffortMapping => ({
		warning: `  ⚠ Effort "${effort}" is not supported by ${backend}; ignoring.`,
	});

/** One row per thin upstream backend; a new AgentBackend needs a row here. */
export const upstreamBackends: Readonly<Record<UpstreamBackend, UpstreamBackendSpec>> = {
	"claude-code": {
		resolveEffort: forwardEffort,
		provider: (model, effort) =>
			io.claudeCode(model, {
				effort: effort as "low" | "max" | "high" | "xhigh" | "medium",
			}),
	},
	"codex": {
		resolveEffort: capAtXhigh("codex"),
		provider: (model, effort) =>
			io.codex(model, {
				effort: effort as "low" | "high" | "xhigh" | "medium",
			}),
	},
	"copilot": {
		resolveEffort: clampToHigh("copilot"),
		provider: (model, effort) =>
			io.copilot(model, { effort: effort as "low" | "high" | "medium" }),
	},
	"cursor": {
		resolveEffort: ignoreEffort("cursor"),
		provider: (model) => io.cursor(model, {}),
	},
	"opencode": {
		resolveEffort: ignoreEffort("opencode"),
		provider: (model) => io.opencode(model, {}),
	},
	"pi": {
		resolveEffort: capAtXhigh("pi"),
		provider: (model, effort) =>
			io.pi(model, {
				thinking: effort as "low" | "high" | "xhigh" | "medium",
			}),
	},
};
