/**
 * A size-capped directory of files in a plugin instance's data directory, for image and data
 * caches (for example docs/plugins/mealie.md and immich.md, Privacy). Node.js only: imported as
 * `@skyhold/sdk/disk-cache`, never from the renderer. When it grows past its cap, the least recently
 * used files are removed. Failures are ignored: a cache is never required.
 */
import {
	mkdir,
	readdir,
	readFile,
	rm,
	stat,
	utimes,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";

const SAFE_NAME = /^[A-Za-z0-9._-]{1,200}$/;

export class DiskCache {
	private ready: Promise<void> | null = null;
	private writes = 0;

	constructor(
		private readonly dir: string,
		private readonly maxBytes: number,
	) {}

	private ensure(): Promise<void> {
		this.ready ??= mkdir(this.dir, { recursive: true }).then(
			() => undefined,
			() => undefined,
		);
		return this.ready;
	}

	async get(name: string): Promise<Uint8Array | null> {
		if (!SAFE_NAME.test(name)) return null;
		try {
			const path = join(this.dir, name);
			const bytes = await readFile(path);
			const now = new Date();
			void utimes(path, now, now).catch(() => {});
			return new Uint8Array(bytes);
		} catch {
			return null;
		}
	}

	async put(name: string, bytes: Uint8Array): Promise<void> {
		if (!SAFE_NAME.test(name) || bytes.byteLength > this.maxBytes / 4) return;
		await this.ensure();
		try {
			await writeFile(join(this.dir, name), bytes);
			if (++this.writes % 20 === 1) await this.trim();
		} catch {
			// not cached
		}
	}

	async delete(name: string): Promise<void> {
		if (!SAFE_NAME.test(name)) return;
		await rm(join(this.dir, name), { force: true }).catch(() => {});
	}

	/** Remove least recently used files until the directory fits its cap. */
	async trim(): Promise<void> {
		try {
			const files = await Promise.all(
				(await readdir(this.dir)).map(async (name) => {
					const s = await stat(join(this.dir, name));
					return { name, size: s.size, used: s.mtimeMs };
				}),
			);
			let total = files.reduce((n, f) => n + f.size, 0);
			for (const f of files.sort((a, b) => a.used - b.used)) {
				if (total <= this.maxBytes) break;
				await rm(join(this.dir, f.name), { force: true });
				total -= f.size;
			}
		} catch {
			// best effort
		}
	}
}
