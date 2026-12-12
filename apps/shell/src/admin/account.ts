/**
 * The admin account (ADR-031, admin remote design "Account and sign-in"): one administrator,
 * named by `admin.username`. There is no default password. Until a password has been set, the
 * only way in is the initial password from the environment variable named by
 * `admin.initialPasswordFromEnv` (in root-only secrets.env); a session signed in with it can only
 * change it. After the first change only a salted PBKDF2-SHA-256 hash (600 000 iterations) is
 * kept, in the versioned `admin` database document, and the variable is ignored.
 */
import { timingSafeEqual } from "node:crypto";
import type { DocumentStore } from "@skyhold/core";
import { AdminError } from "./errors";

export interface AdminAccountDocument {
	salt: string;
	hash: string;
	iterations: number;
	changedAt: number;
}

export const ADMIN_DOC = "admin";
export const PASSWORD_ITERATIONS = 600_000;
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 256;

const b64 = (bytes: ArrayBuffer | Uint8Array) =>
	Buffer.from(
		bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes),
	).toString("base64");

async function derive(
	password: string,
	salt: Uint8Array,
	iterations: number,
): Promise<Buffer> {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(password.normalize("NFC")),
		"PBKDF2",
		false,
		["deriveBits"],
	);
	return Buffer.from(
		await crypto.subtle.deriveBits(
			{
				name: "PBKDF2",
				hash: "SHA-256",
				salt: salt as Uint8Array<ArrayBuffer>,
				iterations,
			},
			key,
			256,
		),
	);
}

/**
 * Constant-time comparison of two strings of any length. Both are padded to the longer length
 * so `timingSafeEqual` can compare them; only that length shows in the timing.
 */
export function sameSecret(a: string, b: string): boolean {
	const ba = Buffer.from(a.normalize("NFC"));
	const bb = Buffer.from(b.normalize("NFC"));
	const length = Math.max(ba.length, bb.length, 1);
	const pa = Buffer.alloc(length);
	const pb = Buffer.alloc(length);
	ba.copy(pa);
	bb.copy(pb);
	return timingSafeEqual(pa, pb) && ba.length === bb.length;
}

/** Why a new password is refused, or null (NIST SP 800-63B: length only, no composition rules). */
export function passwordProblem(
	next: string,
	username: string,
	initial?: string,
): string | null {
	const n = [...next.normalize("NFC")].length;
	if (n < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters`;
	if (n > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters`;
	if (next.normalize("NFC") === username.normalize("NFC"))
		return "The password must differ from the username";
	if (initial && sameSecret(next, initial))
		return "The password must differ from the initial password";
	return null;
}

export type VerifyResult = "ok" | "initial" | "wrong" | "no-password";

export class AdminAccount {
	private doc: AdminAccountDocument | null;

	constructor(
		private readonly documents: DocumentStore,
		/** The initial password from the environment, if the variable is set. */
		private readonly initialPassword: () => string | undefined,
		private readonly options: { iterations?: number; now?: () => number } = {},
	) {
		this.doc = this.load();
	}

	private load(): AdminAccountDocument | null {
		const v = this.documents.read<AdminAccountDocument>(ADMIN_DOC)?.value;
		return v && typeof v.hash === "string" && typeof v.salt === "string"
			? v
			: null;
	}

	/** A password has been set (after the first sign-in). */
	get hasPassword(): boolean {
		return this.doc !== null;
	}

	/** Someone can sign in: a stored password, or an initial password in the environment. */
	get canSignIn(): boolean {
		return this.doc !== null || !!this.initialPassword();
	}

	/** The initial password is still in the environment after it was changed (Overview note). */
	get initialStillSet(): boolean {
		return this.doc !== null && !!this.initialPassword();
	}

	get changedAt(): number | null {
		return this.doc?.changedAt ?? null;
	}

	async verify(password: string): Promise<VerifyResult> {
		if (typeof password !== "string" || password.length > PASSWORD_MAX * 4)
			return "wrong";
		if (this.doc) {
			const hash = await derive(
				password,
				Buffer.from(this.doc.salt, "base64"),
				this.doc.iterations,
			);
			const stored = Buffer.from(this.doc.hash, "base64");
			return stored.length === hash.length && timingSafeEqual(stored, hash)
				? "ok"
				: "wrong";
		}
		const initial = this.initialPassword();
		if (!initial) return "no-password";
		return sameSecret(password, initial) ? "initial" : "wrong";
	}

	/** Set a new password; the caller has checked the current one. */
	async setPassword(next: string, username: string): Promise<void> {
		const problem = passwordProblem(next, username, this.initialPassword());
		if (problem) throw new AdminError("weak-password", problem, 400);
		const iterations = this.options.iterations ?? PASSWORD_ITERATIONS;
		const salt = crypto.getRandomValues(new Uint8Array(16));
		const doc: AdminAccountDocument = {
			salt: b64(salt),
			hash: b64(await derive(next, salt, iterations)),
			iterations,
			changedAt: (this.options.now ?? Date.now)(),
		};
		this.documents.write(ADMIN_DOC, 1, doc);
		this.doc = doc;
	}

	/** `SKYHOLD_RESET_ADMIN=1` at start: back to the first-sign-in state. */
	reset(): void {
		this.documents.remove(ADMIN_DOC);
		this.doc = null;
	}

	/** The stored hash, only for a passphrase-encrypted backup. */
	exportDocument(): AdminAccountDocument | null {
		return this.doc ? { ...this.doc } : null;
	}
}
