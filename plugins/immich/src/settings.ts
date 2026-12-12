import { trimTrailingSlashes } from "@skyhold/sdk";

/** The Immich instance's settings (docs/plugins/immich.md, Settings). */
export interface Settings {
	url: string;
	withPartners: boolean;
	sharedAlbums: boolean;
	imageCacheMb: number;
	refreshMinutes: number;
}

export function parseSettings(raw: Record<string, unknown>): Settings {
	const url = trimTrailingSlashes(String(raw.url ?? ""));
	if (!/^https?:\/\/[^\s/]+(\/[^\s]*)?$/.test(url))
		throw new Error("settings.url must be an http(s) URL");
	const num = (v: unknown, min: number, max: number, d: number) => {
		const n = Number(v);
		return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
	};
	return {
		url,
		withPartners: raw.withPartners === true,
		sharedAlbums: raw.sharedAlbums !== false,
		imageCacheMb: num(raw.imageCacheMb, 10, 5000, 500),
		refreshMinutes: num(raw.refreshMinutes, 5, 24 * 60, 60),
	};
}
