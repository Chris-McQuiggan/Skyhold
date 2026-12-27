/**
 * Admin sessions (admin remote design "Sessions"): a random 256-bit token, which only the browser
 * keeps; here a session is known by the token's SHA-256. Sessions are in memory, so a restart signs
 * everyone out, except across an install or rollback of Skyhold (ADR-045): then `hold` hands them
 * to the next start, once and for a short time, without their password window. Idle expiry (`admin.sessionIdleMinutes`, default 30) and an
 * absolute limit of 12 hours. Re-auth opens a 5-minute window for operations that need it.
 */
import { createHash, randomBytes } from "node:crypto";
import type { DocumentStore } from "@skyhold/core";
import type { SessionInfo } from "./contract";

export interface AdminSession {
	/** The SHA-256 of the token in the browser's cookie. */
	id: string;
	createdAt: number;
	lastSeen: number;
	address: string;
	userAgent: string;
	/** Signed in with the initial password: only a password change is allowed. */
	mustChangePassword: boolean;
	reauthAt: number | null;
}

export const ABSOLUTE_MS = 12 * 60 * 60_000;
export const REAUTH_MS = 5 * 60_000;
export const MAX_SESSIONS = 32;
/** How long held sessions wait for the restart: longer than an install may take. */
export const HOLD_MS = 30 * 60_000;
export const SESSIONS_DOC = "admin-sessions";

interface HeldSessions {
	until: number;
	sessions: Array<Omit<AdminSession, "reauthAt" | "mustChangePassword">>;
}

const idOf = (token: string) =>
	createHash("sha256").update(token).digest("base64url");

export class SessionStore {
	private readonly sessions = new Map<string, AdminSession>();
	private readonly handles = new Map<string, string>();
	private heldUntil: number | null = null;

	constructor(
		private idleMs: number,
		private readonly now: () => number = Date.now,
		private readonly documents?: DocumentStore,
	) {
		this.takeHeld();
	}

	/**
	 * Keep the sessions for the next start, which this hub is about to make. Returns what undoes
	 * it, for when no restart comes.
	 */
	hold(): () => void {
		this.heldUntil = this.now() + HOLD_MS;
		this.writeHeld();
		return () => {
			this.heldUntil = null;
			this.documents?.remove(SESSIONS_DOC);
		};
	}

	private writeHeld(): void {
		if (this.heldUntil === null) return;
		this.documents?.write(SESSIONS_DOC, 1, {
			until: this.heldUntil,
			sessions: [...this.sessions.values()]
				.filter((s) => !s.mustChangePassword)
				.map(({ id, createdAt, lastSeen, address, userAgent }) => ({
					id,
					createdAt,
					lastSeen,
					address,
					userAgent,
				})),
		} satisfies HeldSessions);
	}

	/** The sessions the last run held, used once. The usual expiry applies to them. */
	private takeHeld(): void {
		const held = this.documents?.read<HeldSessions>(SESSIONS_DOC)?.value;
		if (!held) return;
		this.documents.remove(SESSIONS_DOC);
		if (!(held.until > this.now()) || !Array.isArray(held.sessions)) return;
		for (const s of held.sessions.slice(0, MAX_SESSIONS))
			this.add({ ...s, mustChangePassword: false, reauthAt: null });
		this.sweep();
	}

	private add(session: AdminSession): void {
		this.sessions.set(session.id, session);
		this.handles.set(handleOf(session.id), session.id);
	}

	setIdleMinutes(minutes: number): void {
		this.idleMs = minutes * 60_000;
	}

	create(
		address: string,
		userAgent: string,
		mustChangePassword: boolean,
	): { session: AdminSession; token: string } {
		this.sweep();
		// Keep the newest sessions when there are too many.
		while (this.sessions.size >= MAX_SESSIONS) {
			const oldest = [...this.sessions.values()].sort(
				(a, b) => a.lastSeen - b.lastSeen,
			)[0]!;
			this.revoke(oldest.id);
		}
		const at = this.now();
		const token = randomBytes(32).toString("base64url");
		const session: AdminSession = {
			id: idOf(token),
			createdAt: at,
			lastSeen: at,
			address,
			userAgent: userAgent.slice(0, 200),
			mustChangePassword,
			// Signing in counts as entering the password.
			reauthAt: at,
		};
		this.add(session);
		this.writeHeld();
		return { session, token };
	}

	/** The valid session of this token, touched; or null (unknown or expired). */
	use(token: string | undefined): AdminSession | null {
		const s = token ? this.valid(idOf(token)) : null;
		if (s) s.lastSeen = this.now();
		return s;
	}

	/** A session that has not expired, by its id; an expired one is removed. */
	valid(id: string): AdminSession | null {
		const s = this.sessions.get(id);
		if (!s) return null;
		const at = this.now();
		if (at - s.lastSeen > this.idleMs || at - s.createdAt > ABSOLUTE_MS) {
			this.revoke(id);
			return null;
		}
		return s;
	}

	reauthValid(s: AdminSession): boolean {
		return s.reauthAt !== null && this.now() - s.reauthAt <= REAUTH_MS;
	}

	markReauth(s: AdminSession): void {
		s.reauthAt = this.now();
	}

	revoke(id: string): boolean {
		this.handles.delete(handleOf(id));
		const known = this.sessions.delete(id);
		// Signed out while a restart is awaited: signed out after it too.
		if (known) this.writeHeld();
		return known;
	}

	revokeHandle(handle: string): boolean {
		const id = this.handles.get(handle);
		return id ? this.revoke(id) : false;
	}

	revokeAll(exceptId?: string): number {
		let n = 0;
		for (const id of [...this.sessions.keys()])
			if (id !== exceptId && this.revoke(id)) n++;
		return n;
	}

	list(currentId?: string): SessionInfo[] {
		this.sweep();
		return [...this.sessions.values()]
			.sort((a, b) => b.lastSeen - a.lastSeen)
			.map((s) => ({
				handle: handleOf(s.id),
				createdAt: s.createdAt,
				lastSeen: s.lastSeen,
				address: s.address,
				userAgent: s.userAgent,
				current: s.id === currentId,
			}));
	}

	private sweep(): void {
		for (const id of [...this.sessions.keys()]) this.valid(id);
	}
}

/** A handle that identifies a session in lists without revealing its id. */
function handleOf(id: string): string {
	return id.slice(0, 8);
}
