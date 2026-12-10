/**
 * AES-256-GCM helpers for the credential store (ADR-014). Node.js built-ins only. A sealed value
 * is `iv (12 bytes) | tag (16 bytes) | ciphertext`, with associated data that binds it to where it
 * belongs (an entry key, or the wrapped data key's purpose), so a value copied to another entry
 * does not decrypt.
 */
import {
	createCipheriv,
	createDecipheriv,
	randomBytes,
	scrypt as scryptCb,
	type ScryptOptions,
} from "node:crypto";

const IV_BYTES = 12;
const TAG_BYTES = 16;
export const KEY_BYTES = 32;

export function seal(key: Buffer, plaintext: Buffer, aad: string): Buffer {
	const iv = randomBytes(IV_BYTES);
	const cipher = createCipheriv("aes-256-gcm", key, iv);
	cipher.setAAD(Buffer.from(aad, "utf8"));
	const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
	return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

/** Throws when the key, the associated data or the sealed bytes are wrong. */
export function open(key: Buffer, sealed: Buffer, aad: string): Buffer {
	if (sealed.length < IV_BYTES + TAG_BYTES)
		throw new Error("sealed value too short");
	const decipher = createDecipheriv(
		"aes-256-gcm",
		key,
		sealed.subarray(0, IV_BYTES),
	);
	decipher.setAAD(Buffer.from(aad, "utf8"));
	decipher.setAuthTag(sealed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
	return Buffer.concat([
		decipher.update(sealed.subarray(IV_BYTES + TAG_BYTES)),
		decipher.final(),
	]);
}

export function newKey(): Buffer {
	return randomBytes(KEY_BYTES);
}

/** scrypt parameters for backup passphrases (ADR-014). N = 2^15 needs about 32 MiB. */
export const SCRYPT = { N: 2 ** 15, r: 8, p: 1 } as const;

export function scrypt(
	passphrase: string,
	salt: Buffer,
	params: { N: number; r: number; p: number } = SCRYPT,
): Promise<Buffer> {
	const options: ScryptOptions = {
		...params,
		maxmem: 128 * params.N * params.r * 2,
	};
	return new Promise((resolve, reject) =>
		scryptCb(
			passphrase.normalize("NFC"),
			salt,
			KEY_BYTES,
			options,
			(error, key) => (error ? reject(error) : resolve(key)),
		),
	);
}
