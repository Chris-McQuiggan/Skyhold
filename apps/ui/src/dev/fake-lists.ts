/**
 * A fake `lists` provider for the browser development harness and UI tests. It keeps its lists
 * in memory and applies the `lists.*` commands the core routes to it, as a real provider would.
 */
import {
	PluginError,
	type ListsState,
	type PluginDefinition,
	type ShoppingList,
} from "@skyhold/sdk";

export function fakeListsPlugin(
	options: { readOnly?: boolean; now?: () => string } = {},
): PluginDefinition {
	const now = options.now ?? (() => new Date().toISOString());
	let nextId = 100;
	const lists: ShoppingList[] = [
		{
			id: "shopping",
			name: "Shopping",
			kind: "shopping",
			groups: [
				{ id: "veg", name: "Fruit and veg", order: 1 },
				{ id: "dairy", name: "Dairy", order: 2 },
			],
			items: [
				{
					id: "1",
					text: "Leeks",
					checked: false,
					position: 0,
					group: "veg",
					sources: ["Chicken and leek pie"],
				},
				{ id: "2", text: "Milk", checked: false, position: 1, group: "dairy" },
				{ id: "3", text: "Butter", checked: true, position: 2, group: "dairy" },
				{ id: "4", text: "Bin bags", checked: false, position: 3 },
			],
		},
		{
			id: "jobs",
			name: "Jobs",
			kind: "todo",
			...(options.readOnly ? { readOnly: true } : {}),
			items: [
				{
					id: "5",
					text: "Book the boiler service",
					checked: false,
					position: 0,
				},
			],
		},
	];
	let publish: (state: ListsState) => void = () => {};
	const emit = () =>
		publish({ version: 1, lists: structuredClone(lists), updatedAt: now() });
	const find = (args: unknown) => {
		const { list, item } = args as { list: string; item?: string };
		const l = lists.find((x) => x.id === list);
		if (!l) throw new PluginError("unknown-list", "No such list");
		const i =
			item === undefined ? undefined : l.items.find((x) => x.id === item);
		if (item !== undefined && !i)
			throw new PluginError("unknown-item", "No such item");
		return { l, i };
	};
	return {
		pluginId: "dev-lists",
		version: "0.0.0",
		provides: ["lists"],
		commands: {
			"lists.add": (args) => {
				const { l } = find(args);
				l.items.push({
					id: String(nextId++),
					text: (args as { text: string }).text,
					checked: false,
					position: Math.max(-1, ...l.items.map((i) => i.position)) + 1,
				});
				emit();
			},
			"lists.check": (args) => {
				find(args).i!.checked = true;
				emit();
			},
			"lists.uncheck": (args) => {
				find(args).i!.checked = false;
				emit();
			},
			"lists.remove": (args) => {
				const { l, i } = find(args);
				l.items.splice(l.items.indexOf(i!), 1);
				emit();
			},
		},
		start(ctx) {
			publish = (state) => ctx.publish("lists", state);
			emit();
		},
	};
}
