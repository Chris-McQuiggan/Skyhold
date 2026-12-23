/**
 * Credentials in a backup (ADR-014): decrypted from the store and re-encrypted under a key derived
 * from the backup passphrase (scrypt with a random salt, then AES-256-GCM), so a backup restores
 * onto new hardware whose device-bound key differs. Without a passphrase a backup holds no
 * credentials. The passphrase is never stored.
 */
import { ExplainedError } from "@skyhold/core";
import { said, type Said } from "../admin/errors";
import { randomBytes } from "node:crypto";
import { isObject } from "../json";
import { open, scrypt, SCRYPT, seal } from "./crypto";

export interface SealedCredentials {
	kdf: "scrypt";
	N: number;
	r: number;
	p: number;
	salt: string;
	data: string;
}

const AAD = "skyhold-backup-credentials-v1";
/** Bounds on scrypt parameters read from a file, so a crafted backup cannot exhaust memory. */
const MAX_N = 2 ** 20;

export class WrongPassphraseError extends Error {
	readonly code = "wrong-passphrase";
	constructor() {
		super("The backup passphrase is not right");
		this.name = "WrongPassphraseError";
	}
}

export function checkPassphrase(passphrase: string): Said | null {
	if (typeof passphrase !== "string" || passphrase.length < 8)
		return said("backup.passphraseShort", { count: 8 });
	if (passphrase.length > 256)
		return said("backup.passphraseLong", { count: 256 });
	return null;
}

export async function sealCredentials(
	entries: Record<string, unknown>,
	passphrase: string,
): Promise<SealedCredentials> {
	const problem = checkPassphrase(passphrase);
	if (problem) throw new ExplainedError(problem.says, problem.text);
	const salt = randomBytes(16);
	const key = await scrypt(passphrase, salt);
	return {
		kdf: "scrypt",
		...SCRYPT,
		salt: salt.toString("base64"),
		data: seal(key, Buffer.from(JSON.stringify(entries), "utf8"), AAD).toString(
			"base64",
		),
	};
}

const isIntegerIn = (v: unknown, min: number, max: number): v is number =>
	Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

/** Whether a sealed section read from a file is one this hub opens, at a cost it can afford. */
function isSealed(v: unknown): v is SealedCredentials {
	if (!isObject(v)) return false;
	const { kdf, N, r, p, salt, data } = v;
	return (
		kdf === "scrypt" &&
		isIntegerIn(N, 2 ** 14, MAX_N) &&
		(N & (N - 1)) === 0 &&
		isIntegerIn(r, 1, 16) &&
		isIntegerIn(p, 1, 4) &&
		typeof salt === "string" &&
		typeof data === "string"
	);
}

/** The sealed credentials of a backup, as read from its file. */
export async function openCredentials(
	sealed: unknown,
	passphrase: string,
): Promise<Record<string, unknown>> {
	if (!isSealed(sealed))
		throw new Error("The backup's credential section is not valid");
	const key = await scrypt(passphrase, Buffer.from(sealed.salt, "base64"), {
		N: sealed.N,
		r: sealed.r,
		p: sealed.p,
	});
	let plain: Buffer;
	try {
		plain = open(key, Buffer.from(sealed.data, "base64"), AAD);
	} catch {
		throw new WrongPassphraseError();
	}
	const value: unknown = JSON.parse(plain.toString("utf8"));
	if (!isObject(value))
		throw new Error("The backup's credential section is not valid");
	return value;
}
