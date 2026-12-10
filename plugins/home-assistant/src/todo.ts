/**
 * Home Assistant to-do lists as the `lists` capability (design 8.4, ADR-023;
 * docs/plugins/home-assistant.md#to-do-lists).
 *
 * Items arrive by the `todo/item/subscribe` WebSocket subscription, which pushes the whole list
 * on every change. Changes are the `todo.add_item`, `todo.update_item` and `todo.remove_item`
 * actions, addressed by item `uid`. A list whose entity lacks a feature is read-only for the
 * commands that need it.
 */
import {
	PluginError,
	type ListItem,
	type ListsState,
	type ShoppingList,
} from "@skyhold/sdk";

/** `TodoListEntityFeature` flags (homeassistant/components/todo/const.py). */
export const TODO_FEATURES = {
	create: 1,
	delete: 2,
	update: 4,
} as const;

export interface HaTodoItem {
	uid?: string | null;
	summary?: string | null;
	status?: "needs_action" | "completed" | null;
	description?: string | null;
	due?: string | null;
}

export interface TodoListInput {
	entity: string;
	name: string;
	features: number;
	items: HaTodoItem[];
}

export function todoList(input: TodoListInput): ShoppingList {
	const items: ListItem[] = [];
	input.items.forEach((item, position) => {
		if (!item.uid || !item.summary) return;
		items.push({
			id: item.uid,
			text: item.summary.slice(0, 1000),
			checked: item.status === "completed",
			position,
			...(item.description ? { note: item.description.slice(0, 1000) } : {}),
		});
	});
	const writable =
		(input.features & TODO_FEATURES.create) !== 0 ||
		(input.features & TODO_FEATURES.update) !== 0 ||
		(input.features & TODO_FEATURES.delete) !== 0;
	return {
		id: input.entity,
		name: input.name.slice(0, 60),
		// Home Assistant's own shopping list integration is the only shopping kind it ships.
		kind: input.entity === "todo.shopping_list" ? "shopping" : "todo",
		...(writable ? {} : { readOnly: true }),
		items: items.slice(0, 500),
	};
}

export function todoState(lists: ShoppingList[], now: string): ListsState {
	return { version: 1, lists, updatedAt: now };
}

export type CallService = (
	service: "add_item" | "update_item" | "remove_item",
	data: Record<string, unknown>,
	entityId: string,
) => Promise<void>;

/** Command handlers for the `lists.*` commands, against the current lists. */
export function todoCommands(
	lists: () => Map<string, TodoListInput>,
	call: CallService,
) {
	const target = (args: unknown, feature: number) => {
		const { list, item } = args as { list: string; item?: string };
		const l = lists().get(list);
		if (!l) throw new PluginError("unknown-list", "No such to-do list");
		if ((l.features & feature) === 0)
			throw new PluginError("read-only", "The list does not allow that change");
		if (item !== undefined && !l.items.some((i) => i.uid === item))
			throw new PluginError("unknown-item", "No such item");
		return { entity: l.entity, item };
	};
	return {
		"lists.add": async (args: unknown) => {
			const { entity } = target(args, TODO_FEATURES.create);
			await call("add_item", { item: (args as { text: string }).text }, entity);
		},
		"lists.check": async (args: unknown) => {
			const { entity, item } = target(args, TODO_FEATURES.update);
			await call("update_item", { item, status: "completed" }, entity);
		},
		"lists.uncheck": async (args: unknown) => {
			const { entity, item } = target(args, TODO_FEATURES.update);
			await call("update_item", { item, status: "needs_action" }, entity);
		},
		"lists.remove": async (args: unknown) => {
			const { entity, item } = target(args, TODO_FEATURES.delete);
			await call("remove_item", { item }, entity);
		},
	};
}
