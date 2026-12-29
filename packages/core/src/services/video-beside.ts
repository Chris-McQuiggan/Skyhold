/**
 * What comes after and before the video that plays (docs/plugins/jellyfin.md, "Watch widget:
 * playing"), for the Watch widget and for `media.next` and `media.previous`:
 *
 * - beside a live channel, its neighbours in the provider's list, around the ends;
 * - beside an episode, its neighbours that can be played, on into the season after or before.
 *   Specials have no place in that order;
 * - a film or a recording stands alone.
 */
import type {
	Channel,
	TvLiveState,
	VideoItem,
	VideoQueries,
} from "@skyhold/sdk";

/** Something to play, as `video.play` takes it for a widget. */
export interface VideoChoice {
	id: string;
	live?: boolean;
	title: string;
	detail?: string;
	artworkUrl?: string;
}

export interface Beside {
	next: VideoChoice | null;
	previous: VideoChoice | null;
}

export const ALONE: Beside = { next: null, previous: null };

/** "S1 E3" for an episode or a season, empty otherwise. */
export function numbering(i: VideoItem): string {
	if (i.kind === "season" && i.seasonNumber !== undefined)
		return `S${i.seasonNumber}`;
	if (i.episodeNumber === undefined) return "";
	return i.seasonNumber !== undefined
		? `S${i.seasonNumber} E${i.episodeNumber}`
		: `E${i.episodeNumber}`;
}

/** An item to play, with the second line Now playing and the player show for an episode. */
export function itemChoice(i: VideoItem): VideoChoice {
	const detail =
		i.kind === "episode" && i.seriesName
			? [i.seriesName, numbering(i)].filter(Boolean).join(" · ")
			: undefined;
	return {
		id: i.id,
		title: i.name.slice(0, 200),
		...(detail ? { detail: detail.slice(0, 200) } : {}),
		...(i.poster ? { artworkUrl: i.poster.small } : {}),
	};
}

/** A channel to play, with what is on it now. */
export function channelChoice(c: Channel): VideoChoice {
	const detail = c.now?.title;
	return {
		id: c.id,
		live: true,
		title: c.name.slice(0, 200),
		...(detail ? { detail: detail.slice(0, 200) } : {}),
		...(c.logo ? { artworkUrl: c.logo.small } : {}),
	};
}

export function channelsBeside(
	id: string,
	tv: TvLiveState | undefined,
): Beside {
	const list = tv?.available ? tv.channels : [];
	const at = list.findIndex((c) => c.id === id);
	if (at < 0 || list.length < 2) return ALONE;
	const beside = (step: number) =>
		channelChoice(list[(at + step + list.length) % list.length]!);
	return { next: beside(1), previous: beside(-1) };
}

/** Reads one item from its provider; null when that failed. */
export type ReadItem = (
	id: string,
) => Promise<VideoQueries["video.item"]["result"] | null>;

/** Null when the provider could not say. */
export async function episodesBeside(
	id: string,
	read: ReadItem,
): Promise<Beside | null> {
	const found = await read(id);
	if (!found) return null;
	const { item } = found;
	if (item.kind !== "episode" || !item.seasonId) return ALONE;
	const season = await read(item.seasonId);
	if (!season) return null;
	const at = season.children.findIndex((e) => e.id === id);
	if (at < 0) return ALONE;
	const playable = (e: VideoItem) => e.playable;
	let next = season.children.slice(at + 1).find(playable);
	let previous = season.children.slice(0, at).findLast(playable);
	if ((!next || !previous) && item.seriesId) {
		const series = await read(item.seriesId);
		if (!series) return null;
		const seasons = series.children.filter(
			(s) => s.kind === "season" && s.seasonNumber !== 0,
		);
		const here = seasons.findIndex((s) => s.id === item.seasonId);
		const episodes = async (s: VideoItem | undefined) =>
			(s ? (await read(s.id))?.children : undefined) ?? [];
		if (here >= 0) {
			next ??= (await episodes(seasons[here + 1])).find(playable);
			previous ??= (await episodes(seasons[here - 1])).findLast(playable);
		}
	}
	return {
		next: next ? itemChoice(next) : null,
		previous: previous ? itemChoice(previous) : null,
	};
}
