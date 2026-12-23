/**
 * Writing config.jsonc (ADR-031 decision 7, admin remote design "Saving the file"):
 *
 * - The caller sends the revision (SHA-256 of the file) it edited; a file changed since is refused.
 * - The new file is written atomically with mode 0600, and the previous one is kept as
 *   `config.jsonc.<timestamp>.bak`; the newest 5 are kept.
 * - Hand-written comments are not kept (no JSONC editing library); the file starts with a comment
 *   saying the hub manages it. Values written by hand are still read.
 *
 * Validation is the caller's job (`validateHostConfig`), so nothing invalid reaches the disk.
 */
import { api, englishOf } from "./admin/errors";
import { createHash } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { writeFileAtomic } from "./fs-atomic";
import type { HistoryEntry } from "./admin/contract";

export const HISTORY_LIMIT = 5;

export const MANAGED_HEADER = `// Skyhold host configuration (JSONC). Managed by Skyhold: the admin remote writes this file.
// Hand edits still work, but comments are not kept when the hub saves it. Earlier versions are
// kept beside it as config.jsonc.<time>.bak. Never put secrets here: see the admin remote's
// Credentials page, or /etc/skyhold/secrets.env.
`;

export interface ConfigSnapshot {
	text: string;
	revision: string;
	exists: boolean;
	path: string;
}

export class ConfigConflictError extends Error {
	readonly code = "config-conflict";
	/** The same in the reader's language (ADR-043). */
	readonly says = api("configConflict");
	constructor() {
		super(englishOf(api("configConflict")));
	}
}

export const revisionOf = (text: string) =>
	createHash("sha256").update(text, "utf8").digest("hex");

export class ConfigFile {
	constructor(
		/** `config.jsonc` in the data directory. */
		readonly path: string,
		private readonly now: () => number = Date.now,
	) {}

	read(): ConfigSnapshot {
		const from = this.path;
		if (!existsSync(from))
			return {
				text: "",
				revision: revisionOf(""),
				exists: false,
				path: this.path,
			};
		const text = readFileSync(from, "utf8");
		return { text, revision: revisionOf(text), exists: true, path: from };
	}

	/** Render a configuration object as the managed file's text. */
	static render(config: unknown): string {
		return `${MANAGED_HEADER}${JSON.stringify(config, null, "\t")}\n`;
	}

	/** Replace the file, if it is still at `expectedRevision`. Returns the new revision. */
	write(text: string, expectedRevision: string): string {
		const current = this.read();
		if (current.revision !== expectedRevision) throw new ConfigConflictError();
		if (current.exists) this.keepBackup(current.path);
		writeFileAtomic(this.path, text, 0o600);
		chmodSync(this.path, 0o600);
		this.prune(HISTORY_LIMIT);
		return revisionOf(text);
	}

	history(): HistoryEntry[] {
		const dir = dirname(this.path);
		const prefix = `${basename(this.path)}.`;
		if (!existsSync(dir)) return [];
		return readdirSync(dir)
			.filter((f) => f.startsWith(prefix) && f.endsWith(".bak"))
			.map((name) => {
				const at = Number(name.slice(prefix.length, -".bak".length));
				return {
					name,
					at: Number.isFinite(at) ? at : 0,
					size: statSync(join(dir, name)).size,
				};
			})
			.sort((a, b) => b.at - a.at);
	}

	/** The text of one history entry, by its listed name only. */
	readHistory(name: string): string {
		if (!this.history().some((h) => h.name === name))
			throw new Error("No such configuration version");
		return readFileSync(join(dirname(this.path), name), "utf8");
	}

	/** Remove all but the newest `keep` history entries. Returns how many were removed. */
	prune(keep: number): number {
		const old = this.history().slice(keep);
		for (const h of old)
			rmSync(join(dirname(this.path), h.name), { force: true });
		return old.length;
	}

	private keepBackup(from: string): void {
		let at = this.now();
		// Two saves in the same millisecond must not overwrite a backup.
		while (existsSync(`${this.path}.${at}.bak`)) at++;
		copyFileSync(from, `${this.path}.${at}.bak`);
		chmodSync(`${this.path}.${at}.bak`, 0o600);
	}
}
