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

import { isNum, isObj, isStr } from "./check";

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

const isId = (v: unknown): v is string =>
	isStr(v) && v.length > 0 && v.length <= 200;

function checkItem(item: unknown, groups: Set<string>): string | null {
	if (!isObj(item)) return "item must be an object";
	if (!isId(item.id)) return "item needs an id";
	if (!isStr(item.text) || item.text.length > LISTS_LIMITS.text * 5)
		return "item needs text";
	if (typeof item.checked !== "boolean") return "item needs checked";
	if (!isNum(item.position)) return "item needs a position";
	if (
		item.group !== undefined &&
		!(isStr(item.group) && groups.has(item.group))
	)
		return "item group must be one of the list's groups";
	if (
		item.sources !== undefined &&
		!(
			Array.isArray(item.sources) &&
			item.sources.length <= LISTS_LIMITS.sourcesPerItem &&
			item.sources.every(isStr)
		)
	)
		return "item sources must be strings";
	if (item.note !== undefined && !isStr(item.note))
		return "item note must be a string";
	return null;
}

function checkList(list: unknown): string | null {
	if (!isObj(list)) return "list must be an object";
	if (!isId(list.id)) return "list needs an id";
	if (!isStr(list.name)) return "list needs a name";
	if (list.kind !== "shopping" && list.kind !== "todo")
		return "list kind must be shopping or todo";
	if (list.readOnly !== undefined && typeof list.readOnly !== "boolean")
		return "readOnly must be a boolean";
	const groups = new Set<string>();
	if (list.groups !== undefined) {
		if (
			!Array.isArray(list.groups) ||
			list.groups.length > LISTS_LIMITS.groupsPerList
		)
			return `at most ${LISTS_LIMITS.groupsPerList} groups`;
		for (const g of list.groups) {
			if (!isObj(g) || !isId(g.id) || !isStr(g.name))
				return "group needs an id and a name";
			if (g.order !== undefined && !isNum(g.order))
				return "group order must be a number";
			groups.add(g.id);
		}
	}
	if (
		!Array.isArray(list.items) ||
		list.items.length > LISTS_LIMITS.itemsPerList
	)
		return `list needs at most ${LISTS_LIMITS.itemsPerList} items`;
	for (const item of list.items) {
		const problem = checkItem(item, groups);
		if (problem) return problem;
	}
	return null;
}

export function checkListsState(data: unknown): string | null {
	if (!isObj(data)) return "data must be an object";
	if (data.version !== LISTS_SCHEMA_VERSION)
		return `version must be ${LISTS_SCHEMA_VERSION}`;
	if (!Array.isArray(data.lists) || data.lists.length > LISTS_LIMITS.lists)
		return `needs at most ${LISTS_LIMITS.lists} lists`;
	const ids = new Set<string>();
	for (const list of data.lists) {
		const problem = checkList(list);
		if (problem) return problem;
		const id = (list as ShoppingList).id;
		if (ids.has(id)) return "list ids must be unique";
		ids.add(id);
	}
	if (!isStr(data.updatedAt)) return "needs updatedAt";
	return null;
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
