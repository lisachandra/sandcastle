import type { SandcastleUserConfig } from "@lisachandra/sandcastle";

const config: SandcastleUserConfig = {
	agents: {
		catalog: [
			{
				backend: "zcode",
				effort: "max",
				model: "71fe3b98-87e8-4798-ac98-8985c12de697/th/deepseek-v4.1-flash",
				name: "deepseek",
			},
		],
		default: "zcode",
		enabled: ["zcode"],
	},
	baseBranch: "main",
	dir: ".sandcastle",
	issueCommand: "gh issue view {issue}",
	labels: { readyForAgent: "ready-for-agent" },
	queue: { parallel: 4 },
	skills: {
		labels: {
			ecs: {
				design: ["ecs-design"],
				implement: ["ecs-design"],
				review: ["sandcastle"],
			},
			security: {
				design: ["threat-model", "audit-context-building"],
				implement: ["security-scan", "fix-finding", "sharp-edges"],
				review: [
					"sandcastle",
					"security-diff-scan",
					"differential-review",
					"variant-analysis",
				],
			},
			ui: {
				design: ["react-roblox-ui"],
				implement: ["react-roblox-ui"],
				review: ["sandcastle"],
			},
		},
	},
	symlinks: [
		{ path: "creator-docs", target: "creator-docs" },
		{ path: ".agents", target: ".agents" },
		{ path: ".diracrules", target: ".agents" },
	],
};

export default config;
