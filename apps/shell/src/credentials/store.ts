/**
 * The credential store (ADR-014, design 5.2). One file in the app data directory:
 *
 * - `credentials.bin` (0600): JSON with the data key wrapped by a key provider, and each entry
 *   sealed with AES-256-GCM under that data key, a fresh nonce per write and the entry key as
 *   associated data.
 * - `credentials.json` (0600): plaintext entries, used only when no key provider exists and the
 *   administrator has acknowledged it (in the GUI or with `credentials.allowPlaintext`).
 *
 * Entries are keyed by scope and name: `plugin:<instanceId>` for plugin instances, `hub:<area>`
 * for the hub's own secrets (`hub:mqtt` / `password`). Values never leave this module except
 * through `get`/`scope`, for the hub to pass to an instance's `hello` or the MQTT client. They
 * are never logged and never appear in errors or status.
 *
 * When a provider becomes available, plaintext entries are encrypted, read back, and only then is
 * `credentials.json` deleted. When the provider changes so the data key cannot be unwrapped, the
 * old file is kept aside (never deleted) and the store starts empty, with the reason in `status`.
 */
import {
	chmodSync,
	existsSync,
	readFileSync,
	renameSync,
	rmSync,
} from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../fs-atomic";
import { isObject } from "../json";
import { newKey, open, seal } from "./crypto";
import type {
	CredentialMode,
	CredentialStatus,
	ProviderId,
} from "../admin/contract";
import type { KeyProvider } from "./providers";

export const ENCRYPTED_FILE = "credentials.bin";
export const PLAINTEXT_FILE = "credentials.json";

export interface StoredCredentialInfo {
	scope: string;
	name: string;
	updatedAt: number;
}

export class CredentialError extends Error {
	constructor(
		readonly code:
			| "plaintext-not-acknowledged"
			| "unavailable"
			| "invalid-key"
			| "invalid-value",
		message: string,
	) {
		super(message);
		this.name = "CredentialError";
	}
}

const SCOPE = /^(plugin:[a-z0-9][a-z0-9-]{0,63}|hub:[a-z][a-z0-9-]{0,31})$/;
const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
/** Largest value accepted, so a mistaken paste of a file does not land in the store. */
export const MAX_VALUE_BYTES = 16 * 1024;

interface EncryptedFile {
	format: "skyhold-credentials";
	version: 1;
	provider: ProviderId;
	key: string;
	entries: Record<string, { v: string; at: number }>;
}

/** A store file as read: each entry is checked when it is opened. */
type ReadEncryptedFile = Omit<EncryptedFile, "provider" | "entries"> & {
	provider: unknown;
	entries: Record<string, unknown>;
};

/** The store file in `text`, or null when it is not one. */
function parseEncrypted(text: string): ReadEncryptedFile | null {
	const file: unknown = JSON.parse(text);
	return isObject(file) &&
		file.format === "skyhold-credentials" &&
		file.version === 1 &&
		typeof file.key === "string" &&
		isObject(file.entries)
		? (file as ReadEncryptedFile)
		: null;
}

interface PlaintextFile {
	format: "skyhold-credentials-plaintext";
	version: 1;
	entries: Record<string, { value: string; at: number }>;
}

interface Entry {
	value: string;
	at: number;
}

export interface CredentialStoreOptions {
	dir: string;
	provider: KeyProvider | null;
	/** `credentials.allowPlaintext` in config.jsonc, which counts as the acknowledgement. */
	allowPlaintext?: boolean;
	/** Whether the administrator acknowledged plaintext storage before, and how to record it. */
	acknowledgement?: { given: () => boolean; record: () => void };
	now?: () => number;
	warn?: (message: string, data?: Record<string, unknown>) => void;
}

/** Decrypt a store file for verification; null if any part fails. */
async function readEncrypted(
	path: string,
	provider: KeyProvider,
): Promise<Map<string, string> | null> {
	try {
		const file = parseEncrypted(readFileSync(path, "utf8"));
		if (file?.provider !== provider.id) return null;
		const key = await provider.unwrap(Buffer.from(file.key, "base64"));
		const out = new Map<string, string>();
		for (const [k, e] of Object.entries(file.entries)) {
			if (!isObject(e) || typeof e.v !== "string") return null;
			out.set(k, open(key, Buffer.from(e.v, "base64"), k).toString("utf8"));
		}
		return out;
	} catch {
		return null;
	}
}

