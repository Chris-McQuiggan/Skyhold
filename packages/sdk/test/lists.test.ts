import { describe, expect, it } from "vitest";
import {
	acceptCapabilityData,
	checkCapabilityData,
	checkListsState,
	mapListsIds,
	sortListItems,
	type ShoppingList,
} from "../src";

const list: ShoppingList = {
	id: "l1",
	name: "Shopping",
	kind: "shopping",
	groups: [
		{ id: "veg", name: "Vegetables", order: 2 },
		{ id: "dairy", name: "Dairy", order: 1 },
	],
	items: [
		{ id: "a", text: "Carrots", checked: false, position: 3, group: "veg" },
		{ id: "b", text: "Bin bags", checked: false, position: 0 },
		{ id: "c", text: "Milk", checked: true, position: 1, group: "dairy" },
		{ id: "d", text: "Cheese", checked: false, position: 4, group: "dairy" },
		{ id: "e", text: "Butter", checked: false, position: 2, group: "dairy" },
	],
};

describe("lists schema", () => {
	it("accepts a valid state", () => {
		const state = {
			version: 1,
			lists: [list],
			updatedAt: "2026-11-23T08:00:00Z",
		};
		expect(checkListsState(state)).toBeNull();
		expect(checkCapabilityData("lists", state)).toBeNull();
	});

	it("drops an unknown group from an item, and refuses duplicate lists and bad kinds", () => {
		const base = { version: 1, updatedAt: "2026-11-23T08:00:00Z" };
		const accepted = acceptCapabilityData("lists", {
			...base,
			lists: [{ ...list, items: [{ ...list.items[0], group: "nope" }] }],
		});
		expect(accepted).toMatchObject({
			ok: true,
			dropped: ["/lists/0/items/0/group"],
		});
		expect(
			(accepted as { data: { lists: ShoppingList[] } }).data.lists[0]!.items[0],
		).toEqual({ id: "a", text: "Carrots", checked: false, position: 3 });
		expect(checkListsState({ ...base, lists: [list, list] })).toMatch(/unique/);
		expect(
			checkListsState({ ...base, lists: [{ ...list, kind: "x" }] }),
		).toMatch(/kind/);
		expect(checkListsState({ ...base, version: 2, lists: [] })).toMatch(
			/version/,
		);
	});

	it("maps list, group and item ids in state", () => {
		const mapped = mapListsIds(
			"state",
			"",
			{ version: 1, lists: [list], updatedAt: "x" },
			(id) => `p/${id}`,
		) as { lists: ShoppingList[] };
		expect(mapped.lists[0]!.id).toBe("p/l1");
		expect(mapped.lists[0]!.groups!.map((g) => g.id)).toEqual([
			"p/veg",
			"p/dairy",
		]);
		expect(mapped.lists[0]!.items[0]).toMatchObject({
			id: "p/a",
			group: "p/veg",
		});
	});

	it("sorts unchecked items by group order, ungrouped last, then checked", () => {
		expect(sortListItems(list).map((i) => i.text)).toEqual([
			"Butter",
			"Cheese",
			"Carrots",
			"Bin bags",
			"Milk",
		]);
	});
});
