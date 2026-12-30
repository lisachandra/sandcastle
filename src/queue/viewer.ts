import { AsyncLocalStorage } from "node:async_hooks";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { clearScreenDown, cursorTo, moveCursor } from "node:readline";
import { stripVTControlCharacters } from "node:util";

/** Only lifecycle messages cross the lane boundary, never child output. */
export interface Progress {
	stage: string;
	warning?: string;
}
interface Scope {
	view?: QueueView;
	report: (progress: Progress) => void;
}
const scope = new AsyncLocalStorage<Scope>();
export function viewer(): QueueView | undefined {
	return scope.getStore()?.view;
}
export function progress(): Scope["report"] | undefined {
	return scope.getStore()?.report;
}

interface Row {
	batch: string;
	started: number;
	stage: string;
}

/** Keep the rolling lanes independent of the serial integration queue. */
export class QueueView {
	private readonly lanes = new Map<number, Row>();
	private readonly landing = new Map<string, Row>();
	private readonly warnings = new Map<string, string>();
	private gate = "";
	private stopped = "";
	private lines = 0;
	private readonly started = Date.now();
	constructor(
		private readonly count: number,
		private readonly write: (text: string) => void,
		private readonly live = process.stdout.isTTY && process.env.TERM !== "dumb",
	) {}

	private event(label: string, message: string): void {
		this.write(`${new Date().toTimeString().slice(0, 8)}  ${label}  ${message}`);
	}

	private update(row: Row, label: string, next: Progress): void {
		if (next.warning) {
			this.warnings.set(row.batch, next.warning);
			this.event(row.batch, next.warning);
		}
		if (row.stage === next.stage) {
			return;
		}
		row.stage = next.stage;
		if (!this.live) {
			this.event(label, next.stage);
		}
		this.draw();
	}

	public start(slot: number, batch: string, detail: string): Scope["report"] {
		this.gate = "";
		const row = { batch, started: Date.now(), stage: "Starting" };
		this.lanes.set(slot, row);
		const label = `L${slot + 1}  ${batch}`;
		this.event(label, detail);
		return (next) => {
			if (this.lanes.get(slot) === row) {
				this.update(row, label, next);
			}
		};
	}

	public finish(slot: number, ok: boolean): void {
		const row = this.lanes.get(slot);
		if (!row) {
			return;
		}
		this.lanes.delete(slot);
		this.event(
			`L${slot + 1}  ${row.batch}`,
			`${ok ? "Completed" : "Stopped"} · ${formatElapsed(Date.now() - row.started)}`,
		);
	}

	public idle(reason: string): void {
		if (this.gate === reason) {
			return;
		}
		this.gate = reason;
		this.event("Waiting", reason.split(" · ").join("\n                   "));
	}

	public stop(reason: string): void {
		this.stopped = reason;
		this.event("Stopping", reason);
	}

	public queued(batch: string): void {
		this.landing.set(batch, { batch, started: Date.now(), stage: "Queued" });
	}

	public async land<T extends { ok: boolean }>(
		batch: string,
		work: () => Promise<T>,
	): Promise<T> {
		const row = { batch, started: Date.now(), stage: "Composing" };
		this.landing.set(batch, row);
		this.event("Integration", batch);
		const report = (next: Progress): void => this.update(row, `Integration  ${batch}`, next);
		try {
			const result = await scope.run({ view: this, report }, work);
			if (!result.ok) {
				this.event(batch, "Integration failed");
			}
			return result;
		} finally {
			this.landing.delete(batch);
		}
	}

	public frame(width: number, height: number): Array<string> {
		const elapsed = (row: Row): string => formatElapsed(Date.now() - row.started);
		const status = this.stopped || `${this.lanes.size}/${this.count} busy`;
		const rows = [`QUEUE  ${status}   ${formatElapsed(Date.now() - this.started)}`];
		for (let i = 0; i < this.count; i++) {
			const row = this.lanes.get(i);
			const info = row
				? `${elapsed(row).padStart(7)}  ${row.batch}  ·  ${row.stage}`
				: "Idle";
			rows.push(`  L${i + 1}  ${info}`);
		}
		for (const row of this.landing.values()) {
			rows.push(`  PR  ${elapsed(row).padStart(7)}  ${row.batch}  ·  ${row.stage}`);
		}
		if (this.gate && !this.stopped) {
			for (const reason of this.gate.split(" · ")) {
				rows.push(`  Waiting  ${reason}`);
			}
		}
		for (const [batch, text] of this.warnings) {
			rows.push(`  !  ${batch}  ${text}`);
		}
		return rows.slice(0, Math.max(0, height - 2)).map((line) => {
			const clean = stripVTControlCharacters(line).replace(/\p{Cc}/gu, " ");
			return clean.length < width ? clean : `${clean.slice(0, Math.max(0, width - 2))}…`;
		});
	}
	// Erase only our footer before ordinary CLI output enters scrollback.
	private readonly clear = (): void => {
		if (!this.lines) {
			return;
		}
		cursorTo(process.stdout, 0);
		moveCursor(process.stdout, 0, 1 - this.lines);
		clearScreenDown(process.stdout);
		this.lines = 0;
	};
	private readonly draw = (): void => {
		if (!this.live) {
			return;
		}
		this.clear();
		const rows = this.frame(process.stdout.columns, process.stdout.rows);
		this.lines = rows.length;
		if (rows.length) {
			process.stdout.write(rows.join("\n"));
		}
	};
	public async run(work: () => Promise<void>): Promise<void> {
		const channels = ["console.log", "console.warn", "console.error", "console.info"];
		const timer = this.live ? setInterval(this.draw, 1000).unref() : undefined;
		if (this.live) {
			for (const name of channels) {
				subscribe(name, this.clear);
			}
		}
		try {
			await scope.run(
				{
					view: this,
					report: (next) => {
						const row = this.lanes.get(0);
						if (row) {
							this.update(row, `L1  ${row.batch}`, next);
						}
					},
				},
				work,
			);
		} finally {
			clearInterval(timer);
			this.clear();
			if (this.live) {
				for (const name of channels) {
					unsubscribe(name, this.clear);
				}
			}
			for (const [batch, text] of this.warnings) {
				this.event(batch, text);
			}
		}
	}
}

/** Grouped lane children keep their transcript on disk and send only progress over IPC. */
export async function runChild(work: () => Promise<void>): Promise<void> {
	await scope.run(
		{
			report: (next) => {
				if (process.connected) {
					process.send?.(next, () => undefined);
				}
			},
		},
		work,
	);
}

export function formatElapsed(ms: number): string {
	const totalSeconds = Math.round(ms / 1000);
	const hours = Math.floor(totalSeconds / 3600);
	const minutes = Math.floor((totalSeconds % 3600) / 60);
	const seconds = totalSeconds % 60;
	if (hours > 0) {
		return `${String(hours)}h${String(minutes).padStart(2, "0")}m`;
	}

	if (minutes > 0) {
		return `${String(minutes)}m${String(seconds).padStart(2, "0")}s`;
	}

	return `${String(seconds)}s`;
}
