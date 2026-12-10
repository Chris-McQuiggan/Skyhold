/**
 * Admin sessions (admin remote design "Sessions"): a random 256-bit id, held in memory only, so a
 * restart signs everyone out. Idle expiry (`admin.sessionIdleMinutes`, default 30) and an
 * absolute limit of 12 hours. Re-auth opens a 5-minute window for operations that need it.
 */
import { randomBytes } from "node:crypto";
import type { SessionInfo } from "./contract";

export interface AdminSession {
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

export class SessionStore {
	private readonly sessions = new Map<string, AdminSession>();
	private readonly handles = new Map<string, string>();

	constructor(
		private idleMs: number,
		private readonly now: () => number = Date.now,
	) {}

	setIdleMinutes(minutes: number): void {
		this.idleMs = minutes * 60_000;
	}

	create(
		address: string,
		userAgent: string,
		mustChangePassword: boolean,
	): AdminSession {
		this.sweep();
		// Keep the newest sessions when there are too many.
		while (this.sessions.size >= MAX_SESSIONS) {
			const oldest = [...this.sessions.values()].sort(
				(a, b) => a.lastSeen - b.lastSeen,
			)[0]!;
			this.revoke(oldest.id);
		}
		const at = this.now();
		const session: AdminSession = {
			id: randomBytes(32).toString("base64url"),
			createdAt: at,
			lastSeen: at,
			address,
			userAgent: userAgent.slice(0, 200),
			mustChangePassword,
			// Signing in counts as entering the password.
			reauthAt: at,
		};
		this.sessions.set(session.id, session);
		this.handles.set(handleOf(session.id), session.id);
		return session;
	}

	/** A valid session, touched; or null (unknown or expired, which also removes it). */
	use(id: string | undefined, touch = true): AdminSession | null {
		if (!id) return null;
		const s = this.sessions.get(id);
		if (!s) return null;
		const at = this.now();
		if (at - s.lastSeen > this.idleMs || at - s.createdAt > ABSOLUTE_MS) {
			this.revoke(id);
			return null;
		}
		if (touch) s.lastSeen = at;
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
		return this.sessions.delete(id);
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
		for (const id of [...this.sessions.keys()]) this.use(id, false);
	}
}

/** A handle that identifies a session in lists without revealing its id. */
function handleOf(id: string): string {
	return id.slice(0, 8);
}
