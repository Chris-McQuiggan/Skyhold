/**
 * Recipes (`recipes`): the state with organisers and today's meal plan, recipes fetched from
 * Mealie and kept on disk so an open recipe survives an outage, the queries, and the timers
 * suggested for the step on show.
 */
import {
	PluginError,
	type PlanEntry,
	type Recipe,
	type RecipeFilter,
	type RecipesState,
	type RestQuery,
} from "@skyhold/sdk";
import type { DiskCache } from "@skyhold/sdk/disk-cache";
import type { Connection } from "./connection";
import { durationsFromText, type FoundDuration } from "./durations";
import {
	organisers,
	planEntry,
	recipe as mapRecipe,
	recipeSummary,
	type MPage,
	type MPlanEntry,
	type MRecipe,
	type MRecipeSummary,
} from "./mapping";

type Organiser = { id: string; name: string; recipeCount?: number };

export class Recipes {
	/** Fetched recipes on disk; none in tests that do not need it. */
	cache: DiskCache | null = null;
	/** Mealie recipes this run has fetched, for timer suggestions and adding to lists. */
	private readonly recent = new Map<string, MRecipe>();
	/** The day the state's meal plan is for. */
	private day = "";

	constructor(private readonly conn: Connection) {}

	/** Whether the state is due: the day changed, or `expire` was called. */
	due(): boolean {
		return this.conn.today() !== this.day;
	}

	/** The next poll refreshes the state. */
	expire(): void {
		this.day = "";
	}

	async refresh(): Promise<void> {
		const { api, ctx } = this.conn;
		if (!ctx || !api) return;
		const today = this.conn.today();
		const all = { perPage: -1 };
		const [categories, tags, tools, cookbooks, plan] = await Promise.all([
			api.get<MPage<Organiser>>("/api/organizers/categories", all),
			api.get<MPage<Organiser>>("/api/organizers/tags", all),
			api.get<MPage<Organiser>>("/api/organizers/tools", all),
			api.get<MPage<{ id: string; name: string }>>(
				"/api/households/cookbooks",
				all,
			),
			this.plan(today, today),
		]);
		this.day = today;
		const state: RecipesState = {
			version: 1,
			features: {
				stepDurations: true,
				favourites: true,
				cookbooks: true,
				tools: true,
			},
			organisers: {
				categories: organisers(categories.items),
				tags: organisers(tags.items),
				tools: organisers(tools.items),
				cookbooks: organisers(cookbooks.items),
			},
			today: plan.slice(0, 20),
			updatedAt: new Date(this.conn.now()).toISOString(),
		};
		ctx.publish("recipes", state);
	}

	async plan(start: string, end: string): Promise<PlanEntry[]> {
		const page = await this.conn.api!.get<MPage<MPlanEntry>>(
			"/api/households/mealplans",
			{
				start_date: start,
				end_date: end,
				include_week_entries: true,
				perPage: 200,
				orderBy: "date",
				orderDirection: "asc",
			},
		);
		return page.items
			.map(planEntry)
			.filter((e): e is PlanEntry => e !== null)
			.sort(
				(a, b) =>
					Number(!a.endDate) - Number(!b.endDate) ||
					a.date.localeCompare(b.date),
			);
	}

	/** A recipe from Mealie, or from the disk cache while Mealie cannot answer. */
	async get(id: string): Promise<Recipe> {
		const { recent, cache } = this;
		try {
			const raw = await this.conn.call("Fetching a recipe", (a) =>
				a.get<MRecipe>(`/api/recipes/${encodeURIComponent(id)}`),
			);
			recent.set(raw.id, raw);
			if (recent.size > 50) recent.delete(recent.keys().next().value!);
			await cache?.put(
				`${raw.id}.json`,
				new TextEncoder().encode(JSON.stringify({ at: this.conn.now(), raw })),
			);
			return mapRecipe(raw);
		} catch (error) {
			const cached = await cache?.get(`${id}.json`);
			if (!cached) throw error;
			const { at, raw } = JSON.parse(new TextDecoder().decode(cached)) as {
				at: number;
				raw: MRecipe;
			};
			recent.set(raw.id, raw);
			const gone = (error as PluginError).code === "not-found";
			// A recipe deleted in Mealie resumes from the cache once, then is forgotten.
			if (gone) await cache?.delete(`${id}.json`);
			return {
				...mapRecipe(raw),
				cachedAt: new Date(at).toISOString(),
				...(gone ? { gone: true } : {}),
			};
		}
	}

