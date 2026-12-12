/**
 * `lists` capability, schema version 1 (design 8.4, ADR-023, capability catalog).
 *
 * Provider-neutral shopping and to-do lists. A provider publishes `ListsState` through
 * `state.update`; lists are small, so they are state rather than queries. Changes arrive at the
 * provider as the core commands `lists.add`, `lists.check`, `lists.uncheck` and `lists.remove`,
 * routed to it as `command.invoke` with the provider's own ids (ADR-023).
 *
 * Ids are the provider's own. Consumers see list, item and group ids prefixed with the provider
 * instance (`mealie/<id>`) and pass them back that way; the core adds and strips the prefix
 * (ADR-020).
 */

import { isObj } from "./check";
import {
	bool,
	check,
	exactly,
	id,
	instant,
	lines,
	list,
	num,
	oneOf,
	refine,
	opt,
	text,
	type Spec,
} from "./project";

export const LISTS_SCHEMA_VERSION = 1;

export const LISTS_LIMITS = {
	lists: 50,
	itemsPerList: 500,
	groupsPerList: 100,
	text: 200,
	sourcesPerItem: 10,
} as const;

/** A heading items are grouped under, for example a Mealie label ("Dairy"). */
export interface ListGroup {
	id: string;
	name: string;
	/** Ascending; groups without an order follow, by name. */
	order?: number;
}

export interface ListItem {
	id: string;
	/** Display text, plain. */
	text: string;
	checked: boolean;
	/** Ascending order within the list as the provider keeps it. */
	position: number;
	/** A group id of the same list. */
	group?: string;
	/** Where the item came from, for example recipe names, shown small. */
	sources?: string[];
	/** Further plain-text detail (a to-do item's description). */
	note?: string;
}

export interface ShoppingList {
	id: string;
	name: string;
	kind: "shopping" | "todo";
	/** True when the provider cannot change it; the `lists.*` commands are then refused. */
	readOnly?: boolean;
	groups?: ListGroup[];
	items: ListItem[];
}

export interface ListsState {
	version: typeof LISTS_SCHEMA_VERSION;
	lists: ShoppingList[];
	updatedAt: string;
}

/** The commands a provider receives, with its own ids (ADR-023). */
export const LIST_COMMANDS = [
	"lists.add",
	"lists.check",
	"lists.uncheck",
	"lists.remove",
] as const;
export type ListCommandId = (typeof LIST_COMMANDS)[number];

export interface ListCommandArgs {
	"lists.add": { list: string; text: string };
	"lists.check": { list: string; item: string };
	"lists.uncheck": { list: string; item: string };
	"lists.remove": { list: string; item: string };
}

/**
 * Check lists state against its spec (ADR-041): the problem that refuses it, or null. Invalid
 * optional values are not problems: the core drops them.
 */
export function checkListsState(data: unknown): string | null {
	return check(LISTS_STATE_SPEC, data);
}

/** Pass every list, item and group id through `fn` (ADR-020 provider prefixes). */
export function mapListsIds(
	where: "state" | "params" | "result",
	_query: string,
	value: unknown,
	fn: (id: string) => string,
): unknown {
	if (where !== "state" || !isObj(value) || !Array.isArray(value.lists))
		return value;
	const state = value as unknown as ListsState;
	return {
		...state,
		lists: state.lists.map((list) => ({
			...list,
			id: fn(list.id),
			...(list.groups
				? { groups: list.groups.map((g) => ({ ...g, id: fn(g.id) })) }
				: {}),
			items: list.items.map((item) => ({
				...item,
				id: fn(item.id),
				...(item.group !== undefined ? { group: fn(item.group) } : {}),
			})),
		})),
	};
}

/**
 * Items in display order (design 8.4): unchecked first, grouped by group order then name with
 * ungrouped items last, by position within a group; checked items after, by position.
 */
export function sortListItems(list: ShoppingList): ListItem[] {
	const groups = new Map((list.groups ?? []).map((g) => [g.id, g]));
	const rank = (item: ListItem) => {
		const g = item.group !== undefined ? groups.get(item.group) : undefined;
		return g ? [0, g.order ?? Number.MAX_SAFE_INTEGER, g.name] : [1, 0, ""];
	};
	return [...list.items].sort((a, b) => {
		if (a.checked !== b.checked) return a.checked ? 1 : -1;
		if (!a.checked) {
			const [ga, oa, na] = rank(a) as [number, number, string];
			const [gb, ob, nb] = rank(b) as [number, number, string];
			if (ga !== gb) return ga - gb;
			if (oa !== ob) return oa - ob;
			if (na !== nb) return na < nb ? -1 : 1;
		}
		return a.position - b.position;
	});
}

// ---- Projection (ADR-041) -------------------------------------------------------------------

const LIST_ID_MAX = 200;

const listSpec = refine<ShoppingList>(
	{
		id: id(LIST_ID_MAX),
		name: text(),
		kind: oneOf({ shopping: true, todo: true }),
		readOnly: opt(bool),
		groups: opt(
			list(
				{ id: id(LIST_ID_MAX), name: text(), order: opt(num()) },
				LISTS_LIMITS.groupsPerList,
			),
		),
		items: list(
			{
				id: id(LIST_ID_MAX),
				text: text(LISTS_LIMITS.text * 5),
				checked: bool,
				position: num(),
				group: opt(id(LIST_ID_MAX)),
				sources: opt(list(text(), LISTS_LIMITS.sourcesPerItem)),
				note: opt(lines()),
			},
			LISTS_LIMITS.itemsPerList,
		),
	},
	(l, drop) => {
		// An item's group must be one of the list's own; otherwise the item is shown ungrouped.
		const groups = new Set((l.groups ?? []).map((g) => g.id));
		l.items.forEach((item, i) => {
			if (item.group !== undefined && !groups.has(item.group))
				drop(`/items/${i}/group`);
		});
		return null;
	},
);

export const LISTS_STATE_SPEC: Spec<ListsState> = refine<ListsState>(
	{
		version: exactly(LISTS_SCHEMA_VERSION),
		lists: list(listSpec, LISTS_LIMITS.lists),
		updatedAt: instant(),
	},
	(state) =>
		new Set(state.lists.map((l) => l.id)).size === state.lists.length
			? null
			: "list ids must be unique",
);
