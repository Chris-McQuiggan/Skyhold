/** Pure helpers for the Listen widget (docs/plugins/audiobookshelf.md, Listen widget). */
import type {
	MediaChapter,
	SpokenHistoryEntry,
	SpokenItem,
} from "@skyhold/sdk";

/** Speeds offered (ADR-030: 0.75× to 2×). */
export const RATES = [0.75, 0.9, 1, 1.1, 1.2, 1.25, 1.5, 1.75, 2] as const;

/** Hours and minutes of a duration, rounded up to a minute so "0 min left" never shows. */
export function hoursMinutes(seconds: number): { h: number; m: number } {
	const total = Math.max(0, Math.ceil(seconds / 60));
	return { h: Math.floor(total / 60), m: total % 60 };
}

/** The chapter that holds `at`, with its index. */
export function chapterAt(
	chapters: readonly MediaChapter[] | undefined,
	at: number,
): { chapter: MediaChapter; index: number } | null {
	const list = chapters ?? [];
	for (let i = list.length - 1; i >= 0; i--) {
		const c = list[i]!;
		if (at >= c.startSec)
			return at < c.endSec || i === list.length - 1
				? { chapter: c, index: i }
				: null;
	}
	return null;
}

/** How far through an item someone is, 0 to 1, or null with no progress. */
export function fraction(item: SpokenItem): number | null {
	const p = item.progress;
	if (!p) return null;
	if (p.finished) return 1;
	return item.durationSec
		? Math.min(1, p.positionSec / item.durationSec)
		: null;
}

/** Seconds left in an item someone is part-way through. */
export function secondsLeft(item: SpokenItem): number | null {
	const p = item.progress;
	if (!p || p.finished || !item.durationSec) return null;
	return Math.max(0, item.durationSec - p.positionSec);
}

/** Is this a book or episode (something that plays), not a group of them? */
export const playableKind = (item: SpokenItem) =>
	item.kind === "audiobook" || item.kind === "episode";

/**
 * Where an item plays on from, or null when it starts at the beginning: its provider's place, or
 * the hub's when the hub has this item and nobody listened elsewhere since. The core checks again
 * when it plays (`spoken.resume`).
 */
export function resumePlace(
	item: SpokenItem,
	hub: { positionSec: number; syncedSec?: number; playing: boolean } | null,
): number | null {
	const server =
		item.progress && !item.progress.finished ? item.progress.positionSec : 0;
	const elsewhere =
		!!hub &&
		!hub.playing &&
		server > 0 &&
		(hub.syncedSec === undefined || Math.abs(server - hub.syncedSec) > 1);
	const at = hub && !elsewhere ? hub.positionSec : server;
	return at > 0 ? at : null;
}

/** The place a row of the history goes back to: before a change, or where a session ended. */
export const returnPlace = (e: SpokenHistoryEntry): number =>
	e.reason ? e.fromSec : e.toSec;
