<script setup lang="ts">
/**
 * The Recipe widget's home, browse, plan and search views (docs/plugins/mealie.md, "Recipe
 * widget: home and browse"). Everything here reads the `recipes` capability; opening a recipe
 * is the parent's job, and so is keeping which list of recipes shows, since it may come from
 * someone who asked by voice. Navigation (the tabs, or Back from results) is at the bottom, within
 * reach; the content scrolls above it.
 */
import { CALLED_LIMIT, type RecipeResults } from "@skyhold/core";
import {
	recipesCalled,
	type Organiser,
	type PlanEntry,
	type RecipeFilter,
	type RecipeSummary,
	type RecipesState,
} from "@skyhold/sdk";
import { SkyButton, SkyScrollArea, SkyTabs, SkyToggle } from "@skyhold/ui-kit";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useCapability } from "../../capabilities";
import { useSettings } from "../../settings";
import TextField from "../TextField.vue";
import { useSideNav } from "../context";
import { useListed } from "../useListed";
import RecipeCard from "./RecipeCard.vue";
import { useRecipeQuery } from "./useRecipes";

const props = defineProps<{
	/** What was searched for or browsed: its recipes show in place of the tabs. */
	results?: RecipeResults;
}>();
const emit = defineEmits<{
	open: [recipe: string, scale?: number];
	list: [results?: RecipeResults];
}>();
const { t } = useI18n();
const sideNav = useSideNav();
const settings = useSettings();
const query = useRecipeQuery();
const recipes = useCapability("recipes");
const state = computed<RecipesState | null>(() => recipes.data.value);

type Tab = "home" | "browse" | "plan" | "search";
const tab = ref<Tab>("home");
const tabs = computed(() => [
	{ id: "home", label: t("widgets.recipe.tabs.home") },
	{ id: "browse", label: t("widgets.recipe.tabs.browse") },
	{ id: "plan", label: t("widgets.recipe.tabs.plan") },
	{ id: "search", label: t("widgets.recipe.tabs.search") },
]);

const failed = ref(false);
const today = () => Temporal.Now.plainDateISO(settings.value.timeZone);
const dayName = (date: string) =>
	Temporal.PlainDate.from(date).toLocaleString(settings.value.locale, {
		weekday: "long",
		day: "numeric",
		month: "short",
	});
const mealName = (meal: string) => t(`widgets.recipe.meals.${meal}`);

// ---- Home ---------------------------------------------------------------------------------

const week = ref<PlanEntry[]>([]);
const made = ref<RecipeSummary[]>([]);
const added = ref<RecipeSummary[]>([]);
async function loadHome() {
	const start = today().add({ days: 1 });
	const [plan, recent] = await Promise.all([
		query("recipes.plan", {
			start: start.toString(),
			end: start.add({ days: 6 }).toString(),
		}),
		query("recipes.recent", {}),
	]);
	failed.value = !plan.ok && !recent.ok;
	week.value = plan.ok ? plan.result.entries.filter((e) => !e.endDate) : [];
	made.value = recent.ok ? recent.result.made : [];
	added.value = recent.ok ? recent.result.added : [];
}

// ---- Browse and search --------------------------------------------------------------------

const found = ref<RecipeSummary[]>([]);
const next = ref<string | undefined>();
const loading = ref(false);
/** Tells one list from another: the snapshot it comes from is a new object at each change. */
const searched = computed(() => JSON.stringify(props.results?.filter));
async function runSearch(more = false) {
	const filter = props.results?.filter;
	if (!filter) return;
	const current = searched.value;
	loading.value = true;
	failed.value = false;
	const outcome = await query("recipes.search", {
		...filter,
		limit: filter.name === undefined ? 24 : CALLED_LIMIT,
		...(more && next.value ? { cursor: next.value } : {}),
	});
	// Something else is searched for by now.
	if (current !== searched.value) return;
	loading.value = false;
	failed.value = !outcome.ok;
	if (!outcome.ok) return;
	const before = more ? found.value : [];
	// Something of an earlier page may come again.
	const had = new Set(before.map(({ id }) => id));
	const items = outcome.result.items.filter(({ id }) => !had.has(id));
	found.value = [...before, ...items];
	next.value = filter.name === undefined ? outcome.result.next : undefined;
}
watch(
	searched,
	() => {
		found.value = [];
		next.value = undefined;
		void runSearch();
	},
	{ immediate: true },
);
/** By name: those that someone may mean, which are the ones they were asked about. */
const listed = computed(() => {
	const name = props.results?.filter.name;
	return name === undefined ? found.value : recipesCalled(name, found.value);
});
useListed(() => listed.value);
const browse = (filter: RecipeFilter, name: string) =>
	emit("list", { filter, name });

