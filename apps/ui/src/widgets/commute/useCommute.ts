/**
 * What a Commute element shows (ADR-034). Its app says, for each page, which sources (the core
 * resolves them to `widgets.sources`) and which of their items (`widgets.items`). Chosen items keep
 * their place while they are not available; nothing outside the choice is ever shown.
 */
import {
	COMMUTE_PAGES,
	commutePages,
	type CommutePageId,
	type ConfiguredWidget,
	type SourceItem,
} from "@skyhold/core";
import type {
	DepartureBoard,
	TransitLine,
	TransitStatus,
	TransitDepartures,
	TravelTime,
} from "@skyhold/sdk";
import { computed } from "vue";
import { useCoreState } from "../../bridge/useCore";
import {
	instanceEntry,
	useInstanceEntries,
	useWidgetSources,
} from "../../capabilities";
import { useWidget } from "../context";

interface Entry<T> {
	provider: string;
	data: T;
	stale: boolean;
	updatedAt: number;
}

/** One thing on a page. `item` is null while a chosen one is not available. */
export interface Shown<T> {
	key: string;
	id: string;
	item: T | null;
	/** When its data is from, while its source is not working. */
	staleSince: number | null;
}

export type Destination = TravelTime["destinations"][number];

export function shownItems<T>(
	entries: ReadonlyArray<Entry<T[]>>,
	idOf: (item: T) => string,
	chosen: readonly SourceItem[] | undefined,
): Array<Shown<T>> {
	const all = entries.flatMap((e) =>
		e.data.map((item) => ({
			key: `${e.provider}/${idOf(item)}`,
			id: idOf(item),
			item,
			staleSince: e.stale ? e.updatedAt : null,
		})),
	);
	if (!chosen) return all;
	const byKey = new Map(all.map((s) => [s.key, s]));
	return chosen.map(({ instance, id }) => {
		const key = `${instance}/${id}`;
		return byKey.get(key) ?? { key, id, item: null, staleSince: null };
	});
}

export function useCommute() {
	const { instance, options } = useWidget();
	const sources = useWidgetSources();
	const byInstance = useInstanceEntries();
	const items = useCoreState<Record<string, SourceItem[]>>(
		`widgets.items.${instance.value.id}`,
		{},
	);
	const configured = useCoreState<Record<string, ConfiguredWidget>>(
		"settings.widgets",
		{},
	);
	const merged = {
		"travel.time": useCoreState<Record<string, Entry<unknown>>>(
			"plugins.merged.travel.time",
			{},
		),
		"transit.status": useCoreState<Record<string, Entry<unknown>>>(
			"plugins.merged.transit.status",
			{},
		),
		"transit.departures": useCoreState<Record<string, Entry<unknown>>>(
			"plugins.merged.transit.departures",
			{},
		),
	};
	type Capability = keyof typeof merged;

	function shown<D, T>(
		capability: Capability,
		list: (data: D) => T[],
		idOf: (item: T) => string,
	) {
		return computed(() => {
			const mapped = sources.value[capability];
			const entries = (
				mapped
					? mapped.map((id) =>
							instanceEntry<D>(byInstance.value, id, capability),
						)
					: // Every source, in a steady order whichever updated last.
						Object.values(merged[capability].value).sort((a, b) =>
							a.provider < b.provider ? -1 : 1,
						)
			).filter((e): e is Entry<D> => !!e);
			return shownItems(
				entries.map((e) => ({ ...e, data: list(e.data) })),
				idOf,
				items.value[capability],
			);
		});
	}

	const times = shown<TravelTime, Destination>(
		"travel.time",
		(d) => d.destinations,
		(d) => d.id ?? d.name,
	);
	const status = shown<TransitStatus, TransitLine>(
		"transit.status",
		(d) => d.lines,
		(l) => l.id,
	);
	const departures = shown<TransitDepartures, DepartureBoard>(
		"transit.departures",
		(d) => d.boards,
		(b) => b.id,
	);
	const counts = computed<Record<CommutePageId, number>>(() => ({
		times: times.value.length,
		status: status.value.length,
		departures: departures.value.length,
	}));

	const app = computed(
		() =>
			configured.value[
				(options.value.app as readonly string[] | undefined)?.[0] ??
					instance.value.type
			],
	);
	/** The chosen app was removed. */
	const gone = computed(() => !app.value);
	const pages = computed(() =>
		commutePages(options.value).filter((p) => {
			// With the carousel off the page is shown whatever it has.
			if (options.value.carousel === false) return true;
			if (counts.value[p] > 0) return true;
			// A page whose app names sources for it keeps its place while they are away.
			const { capability } = COMMUTE_PAGES[p];
			const m = app.value?.sources[capability];
			return (
				!app.value?.items?.[capability] &&
				!!m &&
				m.mode !== "default" &&
				m.instances.length > 0
			);
		}),
	);
	return { times, status, departures, pages, gone };
}
