/**
 * SQLite document store through better-sqlite3 (ADR-009). Imported separately
 * (`@skyhold/core/store/sqlite`) so the rest of the core and its tests do not load the native
 * module.
 */

import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
} from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import type { DocumentStore, StoredDocument } from "./document-store";

/** Database-level schema version (SQLite `user_version`). */
const DB_VERSION = 1;

const MIGRATIONS: Record<number, string> = {
	1: `
		CREATE TABLE documents (
			key TEXT PRIMARY KEY,
			schema_version INTEGER NOT NULL,
			json TEXT NOT NULL,
			updated_at INTEGER NOT NULL
		);
		CREATE TABLE plugin_kv (
			instance_id TEXT NOT NULL,
			key TEXT NOT NULL,
			value TEXT NOT NULL,
			PRIMARY KEY (instance_id, key)
		);
	`,
};

/** Daily rotating snapshots (ADR-009): `skyhold-<epoch ms>.db`, the newest 7 kept. */
export const SNAPSHOT_KEEP = 7;
export const SNAPSHOT_INTERVAL_MS = 24 * 60 * 60_000;
const SNAPSHOT_NAME = /^skyhold-(\d+)\.db$/;

export interface Snapshot {
	path: string;
	at: number;
	bytes: number;
}

/** Snapshots in a directory, newest first. */
export function listSnapshots(dir: string): Snapshot[] {
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.map((name) => ({ name, m: SNAPSHOT_NAME.exec(name) }))
		.filter((x): x is { name: string; m: RegExpExecArray } => !!x.m)
		.map(({ name, m }) => ({
			path: join(dir, name),
			at: Number(m[1]),
			bytes: statSync(join(dir, name)).size,
		}))
		.sort((a, b) => b.at - a.at);
}

function healthyFile(path: string): boolean {
	let db: Database.Database | null = null;
	try {
		db = new Database(path, { readonly: true, fileMustExist: true });
		const rows = db.pragma("quick_check") as Array<{ quick_check: string }>;
		return rows.length === 1 && rows[0]!.quick_check === "ok";
	} catch {
		return false;
	} finally {
		db?.close();
	}
}

export interface SqliteStoreResult {
	store: SqliteDocumentStore;
	/** Set when the store had to be recovered or opened read-only; raise as a health notice. */
	notice?: string;
}

export class SqliteDocumentStore implements DocumentStore {
	readonly readOnly: boolean;

	private constructor(
		private readonly db: Database.Database,
		readOnly: boolean,
		private readonly now: () => number,
	) {
		this.readOnly = readOnly;
	}

	/**
	 * Open (creating if needed) the database. A damaged file is kept aside as
	 * `<name>.corrupt-<timestamp>`, and the newest healthy snapshot in `snapshotDir` takes its
	 * place (ADR-009); without one a fresh database is started. A database from a newer app version
	 * is opened read-only.
	 */
	static open(
		path: string,
		now: () => number = Date.now,
		snapshotDir?: string,
	): SqliteStoreResult {
		let notice: string | undefined;
		let db = new Database(path);
		if (path !== ":memory:" && !SqliteDocumentStore.healthy(db)) {
			db.close();
			const aside = `${path}.corrupt-${now()}`;
			renameSync(path, aside);
			for (const suffix of ["-wal", "-shm"])
				if (existsSync(path + suffix))
					renameSync(path + suffix, aside + suffix);
			notice = `The settings database was damaged and has been kept aside as ${aside}`;
			const snapshot = snapshotDir
				? listSnapshots(snapshotDir).find((x) => healthyFile(x.path))
				: undefined;
			if (snapshot) {
				copyFileSync(snapshot.path, path);
				notice = `The settings database was damaged and has been kept aside as ${aside}. The snapshot from ${new Date(snapshot.at).toISOString()} was restored`;
			}
			db = new Database(path);
		}
		db.pragma("journal_mode = WAL");
		db.pragma("synchronous = FULL");
		const version = db.pragma("user_version", { simple: true }) as number;
		if (version > DB_VERSION) {
			db.close();
			const ro = new Database(path, { readonly: true });
			return {
				store: new SqliteDocumentStore(ro, true, now),
				notice:
					"The settings database is from a newer version of Skyhold and was opened read-only",
			};
		}
		db.transaction(() => {
			for (let v = version + 1; v <= DB_VERSION; v++) db.exec(MIGRATIONS[v]!);
			db.pragma(`user_version = ${DB_VERSION}`);
		})();
		const result: SqliteStoreResult = {
			store: new SqliteDocumentStore(db, false, now),
		};
		if (notice) result.notice = notice;
		return result;
	}

