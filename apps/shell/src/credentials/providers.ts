/**
 * Key providers that wrap the credential store's data key (ADR-014), in order of preference:
 *
 * 1. `systemd`: a 256-bit wrapping key that systemd decrypts at service start from
 *    `/etc/credstore.encrypted/skyhold.credkey` (`LoadCredentialEncrypted=skyhold.credkey`)
 *    and places in `$CREDENTIALS_DIRECTORY`. Sealed to the TPM2 and host key, or the host key.
 * 2. `keyring`: Electron `safeStorage`, only with a real keyring backend (never `basic_text`).
 *
 * Without either, the store falls back to acknowledged plaintext.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { open, seal } from "./crypto";
import type { ProviderId } from "../admin/contract";

export interface KeyProvider {
	readonly id: ProviderId;
	wrap(dataKey: Buffer): Promise<Buffer>;
	unwrap(wrapped: Buffer): Promise<Buffer>;
}

export const CREDKEY_NAME = "skyhold.credkey";
const WRAP_AAD = "skyhold-credentials-data-key-v1";

/**
 * The systemd provider, when `$CREDENTIALS_DIRECTORY/skyhold.credkey` is readable. The file
 * holds at least 32 random bytes (the installer writes 32 from /dev/urandom); the wrapping key is
 * their SHA-256, so any length of random content works.
 */
export function systemdProvider(
	env: NodeJS.ProcessEnv = process.env,
): KeyProvider | null {
	const dir = env.CREDENTIALS_DIRECTORY;
	if (!dir) return null;
	let material: Buffer;
	try {
		material = readFileSync(join(dir, CREDKEY_NAME));
	} catch {
		return null;
	}
	if (material.length < 32) return null;
	const kek = createHash("sha256").update(material).digest();
	material.fill(0);
	return {
		id: "systemd",
		wrap: async (dataKey) => seal(kek, dataKey, WRAP_AAD),
		unwrap: async (wrapped) => open(kek, wrapped, WRAP_AAD),
	};
}

/** The part of Electron's `safeStorage` the keyring provider uses. */
export interface SafeStorageLike {
	getSelectedStorageBackend(): string;
	isAsyncEncryptionAvailable(): Promise<boolean>;
	encryptStringAsync(plainText: string): Promise<Buffer>;
	decryptStringAsync(encrypted: Buffer): Promise<{ result: string }>;
}

const REAL_KEYRINGS = new Set([
	"gnome_libsecret",
	"kwallet",
	"kwallet5",
	"kwallet6",
]);

/** The keyring provider, only for a real keyring backend (ADR-014). Call after app ready. */
export async function keyringProvider(
	safeStorage: SafeStorageLike,
): Promise<KeyProvider | null> {
	if (!REAL_KEYRINGS.has(safeStorage.getSelectedStorageBackend())) return null;
	if (!(await safeStorage.isAsyncEncryptionAvailable())) return null;
	return {
		id: "keyring",
		wrap: (dataKey) =>
			safeStorage.encryptStringAsync(dataKey.toString("base64")),
		unwrap: async (wrapped) => {
			const key = Buffer.from(
				(await safeStorage.decryptStringAsync(wrapped)).result,
				"base64",
			);
			if (key.length !== 32)
				throw new Error("unwrapped key has the wrong size");
			return key;
		},
	};
}

/** The first available provider, or null for acknowledged plaintext. */
export async function selectProvider(
	safeStorage: SafeStorageLike | null,
	env: NodeJS.ProcessEnv = process.env,
): Promise<KeyProvider | null> {
	return (
		systemdProvider(env) ??
		(safeStorage ? await keyringProvider(safeStorage) : null)
	);
}
