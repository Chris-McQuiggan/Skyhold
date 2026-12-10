/**
 * Versioned core documents and their migrations (ADR-009). Each document type has ordered,
 * pure migration functions (n -> n+1). A document from a newer version is not loaded and never
 * overwritten.
 */

import type { DocumentStore } from "./document-store";

export interface DocumentType<T> {
	key: string;
	version: number;
	/** migrations[n] upgrades a version-n value to version n+1. */
	migrations: Record<number, (value: unknown) => unknown>;
	/** Cheap structural check after migration; invalid documents are not loaded. */
	isValid(value: unknown): value is T;
}

export type LoadResult<T> =
	| { status: "missing" }
	| { status: "loaded"; value: T; migrated: boolean }
	| { status: "newer"; version: number }
	| { status: "invalid"; reason: string };

export function loadDocument<T>(
	store: DocumentStore,
	type: DocumentType<T>,
): LoadResult<T> {
	const doc = store.read(type.key);
	if (!doc) return { status: "missing" };
	if (doc.schemaVersion > type.version)
		return { status: "newer", version: doc.schemaVersion };
	let value: unknown = doc.value;
	for (let v = doc.schemaVersion; v < type.version; v++) {
		const migrate = type.migrations[v];
		if (!migrate)
			return { status: "invalid", reason: `No migration from version ${v}` };
		value = migrate(value);
	}
	if (!type.isValid(value))
		return { status: "invalid", reason: "Document failed validation" };
	return {
		status: "loaded",
		value,
		migrated: doc.schemaVersion !== type.version,
	};
}

export function saveDocument<T>(
	store: DocumentStore,
	type: DocumentType<T>,
	value: T,
): void {
	store.write(type.key, type.version, value);
}

/** Coalesce frequent writes (for example layout drags) with a short debounce (ADR-009). */
export class DebouncedWriter {
	private timers = new Map<string, ReturnType<typeof setTimeout>>();
	private pending = new Map<string, () => void>();

	constructor(private readonly delayMs = 500) {}

	schedule(key: string, write: () => void): void {
		this.pending.set(key, write);
		const existing = this.timers.get(key);
		if (existing) clearTimeout(existing);
		this.timers.set(
			key,
			setTimeout(() => this.run(key), this.delayMs),
		);
	}

	flush(): void {
		for (const key of [...this.pending.keys()]) this.run(key);
	}

	private run(key: string): void {
		const t = this.timers.get(key);
		if (t) clearTimeout(t);
		this.timers.delete(key);
		const write = this.pending.get(key);
		this.pending.delete(key);
		write?.();
	}
}