	private static healthy(db: Database.Database): boolean {
		try {
			const rows = db.pragma("quick_check") as Array<{ quick_check: string }>;
			return rows.length === 1 && rows[0]!.quick_check === "ok";
		} catch {
			return false;
		}
	}

	read<T>(key: string): StoredDocument<T> | undefined {
		const row = this.db
			.prepare(
				"SELECT key, schema_version, json, updated_at FROM documents WHERE key = ?",
			)
			.get(key) as
			| {
					key: string;
					schema_version: number;
					json: string;
					updated_at: number;
			  }
			| undefined;
		if (!row) return undefined;
		return {
			key: row.key,
			schemaVersion: row.schema_version,
			value: JSON.parse(row.json) as T,
			updatedAt: row.updated_at,
		};
	}

	write<T>(key: string, schemaVersion: number, value: T): void {
		if (this.readOnly) throw new Error("The store is read-only");
		this.db
			.prepare(
				`INSERT INTO documents (key, schema_version, json, updated_at) VALUES (?, ?, ?, ?)
				 ON CONFLICT(key) DO UPDATE SET schema_version = excluded.schema_version, json = excluded.json, updated_at = excluded.updated_at`,
			)
			.run(key, schemaVersion, JSON.stringify(value), this.now());
	}

	list(prefix = ""): string[] {
		const rows = this.db
			.prepare(
				"SELECT key FROM documents WHERE substr(key, 1, ?) = ? ORDER BY key",
			)
			.all(prefix.length, prefix) as Array<{ key: string }>;
		return rows.map((r) => r.key);
	}

	remove(key: string): void {
		if (this.readOnly) throw new Error("The store is read-only");
		this.db.prepare("DELETE FROM documents WHERE key = ?").run(key);
	}

	transaction<R>(fn: () => R): R {
		return this.db.transaction(fn)();
	}

	/**
	 * Take a snapshot with SQLite's online backup API if the newest is older than a day (or
	 * `force`), and keep the newest seven. Returns the new snapshot's path, or null. `copy`
	 * makes the copy instead of this connection: the shell does it in a worker thread, so the
	 * copy's disk writes cannot hold up the main thread.
	 */
	async snapshot(
		dir: string,
		force = false,
		copy: (dest: string) => Promise<unknown> = (dest) => this.db.backup(dest),
	): Promise<string | null> {
		const at = this.now();
		const newest = listSnapshots(dir)[0];
		if (!force && newest && at - newest.at < SNAPSHOT_INTERVAL_MS) return null;
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const path = join(dir, `skyhold-${at}.db`);
		try {
			await copy(path);
		} catch (error) {
			rmSync(path, { force: true });
			throw error;
		}
		for (const old of listSnapshots(dir).slice(SNAPSHOT_KEEP))
			rmSync(old.path, { force: true });
		return path;
	}

	/** Rebuild the database file to reclaim free pages (admin remote storage housekeeping). */
	compact(): void {
		this.db.exec("VACUUM");
	}

	/** A consistent copy of the database, for backups and safety copies. */
	async backupTo(path: string): Promise<void> {
		await this.db.backup(path);
	}

	close(): void {
		this.db.close();
	}
}
