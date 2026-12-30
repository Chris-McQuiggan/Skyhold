<script setup lang="ts">
/**
 * One recipe: the overview (image, times, servings, ingredients with ticks) and cooking (one step
 * at a time with its ingredients and a timer offer). Docs: docs/plugins/mealie.md, "Recipe widget:
 * overview" and "cooking". Everything the widget must keep for resuming is in the snapshot the
 * parent saves; this component reports changes with `save`.
 */
import {
	ingredientLine,
	resumeStep,
	stepIngredients,
	type Recipe,
	type ShoppingList,
} from "@skyhold/sdk";
import type { ShownRecipe, TimerSuggestion } from "@skyhold/core";
import { SkyButton, SkyDialog, SkyIcon, SkyScrollArea } from "@skyhold/ui-kit";
import { computed, inject, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../../bridge/useCore";
import { formatAge } from "../../capabilities";
import { useSettings } from "../../settings";
import { useNow } from "../../time";
import { useLists } from "../lists/useLists";
import { WIDGET_CONTEXT } from "../context";
import MarkdownText from "./MarkdownText.vue";
import { formatDuration } from "./model";
import { useToast } from "../../toast";
import { useRecipeQuery } from "./useRecipes";

const props = defineProps<{ snapshot: ShownRecipe; widgetId: string }>();
const emit = defineEmits<{ save: [snapshot: ShownRecipe]; back: [] }>();
const { t } = useI18n();
const settings = useSettings();
const now = useNow();
const invoke = useInvoke();
const query = useRecipeQuery();

const recipe = ref<Recipe | null>(null);
const imageBroken = ref(false);
const error = ref<string | null>(null);
const changed = ref(false);

async function load() {
	error.value = null;
	const outcome = await query("recipes.get", { recipe: props.snapshot.recipe });
	if (!outcome.ok) {
		error.value = outcome.code;
		return;
	}
	recipe.value = outcome.result;
	if (props.snapshot.view === "cooking") {
		const at = resumeStep(
			outcome.result,
			props.snapshot.stepId,
			props.snapshot.stepIndex,
		);
		changed.value = at.changed;
		if (at.changed)
			save({ stepIndex: at.index, stepId: outcome.result.steps[at.index]?.id });
	}
}
watch(() => props.snapshot.recipe, load, { immediate: true });

function save(patch: Partial<ShownRecipe>) {
	const next: ShownRecipe = { ...props.snapshot, ...patch };
	for (const k of Object.keys(next) as Array<keyof ShownRecipe>)
		if (next[k] === undefined) delete next[k];
	emit("save", next);
}

// ---- Scale and ticks ----------------------------------------------------------------------

const scale = computed(() => props.snapshot.scale ?? 1);
const MULTIPLIERS = [0.5, 1, 2, 3];
const servings = computed(() =>
	recipe.value?.servings
		? Math.round(recipe.value.servings * scale.value * 10) / 10
		: null,
);
function changeServings(delta: number) {
	const base = recipe.value?.servings;
	if (!base) return;
	const next = Math.max(1, (servings.value ?? base) + delta);
	save({ scale: next / base });
}
const ticked = computed(() => new Set(props.snapshot.ticked ?? []));
function tick(id: string) {
	const next = new Set(ticked.value);
	if (next.has(id)) next.delete(id);
	else next.add(id);
	save({ ticked: [...next] });
}
const line = (i: Recipe["ingredients"][number]) =>
	ingredientLine(i, scale.value, settings.value.locale);

// ---- Cooking ------------------------------------------------------------------------------

const cooking = computed(() => props.snapshot.view === "cooking");
/**
 * Grown into the stretch zone (design 8.2): the title and step are read up there, and everything
 * that can be touched stays below, in reach. Too little to read in is left to the usual layout.
 */
/** The step is too long to read up there, so it is also below, where it scrolls. */
const liftedBox = ref<HTMLElement | null>(null);
const tooLong = ref(false);
const readOnlyPx = inject(WIDGET_CONTEXT, null)?.readOnlyPx ?? ref(0);
const READ_MIN_PX = 160;
const lifted = computed(
	() => readOnlyPx.value >= READ_MIN_PX && !showAll.value,
);
const index = computed(() =>
	Math.min(
		props.snapshot.stepIndex ?? 0,
		Math.max(0, (recipe.value?.steps.length ?? 1) - 1),
	),
);
const step = computed(() => recipe.value?.steps[index.value]);
const showAll = ref(false);
// Someone may move on by voice while every step shows: then that step is what they want to see.
watch(index, () => (showAll.value = false));
const forStep = computed(() =>
	recipe.value && step.value ? stepIngredients(recipe.value, step.value) : [],
);
watch(
	[lifted, () => step.value?.id, readOnlyPx, liftedBox],
	() => {
		const box = liftedBox.value;
		tooLong.value = !!box && box.scrollHeight > box.clientHeight + 1;
	},
	{ flush: "post", immediate: true },
);
function goTo(i: number) {
	const s = recipe.value?.steps[i];
	if (!s) return;
	showAll.value = false;
	save({ view: "cooking", stepIndex: i, stepId: s.id });
}
function startCooking() {
	changed.value = false;
	goTo(props.snapshot.stepIndex ?? 0);
}
/** Back to the recipe's overview; the widget no longer holds the view. */
function stopCooking() {
	showAll.value = false;
	save({ view: "overview" });
}
/** The dish is made: the next time begins at the first step, with nothing got out. */
function done() {
	showAll.value = false;
	save({
		view: "overview",
		stepId: undefined,
		stepIndex: undefined,
		ticked: undefined,
	});
}

// The provider is told which step shows, and may offer a timer for it (design 4.5).
watch(
	[cooking, () => step.value?.id],
	([isCooking, id]) => {
		if (isCooking && id)
			void query("recipes.showing", {
				recipe: props.snapshot.recipe,
				step: id,
			});
	},
	{ immediate: true },
);
const suggestions = useCoreState<Record<string, TimerSuggestion>>(
	"timers.suggestions",
	{},
);
/** Every timer offered for this step, in the order the step mentions them (Mealie D2). */
const offers = computed(() =>
	Object.values(suggestions.value)
		.filter(
			(s) =>
				s.status === "offered" &&
				s.origin.recipe === props.snapshot.recipe &&
				s.origin.step === step.value?.id,
		)
		.sort((a, b) => a.createdAt - b.createdAt),
);
const startTimer = (offer: TimerSuggestion) =>
	invoke("timer.suggestion.accept", {
		suggestionId: offer.id,
		widgetId: props.widgetId,
	});

// ---- Add to shopping list (D4) ------------------------------------------------------------

const instances = useCoreState<
	Record<
		string,
		{
			pluginId: string;
			webPages?: boolean;
			webWidgets?: Array<{ name: string }>;
		}
	>
>("plugins.instances", {});
const provider = computed(() => props.snapshot.recipe.split("/")[0] ?? "");
const allLists = useLists();
const targetLists = computed<ShoppingList[]>(() =>
	instances.value[provider.value]?.pluginId === "mealie"
		? allLists.value
				.filter(
					(l) => l.provider === provider.value && !l.list.readOnly && !l.stale,
				)
				.map((l) => l.list)
		: [],
);
/** The provider's own web app can show this recipe (Mealie D1), to edit it there. */
const hasPage = computed(() => instances.value[provider.value]?.webPages);
const pageApp = computed(
	() =>
		(instances.value[provider.value]?.webWidgets ?? [])[0]?.name ??
		provider.value,
);
async function openPage() {
	const result = await invoke("web.open-item", {
		id: props.snapshot.recipe,
		from: props.widgetId,
	});
	if (result.status !== "ok")
		toast(t("widgets.recipe.openFailed"), "recipe.open-page");
}
const adding = ref(false);
const toast = useToast();
async function addTo(list: ShoppingList) {
	if (!recipe.value) return;
	const chosen = recipe.value.ingredients
		.filter((i) => !ticked.value.has(i.ref))
		.map((i) => i.ref);
	const result = await invoke("plugin.mealie.add-recipe-to-list", {
		instanceId: provider.value,
		recipe: props.snapshot.recipe,
		list: list.id,
		scale: scale.value,
		ingredients: chosen,
	});
	adding.value = false;
	toast(
		result.status === "ok"
			? t("widgets.recipe.added", { list: list.name })
			: t("widgets.recipe.addFailed"),
		"recipe.add-to-list",
	);
}

const time = (seconds?: number, text?: string) =>
	seconds ? formatDuration(seconds, settings.value.locale) : text;
</script>

<template>
	<div class="recipe">
		<div v-if="error && !recipe" class="recipe__notice" role="alert">
			<p>{{ t("widgets.recipe.loadFailed") }}</p>
			<div class="recipe__row">
				<SkyButton icon="retry" :label="t('common.retry')" @click="load" />
				<SkyButton :label="t('widgets.recipe.back')" @click="emit('back')" />
			</div>
		</div>
		<p v-else-if="!recipe" class="recipe__muted">
			{{ t("widgets.recipe.loading") }}
		</p>

		<template v-else>
			<p v-if="recipe.gone" class="recipe__notice">
				{{ t("widgets.recipe.gone") }}
			</p>
			<p v-else-if="recipe.cachedAt" class="recipe__notice">
				{{
					t("widgets.recipe.cached", {
						age: formatAge(
							Date.parse(recipe.cachedAt),
							now.epochMilliseconds,
							settings.locale,
						),
					})
				}}
			</p>
			<p v-if="changed" class="recipe__notice">
				{{ t("widgets.recipe.changed") }}
			</p>

			<!-- Cooking: one step at a time. Ingredients start-side, timers end-side, navigation last. -->
			<div v-if="cooking && step" class="recipe__cook">
				<!-- Read only: no control, and nothing that scrolls, may be up here. -->
				<div
					v-if="lifted"
					ref="liftedBox"
					:data-too-long="tooLong || undefined"
					class="recipe__lifted"
					data-recipe-lifted
					:style="{ blockSize: `${readOnlyPx}px` }"
				>
					<header class="recipe__cook-head">
						<h2 class="recipe__title">{{ recipe.name }}</h2>
						<span class="recipe__muted">
							{{
								t("widgets.recipe.step", {
									step: index + 1,
									total: recipe.steps.length,
								})
							}}
						</span>
					</header>
					<h3 v-if="step.section" class="recipe__section">
						{{ step.section }}
					</h3>
					<MarkdownText class="recipe__step" :source="step.text" />
				</div>
				<header v-else class="recipe__cook-head">
					<h2 class="recipe__title">{{ recipe.name }}</h2>
					<span class="recipe__muted">
						{{
							t("widgets.recipe.step", {
								step: index + 1,
								total: recipe.steps.length,
							})
						}}
					</span>
				</header>
				<div
					class="recipe__cook-body"
					:class="{ 'recipe__cook-body--timers': offers.length }"
				>
					<SkyScrollArea v-if="showAll" class="recipe__cook-text">
						<ol class="recipe__all">
							<li v-for="(s, i) in recipe.steps" :key="s.id">
								<button
									type="button"
									class="recipe__step-link"
									:aria-current="i === index ? 'step' : undefined"
									@click="goTo(i)"
								>
									<strong v-if="s.section">{{ s.section }}</strong>
									<MarkdownText :source="s.text" />
								</button>
							</li>
						</ol>
					</SkyScrollArea>
					<SkyScrollArea v-else class="recipe__cook-text">
						<template v-if="!lifted || tooLong">
							<h3 v-if="step.section" class="recipe__section">
								{{ step.section }}
							</h3>
							<MarkdownText class="recipe__step" :source="step.text" />
						</template>
						<template
							v-if="index === recipe.steps.length - 1 && recipe.notes.length"
						>
							<h3 class="recipe__section">{{ t("widgets.recipe.notes") }}</h3>
							<div v-for="(n, i) in recipe.notes" :key="i" class="recipe__note">
								<strong v-if="n.title">{{ n.title }}</strong>
								<MarkdownText :source="n.text" />
							</div>
						</template>
					</SkyScrollArea>
					<SkyScrollArea class="recipe__cook-ingredients">
						<h3 class="recipe__section">
							{{ t("widgets.recipe.forThisStep") }}
						</h3>
						<p v-if="forStep.length === 0" class="recipe__muted">
							{{ t("widgets.recipe.noIngredients") }}
						</p>
						<ul class="recipe__ingredients">
							<li v-for="i in forStep" :key="i.ref">{{ line(i).text }}</li>
						</ul>
					</SkyScrollArea>
					<SkyScrollArea v-if="offers.length" class="recipe__cook-timers">
						<div class="recipe__offer">
							<SkyButton
								v-for="o in offers"
								:key="o.id"
								variant="shared"
								icon="timer"
								:label="
									t('widgets.recipe.startTimer', {
										time: formatDuration(o.durationMs / 1000, settings.locale),
									})
								"
								@click="startTimer(o)"
							/>
						</div>
					</SkyScrollArea>
				</div>
				<div class="recipe__row recipe__nav">
					<!-- The step is kept, so Start carries on from it. -->
					<SkyButton
						class="recipe__exit"
						icon="recipe"
						:label="t('widgets.recipe.toRecipe')"
						data-recipe-exit
						@click="stopCooking"
					/>
					<SkyButton
						:label="
							showAll
								? t('widgets.recipe.thisStep')
								: t('widgets.recipe.allSteps')
						"
						icon="list"
						@click="showAll = !showAll"
					/>
					<SkyButton
						icon="chevronStart"
						:label="t('widgets.recipe.previous')"
						:disabled="index === 0"
						@click="goTo(index - 1)"
					/>
					<SkyButton
						v-if="index < recipe.steps.length - 1"
						variant="primary"
						icon="chevronEnd"
						:label="t('widgets.recipe.next')"
						@click="goTo(index + 1)"
					/>
					<SkyButton
						v-else
						variant="primary"
						icon="check"
						:label="t('widgets.recipe.done')"
						@click="done"
					/>
				</div>
			</div>

			<!-- Overview -->
			<template v-else>
				<SkyScrollArea class="recipe__scroll">
					<div class="recipe__top">
						<img
							v-if="recipe.image && !imageBroken"
							class="recipe__image"
							:src="recipe.image.screen"
							alt=""
							@error="imageBroken = true"
						/>
						<div>
							<h2 class="recipe__title">{{ recipe.name }}</h2>
							<MarkdownText
								v-if="recipe.description"
								class="recipe__muted"
								:source="recipe.description"
							/>
							<dl class="recipe__times">
								<template v-if="recipe.prepSeconds || recipe.prepText">
									<dt>{{ t("widgets.recipe.prep") }}</dt>
									<dd>{{ time(recipe.prepSeconds, recipe.prepText) }}</dd>
								</template>
								<template v-if="recipe.cookSeconds || recipe.cookText">
									<dt>{{ t("widgets.recipe.cook") }}</dt>
									<dd>{{ time(recipe.cookSeconds, recipe.cookText) }}</dd>
								</template>
								<template v-if="recipe.totalSeconds || recipe.totalText">
									<dt>{{ t("widgets.recipe.total") }}</dt>
									<dd>{{ time(recipe.totalSeconds, recipe.totalText) }}</dd>
								</template>
								<template v-if="recipe.yield">
									<dt>{{ t("widgets.recipe.makes") }}</dt>
									<dd>{{ recipe.yield }}</dd>
								</template>
							</dl>
							<p v-if="recipe.source" class="recipe__muted">
								{{ t("widgets.recipe.source", { source: recipe.source }) }}
							</p>
						</div>
					</div>

					<div class="recipe__row recipe__scale">
						<template v-if="recipe.servings">
							<SkyButton
								icon="minus"
								icon-only
								:label="t('widgets.recipe.fewer')"
								:disabled="(servings ?? 1) <= 1"
								@click="changeServings(-1)"
							/>
							<span class="recipe__servings">
								{{
									t(
										"widgets.recipe.servings",
										{ count: servings },
										servings ?? 1,
									)
								}}
							</span>
							<SkyButton
								icon="plus"
								icon-only
								:label="t('widgets.recipe.moreServings')"
								@click="changeServings(1)"
							/>
						</template>
						<template v-else>
							<SkyButton
								v-for="m in MULTIPLIERS"
								:key="m"
								:label="`${m === 0.5 ? '½' : m}×`"
								:pressed="scale === m"
								@click="save({ scale: m })"
							/>
						</template>
					</div>

					<h3 class="recipe__section">{{ t("widgets.recipe.ingredients") }}</h3>
					<ul class="recipe__ingredients recipe__ingredients--ticks">
						<template v-for="(i, n) in recipe.ingredients" :key="i.ref">
							<li
								v-if="
									i.section && i.section !== recipe.ingredients[n - 1]?.section
								"
								class="recipe__ingredient-section"
							>
								{{ i.section }}
							</li>
							<li>
								<button
									type="button"
									role="checkbox"
									class="recipe__tick"
									:aria-checked="ticked.has(i.ref)"
									@click="tick(i.ref)"
								>
									<span class="recipe__box"
										><SkyIcon v-if="ticked.has(i.ref)" name="check" :size="28"
									/></span>
									<span>
										{{ line(i).text }}
										<small
											v-if="!line(i).scaled && scale !== 1"
											class="recipe__muted"
										>
											({{ t("widgets.recipe.notScaled") }})
										</small>
									</span>
								</button>
							</li>
						</template>
					</ul>
				</SkyScrollArea>
				<div class="recipe__row recipe__nav">
					<SkyButton
						icon="chevronStart"
						:label="t('widgets.recipe.back')"
						@click="emit('back')"
					/>
					<SkyButton
						v-if="hasPage"
						icon="openExternal"
						:label="t('widgets.recipe.openPage', { app: pageApp })"
						data-recipe-open-page
						@click="openPage"
					/>
					<SkyButton
						v-if="targetLists.length"
						icon="list"
						:label="t('widgets.recipe.addToListShort')"
						@click="adding = true"
					/>
					<SkyButton
						v-if="recipe.steps.length"
						variant="primary"
						icon="play"
						:label="t('widgets.recipe.startCooking')"
						@click="startCooking"
					/>
				</div>
				<SkyDialog
					:open="adding"
					:title="t('widgets.recipe.addToList')"
					@close="adding = false"
				>
					<p>{{ t("widgets.recipe.addHint") }}</p>
					<div class="recipe__row">
						<SkyButton
							v-for="l in targetLists"
							:key="l.id"
							:label="l.name"
							@click="addTo(l)"
						/>
						<SkyButton :label="t('common.cancel')" @click="adding = false" />
					</div>
				</SkyDialog>
			</template>
		</template>
	</div>
</template>

<style scoped>
.recipe {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
	block-size: 100%;
	min-block-size: 0;
}
.recipe__scroll {
	flex: 1;
}
.recipe__title {
	margin: 0;
	font-size: var(--sky-text-heading);
}
.recipe__cook-head {
	display: flex;
	flex-wrap: wrap;
	align-items: baseline;
	gap: var(--sky-space-2);
}
.recipe__step {
	font-size: var(--sky-text-large);
	line-height: 1.35;
}
.recipe__muted {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
.recipe__notice {
	margin: 0;
	padding: var(--sky-space-1) var(--sky-space-2);
	border-radius: var(--sky-radius-s);
	background: var(--sky-warning-bg);
	color: var(--sky-warning-text);
	font-size: var(--sky-text-body);
}
.recipe__section {
	margin-block: var(--sky-space-2) var(--sky-space-1);
	font-size: var(--sky-text-body);
	color: var(--sky-text-muted);
}
.recipe__row {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--sky-hit-gap);
}
.recipe__nav {
	justify-content: flex-end;
}
/* Apart from Previous, so neither is pressed for the other. */
.recipe__exit {
	margin-inline-end: auto;
}
/* A size container, so the cooking layout follows the zone it was given, not the panel. */
.recipe__cook {
	container: recipe-cook / size;
	display: flex;
	flex: 1;
	flex-direction: column;
	gap: var(--sky-space-2);
	min-block-size: 0;
}
.recipe__cook > .recipe__cook-head,
.recipe__cook > .recipe__nav {
	flex: none;
}
/*
 * Every part scrolls by itself, so a long step or ingredient list never pushes the navigation
 * out of the frame.
 */
.recipe__cook-body {
	display: grid;
	flex: 1;
	grid-template:
		"text text" minmax(0, 1fr)
		"ingredients timers" fit-content(50%) / minmax(0, 1fr) minmax(0, 1fr);
	gap: var(--sky-space-2) var(--sky-space-3);
	min-block-size: 0;
}
.recipe__cook-text {
	grid-area: text;
}
.recipe__cook-timers {
	grid-area: timers;
	align-self: end;
	max-block-size: 100%;
}
.recipe__cook-ingredients {
	grid-area: ingredients;
}
.recipe__cook-ingredients .recipe__section {
	margin-block-start: 0;
}
/* Too short to stack (the shared zone): the parts sit side by side. */
@container recipe-cook (block-size < 520px) {
	.recipe__cook-head {
		flex-wrap: nowrap;
	}
	.recipe__cook-head .recipe__title {
		overflow: hidden;
		font-size: var(--sky-text-large);
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.recipe__cook-head .recipe__muted {
		flex: none;
	}
	.recipe__cook-body {
		grid-template: "ingredients text" minmax(0, 1fr) / minmax(0, 2fr) minmax(
				0,
				3fr
			);
	}
	.recipe__cook-body--timers {
		grid-template:
			"ingredients text timers" minmax(0, 1fr)
			/ minmax(0, 2fr) minmax(0, 3fr) fit-content(34%);
	}
	.recipe__cook-timers {
		align-self: stretch;
	}
	/* Its icon only, so the navigation keeps to one row; the label stays for screen readers. */
	.recipe__exit {
		padding-inline: 0;
	}
	.recipe__exit :deep(.sky-button__label) {
		position: absolute;
		inline-size: 1px;
		block-size: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
}
.recipe__offer {
	display: flex;
	flex-direction: column;
	gap: var(--sky-hit-gap);
}
.recipe__ingredients {
	margin: 0;
	padding-inline-start: 1.2em;
	font-size: var(--sky-text-body);
}
.recipe__ingredients--ticks {
	padding: 0;
	list-style: none;
}
.recipe__ingredient-section {
	margin-block-start: var(--sky-space-1);
	color: var(--sky-text-muted);
	font-weight: var(--sky-weight-medium);
}
.recipe__tick {
	display: flex;
	align-items: center;
	gap: var(--sky-space-2);
	inline-size: 100%;
	min-block-size: var(--sky-hit-min);
	padding: 0;
	border: 0;
	background: none;
	color: inherit;
	font: inherit;
	text-align: start;
	cursor: pointer;
	touch-action: manipulation;
}
.recipe__lifted {
	flex: none;
	overflow: hidden;
	box-sizing: border-box;
	padding-block-end: var(--sky-space-2);
}
/* A step longer than fits fades out; it is whole, and scrolls, below. */
.recipe__lifted[data-too-long] {
	mask-image: linear-gradient(#000 calc(100% - 48px), transparent);
}
.recipe__box {
	display: inline-flex;
	flex: none;
	align-items: center;
	justify-content: center;
	inline-size: 40px;
	block-size: 40px;
	border: 3px solid var(--sky-border);
	border-radius: var(--sky-radius-s);
}
.recipe__top {
	display: flex;
	flex-wrap: wrap;
	gap: var(--sky-space-3);
}
.recipe__image {
	inline-size: min(100%, 420px);
	aspect-ratio: 4 / 3;
	border-radius: var(--sky-radius-m);
	object-fit: cover;
}
.recipe__times {
	display: grid;
	grid-template-columns: auto 1fr;
	gap: var(--sky-space-1) var(--sky-space-2);
	font-size: var(--sky-text-body);
}
.recipe__times dt {
	color: var(--sky-text-muted);
}
.recipe__times dd {
	margin: 0;
}
.recipe__scale {
	margin-block: var(--sky-space-2);
}
.recipe__servings {
	font-size: var(--sky-text-body);
}
.recipe__all {
	padding-inline-start: 1.4em;
}
.recipe__step-link {
	display: block;
	inline-size: 100%;
	min-block-size: var(--sky-hit-min);
	padding: var(--sky-space-1);
	border: 0;
	border-radius: var(--sky-radius-s);
	background: none;
	color: inherit;
	font: inherit;
	font-size: var(--sky-text-body);
	text-align: start;
	cursor: pointer;
}
.recipe__step-link[aria-current="step"] {
	background: var(--sky-surface-muted);
}
</style>
