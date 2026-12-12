import { trimTrailingSlashes } from "@skyhold/sdk";

/** The Music Assistant instance's settings (docs/plugins/music-assistant.md, Settings). */
export interface Settings {
	url: string;
	allowedPlayers: string[] | null;
	hubPlayer?: string;
	roomPlayer?: string;
	maxVolume: Record<string, number>;
	artCacheMb: number;
}

export function parseSettings(raw: Record<string, unknown>): Settings {
	const url = trimTrailingSlashes(String(raw.url ?? ""));
	if (!/^https?:\/\/[^\s/]+(\/[^\s]*)?$/.test(url))
		throw new Error("settings.url must be an http(s) URL");
	const max: Record<string, number> = {};
	if (raw.maxVolume && typeof raw.maxVolume === "object")
		for (const [k, v] of Object.entries(
			raw.maxVolume as Record<string, unknown>,
		)) {
			const n = Number(v);
			if (Number.isFinite(n))
				max[k] = Math.min(100, Math.max(0, Math.round(n)));
		}
	const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
	return {
		url,
		allowedPlayers: Array.isArray(raw.allowedPlayers)
			? raw.allowedPlayers.map(String)
			: null,
		...(str(raw.hubPlayer) ? { hubPlayer: str(raw.hubPlayer)! } : {}),
		...(str(raw.roomPlayer) ? { roomPlayer: str(raw.roomPlayer)! } : {}),
		maxVolume: max,
		artCacheMb:
			Number(raw.artCacheMb) > 0 ? Math.min(2000, Number(raw.artCacheMb)) : 200,
	};
}
