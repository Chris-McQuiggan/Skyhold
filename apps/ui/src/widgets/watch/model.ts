/**
 * Helpers for the Watch widget: guide geometry, labels and the resume snapshot. Times are
 * Temporal instants shown in the hub's time zone (ADR-007).
 */
import type { Programme, VideoItem } from "@skyhold/sdk";
import { formatTime } from "../../time";

/** The resume snapshot (design 4.2: 24 hours). Never a stream URL or a token. */
export interface WatchSnapshot {
	tab?: "guide" | "recordings" | "films" | "series" | "search" | "home";
	/** An open item (film, series, season, episode or recording). */
	item?: string;
	/** An open programme's details. */
	programme?: string;
	search?: string;
	/** What was playing: an item at a position, or a channel (live). */
	playing?: {
		id: string;
		live?: boolean;
		positionSec?: number;
		title: string;
		detail?: string;
	};
}

/** Pixels per minute in the guide. */
export const GUIDE_PX_PER_MIN = 6;
export const GUIDE_HOURS_SHOWN = 4;

/** The start of the half hour containing `ms`. */
export const halfHour = (ms: number) => Math.floor(ms / 1_800_000) * 1_800_000;

/** A programme's place in a guide row that starts at `origin`, in px; null when outside it. */
export function placement(
	p: Programme,
	origin: number,
	end: number,
): { start: number; size: number } | null {
	const from = Math.max(Date.parse(p.start), origin);
	const to = Math.min(Date.parse(p.end), end);
	if (to <= from) return null;
	return {
		start: ((from - origin) / 60_000) * GUIDE_PX_PER_MIN,
		size: ((to - from) / 60_000) * GUIDE_PX_PER_MIN,
	};
}

export const isOn = (p: Programme, now: number) =>
	Date.parse(p.start) <= now && Date.parse(p.end) > now;

/** "S1 E3" for an episode or a season, empty otherwise. */
export function numbering(i: VideoItem): string {
	if (i.kind === "season" && i.seasonNumber !== undefined)
		return `S${i.seasonNumber}`;
	if (i.episodeNumber === undefined) return "";
	return i.seasonNumber !== undefined
		? `S${i.seasonNumber} E${i.episodeNumber}`
		: `E${i.episodeNumber}`;
}

/** Whole minutes, at least 1. */
export const minutes = (seconds: number) =>
	Math.max(1, Math.round(seconds / 60));

export function formatClock(
	instant: string,
	locale: string,
	timeZone: string,
): string {
	return formatTime(Temporal.Instant.from(instant), locale, timeZone);
}

/** The second line for Now playing and the player: series and episode, or the channel. */
export function detailOf(i: VideoItem): string | undefined {
	if (i.kind === "episode" && i.seriesName)
		return [i.seriesName, numbering(i)].filter(Boolean).join(" · ");
	return undefined;
}