/** Organisers shown before "Show all": the most used, so a long tag list stays tidy. */
const BROWSE_FIRST = 12;
const expanded = ref(new Set<string>());
const organiserGroups = computed(() => {
	const o = state.value?.organisers;
	if (!o) return [];
	const group = (
		key: "category" | "cookbook" | "tag" | "tool",
		list: Organiser[],
	) => {
		// Organisers with no recipes are left out.
		const used = list.filter((i) => i.count === undefined || i.count > 0);
		const byName = [...used].sort((a, b) =>
			a.name.localeCompare(b.name, settings.value.locale),
		);
		const open = expanded.value.has(key) || used.length <= BROWSE_FIRST;
		const top = [...used]
			.sort((a, b) => (b.count ?? 0) - (a.count ?? 0))
			.slice(0, BROWSE_FIRST)
			.sort((a, b) => a.name.localeCompare(b.name, settings.value.locale));
		return {
			key,
			title: t(`widgets.recipe.organisers.${key}`),
			items: open ? byName : top,
			total: used.length,
			more: !open,
			canCollapse: expanded.value.has(key) && used.length > BROWSE_FIRST,
		};
	};
	return [
		group("cookbook", o.cookbooks),
		group("category", o.categories),
		group("tag", o.tags),
		group("tool", o.tools),
	].filter((g) => g.total > 0);
});
function toggleGroup(key: string) {
	const next = new Set(expanded.value);
	if (next.has(key)) next.delete(key);
	else next.add(key);
	expanded.value = next;
}

const text = ref("");
const quick = ref(false);
function search() {
	const f: RecipeFilter = {};
	if (text.value.trim()) f.text = text.value.trim();
	if (quick.value) f.maxTotalMinutes = 30;
	browse(f, text.value.trim());
}

// ---- Plan ---------------------------------------------------------------------------------

const plan = ref<PlanEntry[]>([]);
async function loadPlan() {
	const monday = today().subtract({ days: today().dayOfWeek - 1 });
	const outcome = await query("recipes.plan", {
		start: monday.toString(),
		end: monday.add({ days: 13 }).toString(),
	});
	failed.value = !outcome.ok;
	plan.value = outcome.ok ? outcome.result.entries : [];
}
const planDays = computed(() => {
	const byDay = new Map<string, PlanEntry[]>();
	const longer: PlanEntry[] = [];
	for (const e of plan.value) {
		if (e.endDate) {
			longer.push(e);
			continue;
		}
		const list = byDay.get(e.date) ?? [];
		list.push(e);
		byDay.set(e.date, list);
	}
	return {
		longer,
		days: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)),
	};
});

watch(
	() => (props.results ? "results" : tab.value),
	(shows) => {
		if (shows === "plan") void loadPlan();
		if (shows === "home") void loadHome();
	},
	{ immediate: true },
);

const openEntry = (e: PlanEntry) =>
	e.recipe && emit("open", e.recipe.id, e.scale);
</script>

