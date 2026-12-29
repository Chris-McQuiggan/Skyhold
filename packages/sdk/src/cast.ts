/**
 * The `cast-target` contract (design 4.6, DLNA plugin document "SDK contract"). A cast target
 * plugin feeds the hub's one media session; it provides no capability.
 *
 * Plugin to core (notifications): `cast.load`, `cast.transport`, `cast.volume`, `cast.queued`.
 * Core to plugin (notifications): `cast.status`, which the plugin turns into its protocol's state
 * (for DLNA, GetPositionInfo answers and GENA events), and `cast.skip`.
 *
 * What a sender queues is the plugin's to keep. It says with `cast.queued` whether something
 * follows, loads that itself once a status says that the item played to its end (`ended`), and
 * does so at once when the hub asks it to go on (`cast.skip`).
 *
 * Media and artwork are media refs the plugin serves through the media path (ADR-019); the core
 * never receives a sender's URL.
 */
import { isMediaRef } from "./media-ref";

export type CastMediaClass = "audio" | "video" | "image";

export interface CastLoad {
	/** The media ref of the content, served by this plugin. */
	ref: string;
	mediaClass: CastMediaClass;
	title?: string;
	artists?: string[];
	album?: string;
	/** A media ref of the artwork. */
	artworkRef?: string;
	durationSec?: number;
	/** Where a video or picture plays (DLNA D2): opened by the default rule, asked, or sound only. */
	videoCasts?: CastVideoMode;
	/** The most this cast's volume may be set to, from the sender or on the hub (D3). */
	maxVolume?: number;
	/** Who is casting: a display name (never shown with its address alone when a name exists). */
	sender: string;
}

export type CastVideoMode = "open" | "ask" | "sound";

/** A plugin asks whether a new sender may play (D1, request `cast.authorise`). */
export interface CastAuthorise {
	sender: string;
	/** The sender's address, shown beside its name, which the sender chooses itself. */
	address: string;
}
/** `none`: nobody answered, or another question was showing. */
export type CastAuthoriseAnswer = "once" | "always" | "block" | "none";

export function parseCastAuthorise(raw: unknown): CastAuthorise | null {
	const p = raw as Record<string, unknown> | null;
	const address = text(p?.address, 64);
	if (!address) return null;
	return { address, sender: text(p?.sender, 80) ?? address };
}

export type CastTransport =
	| { action: "play" }
	| { action: "pause" }
	| { action: "stop" }
	| { action: "seek"; seconds: number };

/** Whether the sender queued an item to follow this one; a new `cast.load` starts with none. */
export interface CastQueued {
	next: boolean;
}

export interface CastVolume {
	/** 0–100: the cast's own volume, not the hub's output volume. */
	level?: number;
	muted?: boolean;
}

export type CastState = "playing" | "paused" | "stopped" | "transitioning";

export interface CastStatus {
	state: CastState;
	positionSec: number;
	durationSec?: number;
	volume: number;
	muted: boolean;
	/** What paused it, when something other than the sender did. */
	pauseReason?: "doorbell" | "hub" | "other-source";
	/** Why the cast stopped with an error, safe to show the sender. */
	error?: string;
	/** Stopped because it played to its end: what the sender queued may follow. */
	ended?: boolean;
}

const text = (v: unknown, max: number) =>
	typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined;
const mediaClass = (v: unknown): CastMediaClass | undefined =>
	v === "audio" || v === "video" || v === "image" ? v : undefined;

/** Check a `cast.load` from a plugin; null when it is not usable. */
export function parseCastLoad(raw: unknown): CastLoad | null {
	const p = raw as Record<string, unknown> | null;
	if (!p || typeof p !== "object") return null;
	const cls = mediaClass(p.mediaClass);
	if (typeof p.ref !== "string" || !isMediaRef(p.ref) || !cls) return null;
	const out: CastLoad = {
		ref: p.ref,
		mediaClass: cls,
		sender: text(p.sender, 80) ?? "A device on the network",
	};
	if (p.videoCasts === "ask" || p.videoCasts === "sound")
		out.videoCasts = p.videoCasts;
	if (typeof p.maxVolume === "number" && p.maxVolume >= 0 && p.maxVolume <= 100)
		out.maxVolume = Math.round(p.maxVolume);
	const title = text(p.title, 200);
	if (title) out.title = title;
	const album = text(p.album, 200);
	if (album) out.album = album;
	if (Array.isArray(p.artists)) {
		const artists = p.artists
			.map((a) => text(a, 100))
			.filter((a): a is string => !!a);
		if (artists.length) out.artists = artists.slice(0, 8);
	}
	if (typeof p.artworkRef === "string" && isMediaRef(p.artworkRef))
		out.artworkRef = p.artworkRef;
	if (
		typeof p.durationSec === "number" &&
		p.durationSec > 0 &&
		p.durationSec < 7 * 86_400
	)
		out.durationSec = p.durationSec;
	return out;
}

export function parseCastTransport(raw: unknown): CastTransport | null {
	const p = raw as Record<string, unknown> | null;
	switch (p?.action) {
		case "play":
		case "pause":
		case "stop":
			return { action: p.action };
		case "seek":
			return typeof p.seconds === "number" &&
				p.seconds >= 0 &&
				p.seconds < 7 * 86_400
				? { action: "seek", seconds: p.seconds }
				: null;
		default:
			return null;
	}
}

export function parseCastQueued(raw: unknown): CastQueued | null {
	const p = raw as Record<string, unknown> | null;
	return typeof p?.next === "boolean" ? { next: p.next } : null;
}

export function parseCastVolume(raw: unknown): CastVolume | null {
	const p = raw as Record<string, unknown> | null;
	if (!p || typeof p !== "object") return null;
	const out: CastVolume = {};
	if (typeof p.level === "number" && p.level >= 0 && p.level <= 100)
		out.level = Math.round(p.level);
	if (typeof p.muted === "boolean") out.muted = p.muted;
	return out.level === undefined && out.muted === undefined ? null : out;
}
