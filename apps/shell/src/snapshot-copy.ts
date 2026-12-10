import { Worker } from "node:worker_threads";

/**
 * A copier for `SqliteDocumentStore.snapshot` that copies `source` in a worker thread running
 * `entry` (the built snapshot worker), so the main thread is never held up by the copy.
 */
export function copyInWorker(
	entry: string,
	source: string,
): (dest: string) => Promise<void> {
	return (dest) =>
		new Promise<void>((resolve, reject) => {
			const worker = new Worker(entry, { workerData: { source, dest } });
			let answered = false;
			worker.once("message", (m: { ok: boolean; error?: string }) => {
				answered = true;
				if (m.ok) resolve();
				else reject(new Error(m.error ?? "The snapshot copy failed"));
			});
			worker.once("error", reject);
			worker.once("exit", (code) => {
				if (!answered)
					reject(new Error(`The snapshot worker stopped (exit ${code})`));
			});
		});
}