const keyOf = (scope: string, name: string) => `${scope}/${name}`;

function checkKey(scope: string, name: string): void {
	if (!SCOPE.test(scope) || !NAME.test(name))
		throw new CredentialError(
			"invalid-key",
			"That is not a valid credential name",
		);
}

export class CredentialStore {
	private entries = new Map<string, Entry>();
	private dataKey: Buffer | null = null;
	private wrappedKey: string | null = null;
	private mode: CredentialMode = "unacknowledged";
	private problem: string | undefined;
	private notice: string | undefined;
	private readonly listeners = new Set<() => void>();
	private readonly now: () => number;
	private readonly warn: NonNullable<CredentialStoreOptions["warn"]>;

	private constructor(private readonly o: CredentialStoreOptions) {
		this.now = o.now ?? Date.now;
		this.warn = o.warn ?? (() => {});
	}

	static async open(options: CredentialStoreOptions): Promise<CredentialStore> {
		const store = new CredentialStore(options);
		await store.load();
		return store;
	}

	private get encryptedPath() {
		return join(this.o.dir, ENCRYPTED_FILE);
	}

	private get plaintextPath() {
		return join(this.o.dir, PLAINTEXT_FILE);
	}

	private acknowledged(): boolean {
		return (
			this.o.allowPlaintext === true || this.o.acknowledgement?.given() === true
		);
	}

	private async load(): Promise<void> {
		const provider = this.o.provider;
		const hasEncrypted = existsSync(this.encryptedPath);
		const hasPlaintext = existsSync(this.plaintextPath);

		if (hasEncrypted) {
			if (!provider) {
				// The key may come back (a locked keyring, a missing systemd credential). Never fall
				// back to plaintext silently while an encrypted store exists.
				this.mode = "unavailable";
				this.problem =
					"Stored credentials are encrypted, but the key to read them is not available";
				this.warn("Credential store key provider is missing");
				return;
			}
			await this.loadEncrypted(provider);
		} else if (provider) {
			this.mode = "encrypted";
		}

		if (hasPlaintext) {
			const plain = this.readPlaintext();
			if (provider && this.mode === "encrypted") {
				await this.upgrade(plain);
			} else {
				for (const [k, e] of plain) this.entries.set(k, e);
				this.mode = "plaintext";
			}
		} else if (!provider) {
			this.mode = this.acknowledged() ? "plaintext" : "unacknowledged";
		}
		if (this.mode === "plaintext")
			this.warn(
				"Credentials are stored unencrypted: no systemd credential or desktop keyring is available",
			);
	}

	private async loadEncrypted(provider: KeyProvider): Promise<void> {
		let file: ReadEncryptedFile | null;
		try {
			file = parseEncrypted(readFileSync(this.encryptedPath, "utf8"));
		} catch {
			file = null;
		}
		if (!file) {
			this.setAside(
				"The credential file could not be read. It was kept aside; enter the credentials again or restore a backup",
			);
			return;
		}
		if (file.provider !== provider.id) {
			this.setAside(
				"The key store changed, so stored credentials could not be read. The old file was kept aside; enter the credentials again or restore a backup",
			);
			return;
		}
		let dataKey: Buffer;
		try {
			dataKey = await provider.unwrap(Buffer.from(file.key, "base64"));
		} catch {
			this.setAside(
				"The key for stored credentials no longer matches this device. The old file was kept aside; enter the credentials again or restore a backup",
			);
			return;
		}
		this.dataKey = dataKey;
		this.wrappedKey = file.key;
		this.mode = "encrypted";
		let damaged = 0;
		for (const [k, e] of Object.entries(file.entries)) {
			try {
				if (!isObject(e) || typeof e.v !== "string")
					throw new Error("damaged entry");
				const value = open(dataKey, Buffer.from(e.v, "base64"), k).toString(
					"utf8",
				);
				this.entries.set(k, { value, at: Number(e.at) || 0 });
			} catch {
				damaged++;
			}
		}
		if (damaged) {
			this.problem = `${damaged} stored credential(s) could not be read and must be entered again`;
			this.warn("Stored credentials could not be decrypted", { damaged });
		}
	}

