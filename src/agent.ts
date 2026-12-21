/*
 * Agent providers (dirac plus the @ai-hero/sandcastle backends), the marker
 * completion proxy, prompt-context skills, and the issue-metadata seam.
 *
 * This module is the public entry point for agent instantiation: `createAgent`
 * and `resolveBackendEffort` dispatch the thin upstream backends through the
 * table in `src/providers/upstream.ts`, dispatch `dirac` and `zcode` to their
 * explicit modules, and wrap the result with `withMarkerCompletion`. All other
 * public symbols are re-exported here (and via `src/main.ts`) for backwards
 * compatibility.
 */

import type { AgentProvider } from "@ai-hero/sandcastle";

import { diracProvider } from "./providers/dirac.js";
import { withMarkerCompletion } from "./providers/marker.js";
import { type EffortMapping, upstreamBackends } from "./providers/upstream.js";
import { assertZcodeModelSelectable, declaredZcodeEfforts } from "./providers/zcode-preflight.js";
import { zcodeProvider } from "./providers/zcode.js";
import type { AgentBackend, SandcastleEffort } from "./types.js";

export { fetchIssueLabels, isIssueNumber, issueMetadata, issueView } from "./issue-metadata.js";
export { queueRulesForPrompt } from "./prompts/queue.js";
export { skillsForPrompt, uniqueSkills } from "./prompts/skills.js";
export { diracProvider as diracAgent, scopeForMarkerPath } from "./providers/dirac.js";
export { withMarkerCompletion } from "./providers/marker.js";
export { ZcodePreflightError } from "./providers/zcode-preflight.js";
export { zcodeProvider as zcodeAgent } from "./providers/zcode.js";

/**
 * Backend effort levels. The six thin upstream mappings live in `providers/upstream.ts`; `dirac`
 * and `zcode` keep their explicit rules here. Dirac forwards "max" untouched, and zcode only keeps
 * "xhigh" for a model that declares it in `zcodeLevels`, mapping it down to "high" everywhere
 * else.
 */
function resolveEffort(
	effort: string,
	backend?: AgentBackend,
	zcodeLevels?: ReadonlyArray<string>,
): EffortMapping {
	if (backend === "zcode") {
		if (effort === "max") {
			return { effort: "max" };
		}

		// Without a declared "xhigh" the model is glm/deepseek-class, which accepts "high" instead.
		if (effort === "xhigh") {
			return { effort: zcodeLevels?.includes("xhigh") === true ? "xhigh" : "high" };
		}

		return { effort: effort as SandcastleEffort };
	}

	if (backend === "dirac") {
		return { effort: effort as SandcastleEffort };
	}

	if (backend === undefined) {
		return { effort: effort === "max" ? "xhigh" : (effort as SandcastleEffort) };
	}

	return upstreamBackends[backend].resolveEffort(effort);
}

export function resolveBackendEffort(
	effort: string,
	backend?: AgentBackend,
	zcodeLevels?: ReadonlyArray<string>,
): SandcastleEffort {
	return resolveEffort(effort, backend, zcodeLevels).effort ?? (effort as SandcastleEffort);
}

/**
 * - Builds the provider for one phase, marker completion included.
 * - @param backend - Which CLI drives the phase.
 * - @param model - Model id, in the backend's own namespace.
 * - @param effort - Workflow effort level; the upstream table or explicit resolver maps it to what
 *   the CLI accepts.
 * - @param markerPath - Completion marker the attempt must create.
 * - @param options.scope - Marker scope for the session store. Supplying it is what enables resume,
 *   and it is only meaningful for `dirac` and `zcode`: upstream gates `resumeSession` on the
 *   provider shipping `sessionStorage`, and only those two adapters build one. Asking for a single
 *   session on any other backend is refused elsewhere rather than quietly degrading here.
 * - @returns The backend's provider, wrapped in {@link withMarkerCompletion}.
 * - @remarks Provider construction and effort mapping for the six thin upstream backends live in
 *   `providers/upstream.ts`; `dirac` and `zcode` stay explicit because they own wrapper and
 *   session-store behaviour. `createAgent` resolves the effort once, emits any unsupported-effort
 *   warning, then builds the provider. For `zcode`, {@link assertZcodeModelSelectable} rejects a
 *   model the configured provider catalogs do not offer, and effort is resolved against the levels
 *   that model declares ({@link declaredZcodeEfforts}).
 */
export function createAgent(
	backend: AgentBackend,
	model: string,
	effort: string,
	markerPath: string,
	options?: {
		onMissingMarker?: () => void;
		/** Marker scope for the session store; enables resume for dirac/zcode. */
		scope?: string;
	},
): AgentProvider {
	const resolved = resolveEffort(
		effort,
		backend,
		backend === "zcode" ? declaredZcodeEfforts(model) : undefined,
	);
	if (resolved.warning !== undefined) {
		console.warn(resolved.warning);
	}

	let inner: AgentProvider;
	if (backend === "dirac") {
		const resolvedEffort = resolved.effort ?? (effort as SandcastleEffort);
		// Dirac natively supports "max" (OPENAI_REASONING_EFFORT_OPTIONS), so no downgrade.
		inner = diracProvider(model, {
			effort: resolvedEffort,
			env: {
				OPENAI_API_BASE: process.env.OPENAI_API_BASE ?? "https://router.bynara.id/v1",
				OPENAI_API_KEY: process.env.OPENAI_API_KEY ?? "",
			},
			...(options?.scope !== undefined ? { scope: options.scope } : {}),
		});
	} else if (backend === "zcode") {
		const resolvedEffort = resolved.effort ?? (effort as SandcastleEffort);
		assertZcodeModelSelectable(model, resolvedEffort);
		inner = zcodeProvider(model, {
			effort: resolvedEffort,
			...(options?.scope !== undefined ? { scope: options.scope } : {}),
		});
	} else {
		inner = upstreamBackends[backend].provider(model, resolved.effort);
	}

	return withMarkerCompletion(inner, markerPath, options?.onMissingMarker);
}
