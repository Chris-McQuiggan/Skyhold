/**
 * Shopping lists (`lists`): the lists this instance shows, polled every five minutes, and every
 * 30 seconds for ten minutes after a change from the hub; and the commands that change them,
 * including adding a recipe's ingredients.
 */
import { PluginError, type ListsState } from "@skyhold/sdk";
import type { Connection } from "./connection";
import {
	shoppingList,
	type MIngredient,
	type MPage,
	type MShoppingItem,
	type MShoppingList,
} from "./mapping";
import type { Recipes } from "./recipes";

const LISTS_SLOW_MS = 5 * 60_000;
export const LISTS_FAST_MS = 30_000;
/** Polling stays fast this long after a list change from the hub. */
const LISTS_FAST_FOR_MS = 10 * 60_000;

export class Lists {
	private lists = new Map<string, MShoppingList>();
	private fastUntil = 0;
	private lastPoll = 0;

	constructor(
		private readonly conn: Connection,
		private readonly recipes: Recipes,
	) {}

	/** Whether the lists are due a poll. */
	due(): boolean {
		const now = this.conn.now();
		const interval = now < this.fastUntil ? LISTS_FAST_MS : LISTS_SLOW_MS;
		return now - this.lastPoll >= interval - 1000;
	}

	async refresh(): Promise<void> {
		const { api, ctx, householdId } = this.conn;
		if (!ctx || !api) return;
		const settings = this.conn.s;
		this.lastPoll = this.conn.now();
		const summaries = await api.get<
			MPage<{ id: string; householdId?: string }>
		>("/api/households/shopping/lists", { perPage: -1 });
		const chosen = summaries.items
			.filter(
				(l) => !householdId || !l.householdId || l.householdId === householdId,
			)
			.filter((l) => settings.lists === "all" || settings.lists.includes(l.id))
			.slice(0, 50);
		const full = await Promise.all(
			chosen.map((l) =>
				api.get<MShoppingList>(`/api/households/shopping/lists/${l.id}`),
			),
		);
		this.lists = new Map(full.map((l) => [l.id, l]));
		const state: ListsState = {
			version: 1,
			lists: full.map(shoppingList),
			updatedAt: new Date(this.conn.now()).toISOString(),
		};
		ctx.publish("lists", state);
	}

	/** `lists.add`: a new item at the end of the list. */
	async add(args: unknown): Promise<void> {
		const { list } = this.item(args);
		const position =
			Math.max(-1, ...list.listItems.map((i) => Number(i.position) || 0)) + 1;
		await this.conn.call("Adding an item", (a) =>
			a.send("POST", "/api/households/shopping/items", {
				shoppingListId: list.id,
				note: (args as { text: string }).text,
				checked: false,
				position,
			}),
		);
		await this.afterChange();
	}

	async setChecked(args: unknown, checked: boolean): Promise<void> {
		const { item } = this.item(args);
		await this.conn.call("Changing an item", async (a) => {
			// The update replaces the whole item, so write back its current fields.
			const current = await a.get<MShoppingItem>(
				`/api/households/shopping/items/${item!.id}`,
			);
			await a.send("PUT", `/api/households/shopping/items/${item!.id}`, {
				...current,
				checked,
			});
		});
		await this.afterChange();
	}

	async remove(args: unknown): Promise<void> {
		const { item } = this.item(args);
		await this.conn.call("Removing an item", (a) =>
			a.send("DELETE", `/api/households/shopping/items/${item!.id}`),
		);
		await this.afterChange();
	}

	/** The plugin's own command: a recipe's ingredients, or some of them, onto a list. */
	async addRecipe(args: unknown): Promise<{ added: number }> {
		const a = args as {
			recipe: string;
			list: string;
			scale?: number;
			ingredients?: string[];
		};
		const recipeId = this.conn.strip(a.recipe);
		const listId = this.conn.strip(a.list);
		if (!this.lists.has(listId))
			throw new PluginError("unknown-list", "No such shopping list");
		const raw = await this.recipes.raw(recipeId);
		const all: MIngredient[] = raw.recipeIngredient ?? [];
		const chosen = a.ingredients
			? all.filter((i, n) => a.ingredients!.includes(i.referenceId ?? `i${n}`))
			: all;
		const usable = chosen.filter(
			(i) => !i.title || i.food || i.note || i.display,
		);
		await this.conn.call("Adding a recipe to a list", (mealie) =>
			mealie.send("POST", `/api/households/shopping/lists/${listId}/recipe`, [
				{
					recipeId: raw.id,
					recipeIncrementQuantity: a.scale ?? 1,
					recipeIngredients: usable,
				},
			]),
		);
		await this.afterChange();
		return { added: usable.length };
	}

	/** The list and item a `lists.*` command names; an unknown one is refused. */
	private item(args: unknown): { list: MShoppingList; item?: MShoppingItem } {
		const { list, item } = args as { list: string; item?: string };
		const l = this.lists.get(list);
		if (!l) throw new PluginError("unknown-list", "No such shopping list");
		const i =
			item === undefined ? undefined : l.listItems.find((x) => x.id === item);
		if (item !== undefined && !i)
			throw new PluginError("unknown-item", "No such item");
		return { list: l, ...(i ? { item: i } : {}) };
	}

	private async afterChange(): Promise<void> {
		this.fastUntil = this.conn.now() + LISTS_FAST_FOR_MS;
		await this.refresh().catch((e) => this.conn.failed(e, "Refreshing lists"));
	}
}
