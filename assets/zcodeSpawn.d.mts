export interface SpawnServerSpec {
	args: Array<string>;
	command: string;
}

export function spawnServerSpec(binary: string, platform?: NodeJS.Platform): SpawnServerSpec;
