// Copies the database for a snapshot (ADR-009) in a worker thread, with its own read-only
// connection, so the copy's disk writes and sync cannot hold up the main thread.
import Database from "better-sqlite3";
import { parentPort, workerData } from "node:worker_threads";

const { source, dest } = workerData as { source: string; dest: string };
try {
	const db = new Database(source, { readonly: true, fileMustExist: true });
	try {
		await db.backup(dest);
	} finally {
		db.close();
	}
	parentPort?.postMessage({ ok: true });
} catch (error) {
	parentPort?.postMessage({ ok: false, error: String(error) });
}
