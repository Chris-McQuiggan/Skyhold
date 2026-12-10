/**
 * Places that moved from this hub (docs/plugins/audiobookshelf.md, D10). Audiobookshelf records
 * listening, not jumps: a place lost to a skip, a drag or a newer place is in none of its sessions.
 * So the plugin notes each one, with where it was before, to go back to.
 *
 * Only ids, positions and times, for this instance's person, in its own data directory: at most 20
 * per item and 500 in all, for 90 days. It belongs to one Audiobookshelf user, and is emptied when
 * the instance is given another's key. Not backed up. Without a data directory it lasts as long as the plugin runs. Failing to save never affects playback.
 */
import {
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { SPOKEN_LIMITS, type SpokenChangeReason } from "@skyhold/sdk";

const PER_ITEM = 20;
const MAX = 500;
const KEEP_MS = 90 * 86_400_000;
/** Moves this close together in time are one: several skips, or a search along the bar. */
const BURST_MS = 60_000;
/** Smaller moves are not worth going back from. */
export const CHANGE_MIN_SEC = 60;

export interface Change {
	key: string;
	fromSec: number;
	toSec: number;
	at: number;
	reason: SpokenChangeReason;
}

const REASONS: readonly string[] = [
	"jump",
	"elsewhere",
	"replaced",
	"restored",
	"cleared",
];

function isChange(v: unknown): v is Change {
	const c = v as Partial<Change> | null;
	return (
		!!c &&
		typeof c.key === "string" &&
		[c.fromSec, c.toSec].every(
			(n) => Number.isFinite(n) && n! >= 0 && n! <= SPOKEN_LIMITS.maxSec,
		) &&
		Number.isFinite(c.at) &&
		Math.abs(c.at!) < 8.64e15 &&
		REASONS.includes(c.reason as string)
	);
}

export class History {
	private changes: Change[] = [];
	private user: string | null = null;
	private readonly file: string | null;

	constructor(
		private readonly dir: string | null,
		private readonly now: () => number,
		private readonly log: (message: string) => void = () => {},
	) {
		this.file = dir ? join(dir, "history.json") : null;
		if (!this.file) return;
		try {
			const saved: unknown = JSON.parse(readFileSync(this.file, "utf8"));
			const doc = saved as { user?: unknown; changes?: unknown } | null;
			if (typeof doc?.user === "string" && Array.isArray(doc.changes)) {
				this.user = doc.user;
				this.changes = doc.changes.filter(isChange);
				this.expire();
			}
		} catch (error) {
			// None yet, or unreadable: start again.
			if ((error as NodeJS.ErrnoException).code !== "ENOENT")
				this.log("The history of places could not be read");
		}
	}

	/** Whose it is, once known: another person never sees it. */
	belongsTo(user: string): void {
		if (this.user === user) return;
		// Noted before anyone was known: only ever by the key now in use.
		const known = this.user !== null;
		this.user = user;
		if (!known) return;
		this.changes = [];
		this.save();
	}

	/** Newest first. */
	of(key: string): Change[] {
		return this.changes.filter((c) => c.key === key).reverse();
	}

	note(
		key: string,
		fromSec: number,
		toSec: number,
		reason: SpokenChangeReason,
		minSec = CHANGE_MIN_SEC,
	): void {
		if (Math.abs(fromSec - toSec) < minSec) return;
		const at = this.now();
		const last = this.of(key)[0];
		// The same move, seen twice (made here, then found to have replaced a place).
		if (
			last &&
			at - last.at < BURST_MS &&
			Math.abs(last.fromSec - fromSec) < 30 &&
			Math.abs(last.toSec - toSec) < 5
		)
			return;
		this.changes.push({ key, fromSec, toSec, at, reason });
		this.trim(key);
		this.save();
	}

	/** A jump that carries on from the last one: it is still the same place to go back to. */
	extend(key: string, fromSec: number, toSec: number): void {
		const last = this.of(key)[0];
		if (
			last?.reason === "jump" &&
			last.fromSec === fromSec &&
			this.now() - last.at < BURST_MS
		) {
			last.toSec = toSec;
			last.at = this.now();
			this.save();
		} else this.note(key, fromSec, toSec, "jump");
	}

	private trim(key: string): void {
		this.expire();
		const drop = new Set(this.of(key).slice(PER_ITEM));
		this.changes = this.changes.filter((c) => !drop.has(c)).slice(-MAX);
	}

	private expire(): void {
		const oldest = this.now() - KEEP_MS;
		this.changes = this.changes.filter((c) => c.at >= oldest);
	}

	private save(): void {
		// Not before it is known whose it is.
		if (!this.file || !this.dir || this.user === null) return;
		const temp = `${this.file}.tmp`;
		try {
			mkdirSync(this.dir, { recursive: true });
			writeFileSync(
				temp,
				JSON.stringify({ user: this.user, changes: this.changes }),
				{ mode: 0o600 },
			);
			renameSync(temp, this.file);
		} catch {
			try {
				rmSync(temp, { force: true });
			} catch {
				// Nothing was written.
			}
			this.log("The history of places could not be saved");
		}
	}
}

/** Tells a jump from listening, and several skips from several jumps. */
export class JumpWatch {
	private last: { sec: number; at: number; playing: boolean } | null = null;
	private burst: { from: number; at: number } | null = null;

	constructor(
		private readonly history: History,
		private readonly key: string,
	) {}

	/** It is here without having jumped: opened, restored, or moved by another rule. */
	settle(sec: number, at: number, playing = false): void {
		this.last = { sec, at, playing };
		this.burst = null;
	}

	report(sec: number, at: number, playing: boolean): void {
		const was = this.last;
		this.last = { sec, at, playing };
		if (!was) return;
		// Listening moves on at up to twice normal speed; picking up the thread goes back 5 s.
		const could = was.playing ? (Math.max(0, at - was.at) / 1000) * 2 : 0;
		const moved = sec - was.sec;
		const jumped = moved > could + 8 || moved < -8;
		if (this.burst && at - this.burst.at > BURST_MS) this.burst = null;
		if (!jumped) return;
		this.burst ??= { from: was.sec, at };
		this.burst.at = at;
		this.history.extend(this.key, this.burst.from, sec);
	}
}
