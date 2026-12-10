/**
 * Persistence boundary (ADR-009). The core depends on this interface; the SQLite
 * implementation is in ./sqlite.ts and the shell supplies the database path, so the core never
 * imports Electron. Calls are synchronous, matching better-sqlite3.
 */

export interface StoredDocument<T = unknown> {
	key: string;
	schemaVersion: number;
	value: T;
	updatedAt: number;
}

export interface DocumentStore {
	read<T = unknown>(key: string): StoredDocument<T> | undefined;
	write<T = unknown>(key: string, schemaVersion: number, value: T): void;
	list(prefix?: string): string[];
	remove(key: string): void;
	/** Run several operations atomically. */
	transaction<R>(fn: () => R): R;
	close(): void;
}

export class MemoryDocumentStore implements DocumentStore {
	private docs = new Map<string, StoredDocument>();

	constructor(private readonly now: () => number = Date.now) {}

	read<T>(key: string): StoredDocument<T> | undefined {
		const doc = this.docs.get(key);
		return doc ? (structuredClone(doc) as StoredDocument<T>) : undefined;
	}

	write<T>(key: string, schemaVersion: number, value: T): void {
		this.docs.set(key, {
			key,
			schemaVersion,
			value: structuredClone(value),
			updatedAt: this.now(),
		});
	}

	list(prefix = ""): string[] {
		return [...this.docs.keys()].filter((k) => k.startsWith(prefix)).sort();
	}

	remove(key: string): void {
		this.docs.delete(key);
	}

	transaction<R>(fn: () => R): R {
		const before = new Map(this.docs);
		try {
			return fn();
		} catch (error) {
			this.docs = before;
			throw error;
		}
	}

	close(): void {}
}
