import { checkListsState } from "@skyhold/sdk";
import { describe, expect, it } from "vitest";
import {
	todoCommands,
	todoList,
	todoState,
	type TodoListInput,
} from "../src/todo";

const input: TodoListInput = {
	entity: "todo.shopping_list",
	name: "Shopping List",
	features: 1 | 2 | 4 | 8,
	items: [
		{ uid: "a", summary: "Milk", status: "needs_action" },
		{
			uid: "b",
			summary: "Eggs",
			status: "completed",
			description: "Free range",
		},
		{ uid: null, summary: "No uid" },
	],
};

describe("to-do lists", () => {
	it("maps items, keeping order and skipping items without a uid", () => {
		const list = todoList(input);
		expect(list).toMatchObject({ id: "todo.shopping_list", kind: "shopping" });
		expect(list.items).toEqual([
			{ id: "a", text: "Milk", checked: false, position: 0 },
			{ id: "b", text: "Eggs", checked: true, position: 1, note: "Free range" },
		]);
		expect(
			checkListsState(todoState([list], "2026-11-23T08:00:00Z")),
		).toBeNull();
	});

	it("marks a list without write features read-only", () => {
		expect(
			todoList({ ...input, entity: "todo.jobs", features: 0 }),
		).toMatchObject({
			kind: "todo",
			readOnly: true,
		});
	});

	it("turns list commands into to-do actions by uid", async () => {
		const calls: unknown[] = [];
		const commands = todoCommands(
			() => new Map([[input.entity, input]]),
			async (service, data, entity) => {
				calls.push([service, data, entity]);
			},
		);
		await commands["lists.add"]({ list: input.entity, text: "Bread" });
		await commands["lists.check"]({ list: input.entity, item: "a" });
		await commands["lists.uncheck"]({ list: input.entity, item: "b" });
		await commands["lists.remove"]({ list: input.entity, item: "a" });
		expect(calls).toEqual([
			["add_item", { item: "Bread" }, "todo.shopping_list"],
			["update_item", { item: "a", status: "completed" }, "todo.shopping_list"],
			[
				"update_item",
				{ item: "b", status: "needs_action" },
				"todo.shopping_list",
			],
			["remove_item", { item: "a" }, "todo.shopping_list"],
		]);
	});

	it("refuses what the entity does not support", async () => {
		const commands = todoCommands(
			() => new Map([[input.entity, { ...input, features: 1 }]]),
			async () => {},
		);
		await expect(
			commands["lists.remove"]({ list: input.entity, item: "a" }),
		).rejects.toMatchObject({ code: "read-only" });
		await expect(
			commands["lists.check"]({ list: "todo.x", item: "a" }),
		).rejects.toMatchObject({ code: "unknown-list" });
	});
});