	/** Mealie's own recipe, fetched unless this run already has it. */
	async raw(id: string): Promise<MRecipe> {
		if (!this.recent.has(id)) await this.get(id);
		const raw = this.recent.get(id);
		if (!raw) throw new PluginError("not-found", "Recipe not found");
		return raw;
	}

	async search(
		params: RecipeFilter & { cursor?: string; limit?: number },
	): Promise<{
		items: ReturnType<typeof recipeSummary>[];
		next?: string;
		total?: number;
	}> {
		const { conn } = this;
		const page = Math.max(1, Number(params.cursor ?? 1) || 1);
		const filters: string[] = [];
		if (params.maxTotalMinutes)
			filters.push(
				`totalTimeSeconds > 0 AND totalTimeSeconds <= ${Math.round(params.maxTotalMinutes * 60)}`,
			);
		if (params.favourites) {
			const favs = await conn.call("Reading favourites", (a) =>
				a.get<{ ratings: Array<{ recipeId: string; isFavorite: boolean }> }>(
					"/api/users/self/favorites",
				),
			);
			const ids = favs.ratings
				.filter((r) => r.isFavorite)
				.map((r) => r.recipeId);
			if (ids.length === 0) return { items: [], total: 0 };
			filters.push(`id IN [${ids.map((id) => JSON.stringify(id)).join(", ")}]`);
		}
		const query: RestQuery = {
			page,
			perPage: params.limit ?? 24,
			orderBy: "name",
			orderDirection: "asc",
			search: params.text?.trim() || undefined,
			categories: params.category ? [params.category] : undefined,
			tags: params.tag ? [params.tag] : undefined,
			tools: params.tool ? [params.tool] : undefined,
			cookbook: params.cookbook,
			households: conn.households(),
			queryFilter: filters.length ? filters.join(" AND ") : undefined,
		};
		const result = await conn.call("Searching recipes", (a) =>
			a.get<MPage<MRecipeSummary>>("/api/recipes", query),
		);
		return {
			items: result.items.map(recipeSummary),
			total: result.total,
			...(result.page < result.total_pages
				? { next: String(result.page + 1) }
				: {}),
		};
	}

	/** Recently made and recently added recipes. */
	async latest() {
		const { conn } = this;
		const list = (orderBy: string, filter?: string) =>
			conn.call("Reading recent recipes", (a) =>
				a.get<MPage<MRecipeSummary>>("/api/recipes", {
					page: 1,
					perPage: 12,
					orderBy,
					orderDirection: "desc",
					...(filter ? { queryFilter: filter } : {}),
					households: conn.households(),
				}),
			);
		const [made, added] = await Promise.all([
			list("lastMade", "lastMade IS NOT NULL"),
			list("createdAt"),
		]);
		return {
			made: made.items.map(recipeSummary),
			added: added.items.map(recipeSummary),
		};
	}

	/** The step on show: suggest a timer for each duration it gives. */
	async showing(params: { recipe: string; step: string }) {
		const { ctx, settings } = this.conn;
		if (!settings) return {};
		const raw = await this.raw(params.recipe);
		const mapped = mapRecipe(raw);
		const index = mapped.steps.findIndex((s) => s.id === params.step);
		const step = mapped.steps[index];
		if (!step) return {};
		// A structured duration is the step's one timer; otherwise each one found in the text.
		const found: FoundDuration[] = step.durationSeconds
			? [{ seconds: step.durationSeconds }]
			: settings.textDurations
				? durationsFromText(step.text)
				: [];
		found.forEach((d, n) => {
			const range = d.upToSeconds
				? ` · ${Math.round(d.seconds / 60)}–${Math.round(d.upToSeconds / 60)} min`
				: "";
			const part = found.length > 1 ? ` (${n + 1})` : "";
			const tail = ` · ${index + 1}${part}${range}`;
			const name =
				mapped.name.length + tail.length > 40
					? `${mapped.name.slice(0, Math.max(1, 39 - tail.length))}…`
					: mapped.name;
			ctx!.suggestTimer({
				durationMs: d.seconds * 1000,
				label: `${name}${tail}`,
				origin: { recipe: params.recipe, step: step.id },
			});
		});
		return {};
	}
}
