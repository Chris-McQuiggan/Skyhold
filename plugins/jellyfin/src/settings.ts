/**
 * Per-instance settings (docs/plugins/jellyfin.md#plugin-instance). The access token is a
 * credential (`accessToken`) and never appears here.
 */

import { QUERY_LIMITS, trimTrailingSlashes } from "@skyhold/sdk";

export interface Settings {
	url: string;
	presentation: "standard" | "kids";
	/** Channel ids shown; null means every channel the user can see. */
	channels: string[] | null;
	/** Search in the kids presentation (always on for standard). */
	search: boolean;
	/** Provide music and audiobooks (`media.library`) for the hub player. Never for kids. */
	music: boolean;
	maxBitrate: number;
	maxHeight: number;
	audioLanguage?: string;
	subtitleLanguage?: string;
	imageCacheMb: number;
	/**
	 * How long a request made for a query may take, in seconds. At most 9: the core stops waiting
	 * for a query after 10 (`QUERY_LIMITS.timeoutMs`), so a longer one would be answered to nobody.
	 */
	queryTimeoutSec: number;
	/** How long connecting, Live TV and guide requests may take, in seconds. */
	backgroundTimeoutSec: number;
	/** The device id Jellyfin lists this hub under; stable per instance. */
	deviceId?: string;
	/** The hub's name in Jellyfin's Devices list. */
	deviceName: string;
}

const num = (v: unknown, min: number, max: number, d: number) => {
	const n = Number(v);
	return v !== undefined && Number.isFinite(n)
		? Math.min(max, Math.max(min, Math.round(n)))
		: d;
};
const lang = (v: unknown) =>
	typeof v === "string" && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(v)
		? v
		: undefined;

export function parseSettings(raw: Record<string, unknown>): Settings {
	const url = trimTrailingSlashes(String(raw.url ?? ""));
	if (!/^https?:\/\/[^\s/]+(\/[^\s]*)?$/.test(url))
		throw new Error("settings.url must be an http(s) URL");
	const presentation = raw.presentation === "kids" ? "kids" : "standard";
	if (raw.presentation !== undefined && raw.presentation !== presentation)
		throw new Error("settings.presentation must be standard or kids");
	const listed = Array.isArray(raw.channels)
		? raw.channels
				.filter(
					(c): c is string =>
						typeof c === "string" && /^[A-Za-z0-9-]{1,64}$/.test(c),
				)
				.map((c) => c.replace(/-/g, "").toLowerCase())
		: null;
	const kids = presentation === "kids";
	return {
		url,
		presentation,
		// Kids: no Live TV unless channels are listed (D4).
		channels: listed ?? (kids ? [] : null),
		search: kids ? raw.search === true : true,
		music: !kids && raw.music !== false,
		maxBitrate: num(raw.maxBitrateMbps, 1, 120, 8) * 1_000_000,
		maxHeight: num(raw.maxHeight, 360, 2160, 1080),
		...(lang(raw.audioLanguage)
			? { audioLanguage: lang(raw.audioLanguage) }
			: {}),
		...(lang(raw.subtitleLanguage)
			? { subtitleLanguage: lang(raw.subtitleLanguage) }
			: {}),
		imageCacheMb: num(raw.imageCacheMb, 10, 5000, 300),
		queryTimeoutSec: num(
			raw.queryTimeoutSec,
			2,
			Math.floor(QUERY_LIMITS.timeoutMs / 1000) - 1,
			8,
		),
		backgroundTimeoutSec: num(raw.backgroundTimeoutSec, 15, 600, 90),
		...(typeof raw.deviceId === "string" &&
		/^[A-Za-z0-9-]{8,64}$/.test(raw.deviceId)
			? { deviceId: raw.deviceId }
			: {}),
		deviceName:
			typeof raw.deviceName === "string" && raw.deviceName.trim()
				? raw.deviceName.trim().slice(0, 64)
				: "Skyhold",
	};
}
