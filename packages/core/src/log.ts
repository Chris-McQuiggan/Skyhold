/**
 * Size-capped in-memory log (design 9): viewable in the app, never containing credentials.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

/** From the most to the least detail. */
export const LOG_LEVELS: readonly LogLevel[] = [
	"debug",
	"info",
	"warn",
	"error",
];

export interface LogEntry {
	at: number;
	level: LogLevel;
	scope: string;
	message: string;
	data?: unknown;
}

export interface Logger {
	debug(message: string, data?: unknown): void;
	info(message: string, data?: unknown): void;
	warn(message: string, data?: unknown): void;
	error(message: string, data?: unknown): void;
	child(scope: string): Logger;
}

/** Keys whose values are always replaced before a log entry is stored or printed. */
const SECRET_KEY =
	/pass(word|phrase)?|secret|token|credential|api[-_]?key|authorization|^(settings)?pin(hash)?$/i;

/** Copy a value for logging, replacing anything under a secret-looking key. */
export function redact(value: unknown, depth = 0): unknown {
	if (depth > 8) return "[…]";
	if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
	if (value instanceof Error)
		return { name: value.name, message: value.message };
	if (value && typeof value === "object") {
		return Object.fromEntries(
			Object.entries(value).map(([k, v]) => [
				k,
				SECRET_KEY.test(k) ? "[redacted]" : redact(v, depth + 1),
			]),
		);
	}
	return value;
}

export class LogBuffer {
	private readonly entries: LogEntry[] = [];
	private readonly listeners = new Set<(entry: LogEntry) => void>();

	constructor(
		private readonly capacity = 1000,
		private readonly now: () => number = Date.now,
		private readonly sink: ((entry: LogEntry) => void) | null = null,
	) {}

	private min: LogLevel = "debug";

	/** Keep only entries at this level or above; the admin remote chooses it. */
	setMinLevel(level: LogLevel): void {
		if (LOG_LEVELS.includes(level)) this.min = level;
	}

	minLevel(): LogLevel {
		return this.min;
	}

	write(level: LogLevel, scope: string, message: string, data?: unknown): void {
		if (LOG_LEVELS.indexOf(level) < LOG_LEVELS.indexOf(this.min)) return;
		const entry: LogEntry = { at: this.now(), level, scope, message };
		if (data !== undefined) entry.data = redact(data);
		this.entries.push(entry);
		if (this.entries.length > this.capacity)
			this.entries.splice(0, this.entries.length - this.capacity);
		this.sink?.(entry);
		for (const l of this.listeners) l(entry);
	}

	list(): readonly LogEntry[] {
		return [...this.entries];
	}

	onEntry(listener: (entry: LogEntry) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	logger(scope: string): Logger {
		return {
			debug: (m, d) => this.write("debug", scope, m, d),
			info: (m, d) => this.write("info", scope, m, d),
			warn: (m, d) => this.write("warn", scope, m, d),
			error: (m, d) => this.write("error", scope, m, d),
			child: (s) => this.logger(`${scope}.${s}`),
		};
	}
}