	/** Keep an unreadable store aside and start empty. Never deletes it. */
	private setAside(reason: string): void {
		const aside = `${this.encryptedPath}.${this.now()}.unreadable`;
		try {
			renameSync(this.encryptedPath, aside);
		} catch {
			// If it cannot be moved, refuse to write over it.
			this.mode = "unavailable";
			this.problem = reason;
			return;
		}
		this.mode = "encrypted";
		this.problem = reason;
		this.warn("Credential store kept aside", { file: aside });
	}

	private readPlaintext(): Map<string, Entry> {
		const out = new Map<string, Entry>();
		try {
			const file: unknown = JSON.parse(
				readFileSync(this.plaintextPath, "utf8"),
			);
			if (!isObject(file)) throw new Error("not a credential file");
			if (isObject(file.entries))
				for (const [k, e] of Object.entries(file.entries))
					if (isObject(e) && typeof e.value === "string")
						out.set(k, { value: e.value, at: Number(e.at) || 0 });
		} catch {
			this.problem = "The unencrypted credential file could not be read";
			this.warn("Plaintext credential file could not be read");
		}
		return out;
	}

	/** Encrypt plaintext entries, verify the result reads back, then delete the plaintext file. */
	private async upgrade(plain: Map<string, Entry>): Promise<void> {
		for (const [k, e] of plain) {
			const existing = this.entries.get(k);
			if (!existing || existing.at < e.at) this.entries.set(k, e);
		}
		await this.writeEncrypted();
		const check = await readEncrypted(this.encryptedPath, this.o.provider!);
		const verified =
			check !== null &&
			[...this.entries].every(([k, e]) => check.get(k) === e.value);
		if (!verified) {
			this.problem =
				"Moving credentials to encrypted storage could not be verified; the unencrypted file was kept";
			this.warn("Credential upgrade could not be verified");
			return;
		}
		rmSync(this.plaintextPath, { force: true });
		this.notice =
			"Credentials that were stored unencrypted are now encrypted. Flash storage may keep old copies, so consider replacing those tokens";
		this.warn(
			"Plaintext credentials moved to encrypted storage; consider rotating them",
		);
	}

	private async writeEncrypted(): Promise<void> {
		const provider = this.o.provider!;
		if (!this.dataKey) {
			this.dataKey = newKey();
			this.wrappedKey = (await provider.wrap(this.dataKey)).toString("base64");
		}
		const file: EncryptedFile = {
			format: "skyhold-credentials",
			version: 1,
			provider: provider.id,
			key: this.wrappedKey!,
			entries: Object.fromEntries(
				[...this.entries].map(([k, e]) => [
					k,
					{
						v: seal(this.dataKey!, Buffer.from(e.value, "utf8"), k).toString(
							"base64",
						),
						at: e.at,
					},
				]),
			),
		};
		writeFileAtomic(this.encryptedPath, JSON.stringify(file));
		chmodSync(this.encryptedPath, 0o600);
	}

	private writePlaintext(): void {
		const file: PlaintextFile = {
			format: "skyhold-credentials-plaintext",
			version: 1,
			entries: Object.fromEntries(
				[...this.entries].map(([k, e]) => [k, { value: e.value, at: e.at }]),
			),
		};
		writeFileAtomic(this.plaintextPath, JSON.stringify(file, null, "\t"));
		chmodSync(this.plaintextPath, 0o600);
	}

	private async persist(): Promise<void> {
		if (this.mode === "encrypted") await this.writeEncrypted();
		else if (this.mode === "plaintext") this.writePlaintext();
	}

	private writable(): void {
		if (this.mode === "unavailable")
			throw new CredentialError(
				"unavailable",
				this.problem ?? "The credential store is not available",
			);
		if (this.mode === "unacknowledged")
			throw new CredentialError(
				"plaintext-not-acknowledged",
				"No key store is available, so credentials would be stored unencrypted. Acknowledge this first",
			);
	}

