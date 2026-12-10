/**
 * Every provider's lists, side by side (design 8.4). Unlike other capabilities, consumers see
 * all `lists` providers at once (`plugins.merged.lists`), each with its own staleness. A Lists
 * app whose configured widget maps `lists` (ADR-029) sees exactly the instances it resolves to.
 */
import type { ListsState, ShoppingList } from "@skyhold/sdk";
import { computed, shallowRef, type ComputedRef, type ShallowRef } from "vue";
import { useClient, useCoreState } from "../../bridge/useCore";
import { useInstanceEntries, useWidgetSources } from "../../capabilities";

export interface ShownList {
	provider: string;
	list: ShoppingList;
	stale: boolean;
	updatedAt: number;
}

/**
 * The list the glance showed when it was tapped, for the Lists app that tap opens: it starts
 * there and clears it.
 */
export function useOpenOnList(): ShallowRef<string | null> {
	const client = useClient();
	let hint = openOn.get(client);
	if (!hint) openOn.set(client, (hint = shallowRef(null)));
	return hint;
}
/** One per connection to a core: a page has one, tests have several. */
const openOn = new WeakMap<object, ShallowRef<string | null>>();

interface Entry {
	provider: string;
	data: ListsState;
	stale: boolean;
	updatedAt: number;
}

export function useLists(): ComputedRef<ShownList[]> {
	const merged = useCoreState<Record<string, Entry>>(
		"plugins.merged.lists",
		{},
	);
	const sources = useWidgetSources();
	const byInstance = useInstanceEntries();
	const entries = computed((): Entry[] => {
		const mapped = sources.value.lists;
		if (!mapped) return Object.values(merged.value);
		return mapped
			.map((id) => byInstance.value[id]?.lists as Entry | undefined)
			.filter((e): e is Entry => !!e);
	});
	return computed(() =>
		entries.value
			.sort((a, b) => (a.provider < b.provider ? -1 : 1))
			.flatMap((entry) =>
				entry.data.lists.map((list) => ({
					provider: entry.provider,
					list,
					stale: entry.stale,
					updatedAt: entry.updatedAt,
				})),
			),
	);
}
