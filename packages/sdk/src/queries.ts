/**
 * Capability queries (ADR-020): which capabilities accept queries, how their parameters and
 * results are checked, and where their ids and media refs are. The core consults this registry; a
 * capability without an entry accepts no queries.
 */
import {
	PHOTOS_RESULT_SPECS,
	checkPhotosQuery,
	mapPhotosIds,
	mapPhotosRefs,
	PHOTOS_QUERIES,
	type PhotosQueryName,
} from "./photos";
import { mapListsIds } from "./lists";
import { mapRemindersIds } from "./reminders";
import { mapTimersIds } from "./timers";
import { mapCameraIds, mapCameraRefs } from "./camera";
import { mapEntityIds } from "./entities";
import { mapAssistantRefs } from "./assistant";
import {
	RECIPES_RESULT_SPECS,
	checkRecipesQuery,
	mapRecipesIds,
	mapRecipesRefs,
	RECIPES_QUERIES,
} from "./recipes";
import {
	MEDIA_RESULT_SPECS,
	checkMediaQuery,
	mapMediaIds,
	mapMediaRefs,
	MEDIA_LIBRARY_QUERIES,
	MEDIA_PLAYERS_QUERIES,
} from "./media-capabilities";
import {
	SPOKEN_RESULT_SPECS,
	checkSpokenQuery,
	mapSpokenIds,
	mapSpokenRefs,
	SPOKEN_LIBRARY_QUERIES,
} from "./spoken";
import {
	VIDEO_RESULT_SPECS,
	checkVideoQuery,
	mapVideoIds,
	mapVideoRefs,
	TV_LIVE_QUERIES,
	VIDEO_LIBRARY_QUERIES,
} from "./video";

export interface CapabilityQueryDef {
	queries: readonly string[];
	checkQuery(query: string, params: unknown): string | null;
	/**
	 * Each query's result spec, the only check of a provider's answer: the core projects the
	 * result through it (ADR-041).
	 */
	resultSpecs: Readonly<Record<string, unknown>>;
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
			resultSpecs: PHOTOS_RESULT_SPECS,
			mapRefs: (where, value, fn) =>
				mapPhotosRefs(where as "state" | PhotosQueryName, value, fn),
			mapIds: mapPhotosIds,
		},
		recipes: {
			queries: RECIPES_QUERIES,
			checkQuery: checkRecipesQuery,
			resultSpecs: RECIPES_RESULT_SPECS,
			mapRefs: mapRecipesRefs,
			mapIds: mapRecipesIds,
		},
		"media.library": {
			queries: MEDIA_LIBRARY_QUERIES,
			checkQuery: checkMediaQuery,
			resultSpecs: MEDIA_RESULT_SPECS,
			mapRefs: mapMediaRefs,
			mapIds: mapMediaIds,
		},
		"media.players": {
			queries: MEDIA_PLAYERS_QUERIES,
			checkQuery: checkMediaQuery,
			resultSpecs: MEDIA_RESULT_SPECS,
			mapRefs: mapMediaRefs,
			mapIds: mapMediaIds,
		},
		"spoken.library": {
			queries: SPOKEN_LIBRARY_QUERIES,
			checkQuery: checkSpokenQuery,
			resultSpecs: SPOKEN_RESULT_SPECS,
			mapRefs: mapSpokenRefs,
			mapIds: mapSpokenIds,
		},
		"video.library": {
			queries: VIDEO_LIBRARY_QUERIES,
			checkQuery: checkVideoQuery,
			resultSpecs: VIDEO_RESULT_SPECS,
			mapRefs: mapVideoRefs,
			mapIds: mapVideoIds,
		},
		"tv.live": {
			queries: TV_LIVE_QUERIES,
			checkQuery: checkVideoQuery,
			resultSpecs: VIDEO_RESULT_SPECS,
			mapRefs: mapVideoRefs,
			mapIds: mapVideoIds,
		},
		// No queries: cameras are state; the entry prefixes ids and maps still refs.
		"camera.stream": {
			queries: [],
			checkQuery: () => "camera.stream has no queries",
			resultSpecs: {},
			mapRefs: mapCameraRefs,
			mapIds: mapCameraIds,
		},
		// No queries: what an assistant does is state. The entry makes its picture refs URLs.
		"assistant.presence": {
			queries: [],
			checkQuery: () => "assistant.presence has no queries",
			resultSpecs: {},
			mapRefs: mapAssistantRefs,
			mapIds: (_where, _query, value) => value,
		},
		// No queries: entities are state; the entry prefixes their ids.
		entities: {
			queries: [],
			checkQuery: () => "entities has no queries",
			resultSpecs: {},
			mapIds: mapEntityIds,
		},
		// No queries: lists are state. The entry gives state ids their provider prefix.
		lists: {
			queries: [],
			checkQuery: () => "lists has no queries",
			resultSpecs: {},
			mapIds: mapListsIds,
		},
		// Nor have timer lists.
		timers: {
			queries: [],
			checkQuery: () => "timers has no queries",
			resultSpecs: {},
			mapIds: mapTimersIds,
		},
		// Nor have reminders.
		reminders: {
			queries: [],
			checkQuery: () => "reminders has no queries",
			resultSpecs: {},
			mapIds: mapRemindersIds,
		},
	};

export const QUERY_LIMITS = {
	/** Largest result, in bytes of JSON. */
	maxResultBytes: 4 * 1024 * 1024,
	timeoutMs: 10_000,
	inFlightPerInstance: 4,
} as const;
