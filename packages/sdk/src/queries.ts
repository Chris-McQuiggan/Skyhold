/**
 * Capability queries (ADR-020): which capabilities accept queries, how their parameters and
 * results are checked, and where their ids and media refs are. The core consults this registry; a
 * capability without an entry accepts no queries.
 */
import {
	checkPhotosQuery,
	checkPhotosResult,
	mapPhotosIds,
	mapPhotosRefs,
	PHOTOS_QUERIES,
	type PhotosQueryName,
} from "./photos";
import { mapListsIds } from "./lists";
import { mapCameraIds, mapCameraRefs } from "./camera";
import { mapEntityIds } from "./entities";
import {
	checkRecipesQuery,
	checkRecipesResult,
	mapRecipesIds,
	mapRecipesRefs,
	RECIPES_QUERIES,
} from "./recipes";
import {
	checkMediaQuery,
	checkMediaResult,
	mapMediaIds,
	mapMediaRefs,
	MEDIA_LIBRARY_QUERIES,
	MEDIA_PLAYERS_QUERIES,
} from "./media-capabilities";
import {
	checkSpokenQuery,
	checkSpokenResult,
	mapSpokenIds,
	mapSpokenRefs,
	SPOKEN_LIBRARY_QUERIES,
} from "./spoken";
import {
	checkVideoQuery,
	checkVideoResult,
	mapVideoIds,
	mapVideoRefs,
	TV_LIVE_QUERIES,
	VIDEO_LIBRARY_QUERIES,
} from "./video";

export interface CapabilityQueryDef {
	queries: readonly string[];
	checkQuery(query: string, params: unknown): string | null;
	checkResult(query: string, result: unknown): string | null;
	/** Replace media refs in state (`"state"`) or a query result; identity when absent. */
	mapRefs?(where: string, value: unknown, fn: (ref: string) => string): unknown;
	/**
	 * Pass every id and cursor through `fn`: in state, in a query's parameters or in its result.
	 * The core uses it to namespace ids by provider instance (ADR-020).
	 */
	mapIds(
		where: "state" | "params" | "result",
		query: string,
		value: unknown,
		fn: (id: string) => string,
	): unknown;
}

export const CAPABILITY_QUERIES: Readonly<Record<string, CapabilityQueryDef>> =
	{
		photos: {
			queries: PHOTOS_QUERIES,
			checkQuery: checkPhotosQuery,
			checkResult: checkPhotosResult,
			mapRefs: (where, value, fn) =>
				mapPhotosRefs(where as "state" | PhotosQueryName, value, fn),
			mapIds: mapPhotosIds,
		},
		recipes: {
			queries: RECIPES_QUERIES,
			checkQuery: checkRecipesQuery,
			checkResult: checkRecipesResult,
			mapRefs: mapRecipesRefs,
			mapIds: mapRecipesIds,
		},
		"media.library": {
			queries: MEDIA_LIBRARY_QUERIES,
			checkQuery: checkMediaQuery,
			checkResult: checkMediaResult,
			mapRefs: mapMediaRefs,
			mapIds: mapMediaIds,
		},
		"media.players": {
			queries: MEDIA_PLAYERS_QUERIES,
			checkQuery: checkMediaQuery,
			checkResult: checkMediaResult,
			mapRefs: mapMediaRefs,
			mapIds: mapMediaIds,
		},
		"spoken.library": {
			queries: SPOKEN_LIBRARY_QUERIES,
			checkQuery: checkSpokenQuery,
			checkResult: checkSpokenResult,
			mapRefs: mapSpokenRefs,
			mapIds: mapSpokenIds,
		},
		"video.library": {
			queries: VIDEO_LIBRARY_QUERIES,
			checkQuery: checkVideoQuery,
			checkResult: checkVideoResult,
			mapRefs: mapVideoRefs,
			mapIds: mapVideoIds,
		},
		"tv.live": {
			queries: TV_LIVE_QUERIES,
			checkQuery: checkVideoQuery,
			checkResult: checkVideoResult,
			mapRefs: mapVideoRefs,
			mapIds: mapVideoIds,
		},
		// No queries: cameras are state; the entry prefixes ids and maps still refs.
		"camera.stream": {
			queries: [],
			checkQuery: () => "camera.stream has no queries",
			checkResult: () => "camera.stream has no queries",
			mapRefs: mapCameraRefs,
			mapIds: mapCameraIds,
		},
		// No queries: entities are state; the entry prefixes their ids.
		entities: {
			queries: [],
			checkQuery: () => "entities has no queries",
			checkResult: () => "entities has no queries",
			mapIds: mapEntityIds,
		},
		// No queries: lists are state. The entry gives state ids their provider prefix.
		lists: {
			queries: [],
			checkQuery: () => "lists has no queries",
			checkResult: () => "lists has no queries",
			mapIds: mapListsIds,
		},
	};

export const QUERY_LIMITS = {
	/** Largest result, in bytes of JSON. */
	maxResultBytes: 4 * 1024 * 1024,
	timeoutMs: 10_000,
	inFlightPerInstance: 4,
} as const;