<template>
	<div class="home" :class="{ 'side-nav': sideNav }">
		<p v-if="recipes.stale.value || failed" class="home__notice">
			{{ t("widgets.recipe.unavailable") }}
		</p>

		<SkyScrollArea class="home__body">
			<!-- Results of browsing or searching replace the tab's content. -->
			<section v-if="results">
				<h3>{{ results.name }}</h3>
				<p v-if="!listed.length && !failed" class="home__empty">
					{{ t(`widgets.recipe.${loading ? "searching" : "noResults"}`) }}
				</p>
				<div class="home__grid">
					<RecipeCard
						v-for="r in listed"
						:key="r.id"
						:recipe="r"
						@open="emit('open', r.id)"
					/>
				</div>
				<SkyButton
					v-if="next"
					:label="t('widgets.recipe.more')"
					:disabled="loading"
					@click="runSearch(true)"
				/>
			</section>

			<template v-else-if="tab === 'home'">
				<section>
					<h3>{{ t("widgets.recipe.today") }}</h3>
					<p v-if="!state?.today.length" class="home__empty">
						{{ t("widgets.recipe.nothingPlanned") }}
					</p>
					<div class="home__grid">
						<template v-for="e in state?.today ?? []" :key="e.id">
							<RecipeCard
								v-if="e.recipe"
								:recipe="e.recipe"
								:note="mealName(e.meal)"
								@open="openEntry(e)"
							/>
							<div v-else class="home__text-entry">
								<small>{{ mealName(e.meal) }}</small>
								<span>{{ e.title }}</span>
							</div>
						</template>
					</div>
				</section>
				<section v-if="week.length">
					<h3>{{ t("widgets.recipe.thisWeek") }}</h3>
					<div class="home__grid">
						<template v-for="e in week" :key="e.id">
							<RecipeCard
								v-if="e.recipe"
								:recipe="e.recipe"
								:note="`${dayName(e.date)} · ${mealName(e.meal)}`"
								@open="openEntry(e)"
							/>
						</template>
					</div>
				</section>
				<section v-if="made.length">
					<h3>{{ t("widgets.recipe.recentlyMade") }}</h3>
					<div class="home__grid">
						<RecipeCard
							v-for="r in made"
							:key="r.id"
							:recipe="r"
							@open="emit('open', r.id)"
						/>
					</div>
				</section>
				<section v-if="added.length">
					<h3>{{ t("widgets.recipe.recentlyAdded") }}</h3>
					<div class="home__grid">
						<RecipeCard
							v-for="r in added"
							:key="r.id"
							:recipe="r"
							@open="emit('open', r.id)"
						/>
					</div>
				</section>
			</template>

			<template v-else-if="tab === 'browse'">
				<div class="home__chips">
					<SkyButton
						v-if="state?.features.favourites"
						icon="heart"
						:label="t('widgets.recipe.favourites')"
						@click="
							browse({ favourites: true }, t('widgets.recipe.favourites'))
						"
					/>
				</div>
				<section v-for="g in organiserGroups" :key="g.key">
					<h3>{{ g.title }}</h3>
					<div class="home__chips">
						<SkyButton
							v-for="o in g.items"
							:key="o.id"
							:label="o.count !== undefined ? `${o.name} (${o.count})` : o.name"
							@click="browse({ [g.key]: o.id }, o.name)"
						/>
						<SkyButton
							v-if="g.more || g.canCollapse"
							variant="quiet"
							:label="
								g.more
									? t('common.showAll', { count: g.total })
									: t('common.showFewer')
							"
							@click="toggleGroup(g.key)"
						/>
					</div>
				</section>
			</template>

			<template v-else-if="tab === 'plan'">
				<section v-if="planDays.longer.length">
					<h3>{{ t("widgets.recipe.allWeek") }}</h3>
					<div class="home__grid">
						<template v-for="e in planDays.longer" :key="e.id">
							<RecipeCard
								v-if="e.recipe"
								:recipe="e.recipe"
								:note="mealName(e.meal)"
								@open="openEntry(e)"
							/>
							<div v-else class="home__text-entry">
								<small>{{ mealName(e.meal) }}</small>
								<span>{{ e.title }}</span>
							</div>
						</template>
					</div>
				</section>
				<p v-if="plan.length === 0" class="home__empty">
					{{ t("widgets.recipe.nothingPlanned") }}
				</p>
				<section v-for="[date, entries] in planDays.days" :key="date">
					<h3>{{ dayName(date) }}</h3>
					<div class="home__grid">
						<template v-for="e in entries" :key="e.id">
							<RecipeCard
								v-if="e.recipe"
								:recipe="e.recipe"
								:note="mealName(e.meal)"
								@open="openEntry(e)"
							/>
							<div v-else class="home__text-entry">
								<small>{{ mealName(e.meal) }}</small>
								<span>{{ e.title }}</span>
								<small v-if="e.text">{{ e.text }}</small>
							</div>
						</template>
					</div>
				</section>
			</template>

			<form v-else class="home__search" @submit.prevent="search">
				<TextField
					v-model="text"
					type="search"
					:maxlength="100"
					:label="t('widgets.recipe.searchLabel')"
					:placeholder="t('widgets.recipe.searchLabel')"
					:enter-label="t('widgets.recipe.tabs.search')"
					@enter="search"
				/>
				<SkyToggle v-model="quick" :label="t('widgets.recipe.quick')" />
				<SkyButton
					variant="primary"
					icon="search"
					:label="t('widgets.recipe.tabs.search')"
					@click="search"
				/>
			</form>
		</SkyScrollArea>
		<nav class="home__nav" :class="{ 'side-nav__nav': sideNav }">
			<SkyButton
				v-if="results"
				class="side-nav__labelled"
				icon="chevronStart"
				:label="t('widgets.recipe.back')"
				@click="emit('list')"
			/>
			<SkyTabs
				v-else
				v-model="tab"
				:tabs="tabs"
				:vertical="sideNav"
				:label="t('widgets.recipe.choose')"
			/>
		</nav>
	</div>
</template>

<style scoped>
.home {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
	block-size: 100%;
	min-block-size: 0;
}
.home__body {
	flex: 1;
}
.home__body h3 {
	margin-block: var(--sky-space-2) var(--sky-space-1);
	font-size: var(--sky-text-body);
	color: var(--sky-text-muted);
}
.home__nav {
	display: flex;
	flex-wrap: wrap;
	gap: var(--sky-hit-gap);
	padding-block-start: var(--sky-space-1);
	border-block-start: 1px solid var(--sky-border);
}
.home__grid {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(min(100%, 420px), 1fr));
	gap: var(--sky-space-1);
	margin-block-end: var(--sky-space-2);
}
.home__chips {
	display: flex;
	flex-wrap: wrap;
	gap: var(--sky-hit-gap);
}
.home__text-entry {
	display: flex;
	flex-direction: column;
	justify-content: center;
	min-block-size: var(--sky-hit-min);
	padding: var(--sky-space-1) var(--sky-space-2);
	border: 2px dashed var(--sky-border);
	border-radius: var(--sky-radius-m);
	font-size: var(--sky-text-body);
}
.home__text-entry small,
.home__empty {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
.home__notice {
	margin: 0;
	padding: var(--sky-space-1) var(--sky-space-2);
	border-radius: var(--sky-radius-s);
	background: var(--sky-warning-bg);
	color: var(--sky-warning-text);
	font-size: var(--sky-text-body);
}
.home__search {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--sky-hit-gap);
}
</style>
