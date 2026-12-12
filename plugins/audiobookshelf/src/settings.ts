/**
 * Per-instance settings (docs/plugins/audiobookshelf.md#plugin-instance). The API key is a
 * credential (`apiKey`) and never appears here.
 */
import { QUERY_LIMITS, trimTrailingSlashes } from "@skyhold/sdk";

export interface Settings {
	/** The server, including any base path, without a trailing slash. */
	url: string;
	/** The configured widget's name when the instance is first added ("Sam's books"). */
	widgetName: string;
	/** A child's instance: no web widget, so they cannot sign into another account there. */
	child: boolean;
	/** This person's default speed, 0.75 to 2. */
	defaultRate: number;
	coverCacheMb: number;
	/** Libraries and newest episodes, in minutes. */
	refreshMinutes: number;
	/** At most 9: the core stops waiting for a query after 10 s (`QUERY_LIMITS.timeoutMs`). */
	queryTimeoutSec: number;
	/** The hub as Audiobookshelf lists its sessions' device. */
	deviceName: string;
}

const num = (v: unknown, min: number, max: number, d: number) => {
	const n = Number(v);
	return v !== undefined && v !== null && v !== "" && Number.isFinite(n)
		? Math.min(max, Math.max(min, n))
		: d;
};
const text = (v: unknown, max: number) =>
	typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined;

export function parseSettings(raw: Record<string, unknown>): Settings {
	const url = trimTrailingSlashes(String(raw.url ?? ""));
	if (!/^https?:\/\/[^\s/]+(\/[^\s]*)?$/.test(url))
		throw new Error("settings.url must be an http(s) URL");
	return {
		url,
		widgetName: text(raw.widgetName, 64) ?? "Audiobooks",
		child: raw.child === true,
		defaultRate: Math.round(num(raw.defaultRate, 0.75, 2, 1) * 20) / 20,
		coverCacheMb: Math.round(num(raw.coverCacheMb, 10, 5000, 200)),
		refreshMinutes: Math.round(num(raw.refreshMinutes, 5, 1440, 15)),
		queryTimeoutSec: Math.round(
			num(
				raw.queryTimeoutSec,
				2,
				Math.floor(QUERY_LIMITS.timeoutMs / 1000) - 1,
				8,
			),
		),
		deviceName: text(raw.deviceName, 64) ?? "Skyhold",
	};
}
