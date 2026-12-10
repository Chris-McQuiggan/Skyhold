/**
 * Atomic file replacement: write a temporary file in the same directory, flush it to disk, then
 * rename it over the target, so a crash leaves either the old or the new file, never half of one.
 */
import {
	closeSync,
	fsyncSync,
	openSync,
	renameSync,
	rmSync,
	writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { randomBytes } from "node:crypto";

export function writeFileAtomic(
	path: string,
	data: string | Buffer,
	mode = 0o600,
): void {
	const tmp = join(
		dirname(path),
		`.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`,
	);
	const fd = openSync(tmp, "wx", mode);
	try {
		writeSync(fd, typeof data === "string" ? Buffer.from(data, "utf8") : data);
		fsyncSync(fd);
	} catch (error) {
		closeSync(fd);
		rmSync(tmp, { force: true });
		throw error;
	}
	closeSync(fd);
	try {
		renameSync(tmp, path);
	} catch (error) {
		rmSync(tmp, { force: true });
		throw error;
	}
	// Make the rename itself durable.
	try {
		const dir = openSync(dirname(path), "r");
		try {
			fsyncSync(dir);
		} finally {
			closeSync(dir);
		}
	} catch {
		// Some file systems do not allow opening a directory; the rename has still happened.
	}
}