	get(scope: string, name: string): string | undefined {
		return this.entries.get(keyOf(scope, name))?.value;
	}

	/** Every credential of one scope, for an instance's `hello`. */
	scope(scope: string): Record<string, string> {
		const prefix = `${scope}/`;
		const out: Record<string, string> = {};
		for (const [k, e] of this.entries)
			if (k.startsWith(prefix)) out[k.slice(prefix.length)] = e.value;
		return out;
	}

	/** What is stored and when it changed, never the values. */
	list(): StoredCredentialInfo[] {
		return [...this.entries]
			.map(([k, e]) => {
				const i = k.indexOf("/");
				return { scope: k.slice(0, i), name: k.slice(i + 1), updatedAt: e.at };
			})
			.sort((a, b) =>
				a.scope === b.scope
					? a.name.localeCompare(b.name)
					: a.scope.localeCompare(b.scope),
			);
	}

	async set(scope: string, name: string, value: string): Promise<void> {
		checkKey(scope, name);
		if (
			typeof value !== "string" ||
			value.length === 0 ||
			Buffer.byteLength(value, "utf8") > MAX_VALUE_BYTES
		)
			throw new CredentialError(
				"invalid-value",
				"A credential must be between 1 byte and 16 KB",
			);
		this.writable();
		const key = keyOf(scope, name);
		const previous = this.entries.get(key);
		this.entries.set(key, { value, at: this.now() });
		try {
			await this.persist();
		} catch (error) {
			if (previous) this.entries.set(key, previous);
			else this.entries.delete(key);
			throw error;
		}
		this.emit();
	}

	async clear(scope: string, name: string): Promise<boolean> {
		checkKey(scope, name);
		const key = keyOf(scope, name);
		const previous = this.entries.get(key);
		if (!previous) return false;
		this.writable();
		this.entries.delete(key);
		try {
			await this.persist();
		} catch (error) {
			this.entries.set(key, previous);
			throw error;
		}
		this.emit();
		return true;
	}

	/** Remove every entry of a scope, for example when a plugin instance is removed. */
	async clearScope(scope: string): Promise<number> {
		const prefix = `${scope}/`;
		const keys = [...this.entries.keys()].filter((k) => k.startsWith(prefix));
		if (!keys.length) return 0;
		this.writable();
		const before = new Map(this.entries);
		for (const k of keys) this.entries.delete(k);
		try {
			await this.persist();
		} catch (error) {
			this.entries = before;
			throw error;
		}
		this.emit();
		return keys.length;
	}

	/** The administrator accepts unencrypted storage (ADR-014). No effect with a key provider. */
	acknowledgePlaintext(): void {
		if (this.mode !== "unacknowledged") return;
		this.o.acknowledgement?.record();
		this.mode = "plaintext";
		this.warn("Unencrypted credential storage acknowledged");
		this.emit();
	}

	/** Replace every entry (backup restore). Re-wraps under this device's provider. */
	async replaceAll(entries: Record<string, Entry>): Promise<void> {
		this.writable();
		for (const k of Object.keys(entries)) {
			const i = k.indexOf("/");
			checkKey(k.slice(0, i), k.slice(i + 1));
		}
		const before = this.entries;
		this.entries = new Map(Object.entries(entries));
		try {
			await this.persist();
		} catch (error) {
			this.entries = before;
			throw error;
		}
		this.emit();
	}

	/** Every entry with its value, for a passphrase-encrypted backup only. */
	exportEntries(): Record<string, Entry> {
		return Object.fromEntries([...this.entries].map(([k, e]) => [k, { ...e }]));
	}

	status(): CredentialStatus {
		const status: CredentialStatus = {
			mode: this.mode,
			provider: this.mode === "encrypted" ? this.o.provider!.id : null,
			count: this.entries.size,
		};
		if (this.problem) status.problem = this.problem;
		if (this.notice) status.notice = this.notice;
		return status;
	}

	onChange(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private emit(): void {
		// A successful write after a provider change or damage means the new store is in use.
		if (this.mode === "encrypted" || this.mode === "plaintext")
			this.problem = undefined;
		for (const l of this.listeners) l();
	}
}
