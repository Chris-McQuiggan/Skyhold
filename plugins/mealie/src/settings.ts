/** Per-instance settings for the Mealie plugin (docs/plugins/mealie.md#plugin-instance). */

import { trimTrailingSlashes } from "@skyhold/sdk";

export interface MealieSettings {
	/** Server URL, for example `https://recipes.example.lan`; the plugin appends `/api`. */
	url: string;
	/** Recipes from the whole group (default) or only the hub user's household. */
	recipesFrom: "group" | "household";
	/** Shopping lists shown: every list in the household, or the chosen list ids. */
	lists: "all" | string[];
	/** Timer suggestions from step text (D2). */
	textDurations: boolean;
	imageCacheMb: number;
	/** Organisers and meal plan refresh interval. */
	refreshMinutes: number;
}

const clamp = (v: unknown, min: number, max: number, fallback: number) => {
	const n = Number(v);
	return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

export function parseSettings(raw: Record<string, unknown>): MealieSettings {
	const url = trimTrailingSlashes(String(raw.url ?? ""));
	if (!/^https?:\/\/[^\s/]+(\/[^\s]*)?$/.test(url))
		throw new Error("settings.url must be an http(s) URL");
	const lists =
		Array.isArray(raw.lists) && raw.lists.length > 0
			? raw.lists.map((l) => String(l)).slice(0, 50)
			: "all";
	return {
		url,
		recipesFrom: raw.recipesFrom === "household" ? "household" : "group",
		lists,
		textDurations: raw.textDurations !== false,
		imageCacheMb: clamp(raw.imageCacheMb, 10, 2000, 200),
		refreshMinutes: clamp(raw.refreshMinutes, 1, 24 * 60, 15),
	};
}
