<script setup lang="ts">
/**
 * The Photos widget (docs/plugins/immich.md, "Photos widget: browse" and "photo detail"). Bound to
 * the `photos` capability. Its tab, list and open photo are the resume snapshot (design 4.2);
 * it holds the view while a video or its own slideshow plays (design 4.7).
 *
 * A browsed list can play as a slideshow inside the widget (the core runs it, keyed by this
 * widget, without changing the ambient Photos element), and a list from one source (album,
 * person, tag, folder, favourites, memories) can be chosen for the ambient element with
 * `photos.configure`.
 */
import type {
	PhotoAsset,
	PhotoDetail,
	PhotoFilter,
	PhotoSource,
	PhotoSourceKind,
	PhotosQueries,
	PhotosState,
} from "@skyhold/sdk";
import {
	elementIdsOf,
	type LayoutTemplate,
	type SlideshowState,
} from "@skyhold/core";
import {
	SkyButton,
	SkyDialog,
	SkyIcon,
	SkyScrollArea,
	SkyTabs,
} from "@skyhold/ui-kit";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../../bridge/useCore";
import { useCapability, useCapabilityQuery } from "../../capabilities";
import { useSettings } from "../../settings";
import { useSideNav, useWidget } from "../context";
import { useToast } from "../../toast";
import TextField from "../TextField.vue";
import { monthYear } from "./format";
import PhotoGrid from "./PhotoGrid.vue";
import PhotoInfo from "./PhotoInfo.vue";
import PhotoSlideshow from "./PhotoSlideshow.vue";
import PhotoStage from "./PhotoStage.vue";
import PhotoVideo from "./PhotoVideo.vue";

interface Snapshot {
	view?: "tabs" | "list" | "photo" | "slideshow";
	tab?: Tab;
	filter?: PhotoFilter;
	title?: string;
	photo?: string;
	/** Ids of the list the open photo came from, for previous and next. */
	list?: string[];
}
type Tab =
	"timeline" | "albums" | "people" | "places" | "tags" | "folders" | "search";

const { t } = useI18n();
const { instance, saveSnapshot, setHold } = useWidget();
const sideNav = useSideNav();
const settings = useSettings();
const ask = useCapabilityQuery();
const capability = useCapability("photos");
const state = computed<PhotosState | null>(() => capability.data.value);

const snap = computed<Snapshot>(
	() => (instance.value.snapshot as Snapshot) ?? {},
);
const save = (patch: Snapshot) => saveSnapshot({ ...snap.value, ...patch });

async function query<Q extends keyof PhotosQueries>(
	name: Q,
	params: PhotosQueries[Q]["params"],
): Promise<PhotosQueries[Q]["result"] | null> {
	const outcome = await ask<PhotosQueries[Q]["result"]>("photos", name, params);
	failed.value = !outcome.ok;
	return outcome.ok ? outcome.result : null;
}
const failed = ref(false);

// ---- Tabs ---------------------------------------------------------------------------------

const tab = computed<Tab>({
	get: () => snap.value.tab ?? "timeline",
	set: (next) => save({ view: "tabs", tab: next }),
});
const tabs = computed(() => {
	const f = state.value?.features;
	const all: Array<[Tab, boolean]> = [
		["timeline", true],
		["albums", true],
		["people", !!f?.people],
		["places", !!f?.places],
		["tags", !!f?.tags],
		["folders", !!f?.folders],
		["search", true],
	];
	return all
		.filter(([, on]) => on)
		.map(([id]) => ({ id, label: t(`widgets.photo.tabs.${id}`) }));
});
const view = computed(() => snap.value.view ?? "tabs");

const KIND: Partial<Record<Tab, PhotoSourceKind>> = {
	albums: "album",
	people: "person",
	tags: "tag",
	folders: "folder",
};
const sources = computed<PhotoSource[]>(() => {
	const kind = KIND[tab.value];
	return kind
		? (state.value?.sources ?? []).filter((s) => s.kind === kind)
		: [];
});
const special = computed(() =>
	(state.value?.sources ?? []).filter(
		(s) => s.kind === "favourites" || s.kind === "memories",
	),
);
const sourceName = (s: PhotoSource) =>
	s.kind === "favourites"
		? t("widgets.photo.favourites")
		: s.kind === "memories"
			? t("widgets.photo.onThisDay")
			: s.name;
function openSource(s: PhotoSource) {
	save({
		view: "list",
		filter: {
			sources: [
				{
					kind: s.kind,
					...(s.id && !["favourites", "memories"].includes(s.kind)
						? { id: s.id }
						: {}),
				},
			],
		},
		title: sourceName(s),
	});
}

/** The tabs, with Favourites and On this day after Timeline: those open their photos. */
const SPECIAL = "special:";
const navTabs = computed(() => {
	const [first, ...rest] = tabs.value;
	const shortcuts = special.value.map((s) => ({
		id: `${SPECIAL}${s.kind}`,
		label: sourceName(s),
	}));
	return first ? [first, ...shortcuts, ...rest] : shortcuts;
});
const navTab = computed<string>({
	get: () => tab.value,
	set: (next) => {
		const source = next.startsWith(SPECIAL)
			? special.value.find((s) => `${SPECIAL}${s.kind}` === next)
			: undefined;
		if (source) openSource(source);
		else tab.value = next as Tab;
	},
});

type Place = PhotosQueries["photos.places"]["result"]["places"][number];
const places = ref<Place[]>([]);
const months = ref<Array<{ month: string; count: number }>>([]);
watch(
	tab,
	async (next) => {
		if (next === "places")
			places.value = (await query("photos.places", {}))?.places ?? [];
		if (next === "timeline")
			months.value = (await query("photos.timeline", {}))?.months ?? [];
	},
	{ immediate: true },
);
const placeLabel = (p: Place) => p.city ?? p.region ?? p.country;
const placeDepth = (p: Place) => (p.city ? 2 : p.region ? 1 : 0);
function openPlace(p: Place) {
	save({
		view: "list",
		filter: {
			place: {
				country: p.country,
				...(p.region ? { region: p.region } : {}),
				...(p.city ? { city: p.city } : {}),
			},
		},
		title: placeLabel(p),
	});
}
function openMonth(month: string) {
	const start = Temporal.PlainYearMonth.from(month);
	save({
		view: "list",
		filter: {
			from: start.toPlainDate({ day: 1 }).toString(),
			to: start.toPlainDate({ day: start.daysInMonth }).toString(),
		},
		title: monthLabel(month),
	});
}
/** The timeline's scrubber: a place among the months, oldest at the start. */
const scrub = ref<number | null>(null);
const scrubbed = computed(() => {
	const all = [...months.value].reverse();
	return all[scrub.value ?? all.length - 1];
});
function scrubTo(event: Event) {
	scrub.value = Number((event.target as HTMLInputElement).value);
}
function openScrubbed() {
	if (scrubbed.value) openMonth(scrubbed.value.month);
}
const monthLabel = (month: string) =>
	// A whole date, so it follows the language's own order ("August 2024").
	Temporal.PlainYearMonth.from(month)
		.toPlainDate({ day: 1 })
		.toLocaleString(settings.value.locale, {
			month: "long",
			year: "numeric",
		});

// ---- Search -------------------------------------------------------------------------------

const text = ref("");
const from = ref("");
const to = ref("");
function search() {
	const filter: PhotoFilter = {};
	if (text.value.trim() && state.value?.features.textSearch)
		filter.text = text.value.trim();
	if (from.value) filter.from = from.value;
	if (to.value) filter.to = to.value;
	save({
		view: "list",
		filter,
		title: text.value.trim() || t("widgets.photo.tabs.search"),
	});
}

// ---- List ---------------------------------------------------------------------------------

const assets = ref<PhotoAsset[]>([]);
const next = ref<string | undefined>();
const loading = ref(false);
async function loadList(more = false) {
	loading.value = true;
	const result = await query("photos.list", {
		...(snap.value.filter ?? {}),
		limit: 60,
		...(more && next.value ? { cursor: next.value } : {}),
	});
	loading.value = false;
	if (!result) return;
	assets.value = more ? [...assets.value, ...result.assets] : result.assets;
	next.value = result.nextCursor;
}
// A string key, so the list reloads only when the view or filter really changes: the snapshot
// object is replaced on every widget state update (for example each tap focuses the widget), and
// reloading then would swap the thumbnail under a finger before its click lands.
watch(
	() => `${view.value}|${JSON.stringify(snap.value.filter ?? null)}`,
	() => {
		if (
			view.value === "list" ||
			(view.value === "tabs" && tab.value === "timeline")
		) {
			assets.value = [];
			void loadList();
		}
	},
	{ immediate: true },
);
watch(tab, () => {
	if (tab.value === "timeline" && view.value === "tabs") void loadList();
});
const grouped = computed(() => {
	const groups: Array<{ month: string; items: PhotoAsset[] }> = [];
	for (const a of assets.value) {
		const month = monthYear(a, settings.value.locale);
		const last = groups.at(-1);
		if (last?.month === month) last.items.push(a);
		else groups.push({ month, items: [a] });
	}
	return groups;
});
const openPerson = (p: PhotoDetail["people"][number]) =>
	save({
		view: "list",
		filter: { sources: [{ kind: "person", id: p.id }] },
		title: p.name,
	});
const openPhoto = (a: PhotoAsset) =>
	save({ view: "photo", photo: a.id, list: assets.value.map((x) => x.id) });
const back = () =>
	save({
		view:
			(snap.value.view === "photo" || snap.value.view === "slideshow") &&
			snap.value.filter
				? "list"
				: "tabs",
		photo: undefined,
		...(snap.value.view === "list"
			? { filter: undefined, title: undefined }
			: {}),
	});

// ---- Photo --------------------------------------------------------------------------------

const photo = ref<PhotoDetail | null>(null);
/** The photo fills the widget; its details show on request (a view toggle, kept while stepping). */
const details = ref(false);
watch(
	() => (view.value === "photo" ? snap.value.photo : undefined),
	async (id) => {
		photo.value = null;
		if (id) photo.value = await query("photos.get", { id });
	},
	{ immediate: true },
);
const position = computed(() =>
	(snap.value.list ?? []).indexOf(snap.value.photo ?? ""),
);
function step(delta: number) {
	const list = snap.value.list ?? [];
	const id = list[position.value + delta];
	if (id) save({ photo: id });
}
const playing = ref(false);
const zoom = ref(1);
const live = ref(false);
watch(
	() => photo.value?.id,
	() => {
		zoom.value = 1;
		live.value = false;
	},
);

// ---- Slideshow ----------------------------------------------------------------------------

const invoke = useInvoke();
const show = useCoreState<SlideshowState | null>(
	`widgets.slideshows.${instance.value.id}`,
	null,
);
const slideshowCommand = (commandId: string) =>
	invoke(commandId, { element: instance.value.id });
const openFromSlideshow = (photo: string, list: string[]) =>
	save({ view: "photo", photo, list });

// Hold while a video plays or the slideshow runs, so the view stays while someone watches.
watch(
	() =>
		playing.value ||
		(view.value === "slideshow" && show.value?.paused !== true),
	(hold) => {
		if (hold !== instance.value.holds) setHold(hold);
	},
	{ immediate: true },
);

// ---- The ambient element's photos ---------------------------------------------------------

// Every Photos element in the saved layouts: while this widget covers the ambient layout, its
// elements are not open, but their settings can still change.
const templates = useCoreState<Record<string, LayoutTemplate>>(
	"layout.templates",
	{},
);
const frames = computed(() =>
	elementIdsOf(Object.values(templates.value), "photos"),
);
/** The list's sources when it shows whole sources only, which an element can use. */
const frameSources = computed(() => {
	const f = snap.value.filter;
	if (!f?.sources?.length) return null;
	const others = Object.keys(f).filter((k) => k !== "sources");
	return others.length ? null : f.sources;
});
const choosingFrame = ref(false);
const toast = useToast();
async function useForFrame(element?: string) {
	if (!element && frames.value.length > 1) {
		choosingFrame.value = true;
		return;
	}
	choosingFrame.value = false;
	const target = element ?? frames.value[0];
	if (!target || !frameSources.value) return;
	const result = await invoke("photos.configure", {
		element: target,
		settings: { sources: frameSources.value },
	});
	toast(
		result.status === "ok"
			? t("widgets.photo.onFrame", { name: snap.value.title ?? "" })
			: t("widgets.photo.frameFailed"),
		"photos.frame",
	);
}
</script>

<template>
	<div class="photos" :class="{ 'side-nav': sideNav }">
		<p v-if="capability.stale.value || failed" class="photos__notice">
			{{ t("widgets.photo.unavailable") }}
		</p>

		<!-- One photo -->
		<template v-if="view === 'photo'">
			<div class="photos__photo" :class="{ 'photos__photo--details': details }">
				<div class="photos__media">
					<p v-if="!photo" class="photos__muted">
						{{ t("widgets.photo.loading") }}
					</p>
					<PhotoVideo
						v-else-if="photo.kind === 'video' && photo.video"
						:key="photo.id"
						:photo="photo"
						@playing="playing = $event"
					/>
					<PhotoStage
						v-else
						v-model:scale="zoom"
						:screen="photo.image.screen"
						:full="photo.image.full"
						:motion="photo.motion"
						:live="live"
						@step="step"
					/>
				</div>
				<SkyScrollArea v-if="photo && details" class="photos__info-scroll">
					<PhotoInfo :key="photo.id" :photo="photo" @person="openPerson" />
				</SkyScrollArea>
			</div>
			<!-- In the side column a fixed grid, so nothing moves when Live comes and goes: zoom
			     and Details, then previous, Live and next, then Back at the bottom. -->
			<div
				class="photos__row photos__nav photos__nav--grid"
				:class="{ 'side-nav__nav': sideNav }"
			>
				<SkyButton
					icon="minus"
					icon-only
					:label="t('widgets.photo.zoomOut')"
					:disabled="photo?.kind !== 'image' || zoom <= 1"
					data-photo-zoom-out
					@click="zoom = Math.max(1, zoom / 1.5)"
				/>
				<SkyButton
					icon="plus"
					icon-only
					:label="t('widgets.photo.zoomIn')"
					:disabled="photo?.kind !== 'image' || zoom >= 5"
					data-photo-zoom-in
					@click="zoom = Math.min(5, zoom * 1.5)"
				/>
				<SkyButton
					icon="info"
					:label="t('widgets.photo.details')"
					:pressed="details"
					@click="details = !details"
				/>
				<SkyButton
					icon="previous"
					icon-only
					:label="t('widgets.photo.previous')"
					:disabled="position <= 0"
					@click="step(-1)"
				/>
				<SkyButton
					v-if="photo?.kind === 'image' && photo.motion"
					:label="t('widgets.photo.live')"
					:pressed="live"
					data-photo-live
					@click="live = !live"
				/>
				<span v-else-if="sideNav" aria-hidden="true" />
				<SkyButton
					icon="next"
					icon-only
					:label="t('widgets.photo.next')"
					:disabled="position < 0 || position >= (snap.list?.length ?? 0) - 1"
					@click="step(1)"
				/>
				<SkyButton
					class="photos__back side-nav__labelled"
					icon="chevronStart"
					:label="t('widgets.photo.back')"
					@click="back"
				/>
			</div>
		</template>

		<!-- Its own slideshow of the browsed list -->
		<template v-else-if="view === 'slideshow'">
			<h3 class="photos__title">{{ snap.title }}</h3>
			<div class="photos__show">
				<PhotoSlideshow embedded @open="openFromSlideshow" />
			</div>
			<div
				class="photos__row photos__nav photos__nav--grid"
				:class="{ 'side-nav__nav': sideNav }"
			>
				<SkyButton
					icon="previous"
					icon-only
					:label="t('widgets.photo.previous')"
					@click="slideshowCommand('photos.previous')"
				/>
				<SkyButton
					:icon="show?.paused ? 'play' : 'pause'"
					icon-only
					:label="
						show?.paused ? t('widgets.photo.resume') : t('widgets.photo.pause')
					"
					@click="
						slideshowCommand(show?.paused ? 'photos.resume' : 'photos.pause')
					"
				/>
				<SkyButton
					icon="next"
					icon-only
					:label="t('widgets.photo.next')"
					@click="slideshowCommand('photos.next')"
				/>
				<SkyButton
					class="photos__back side-nav__labelled"
					icon="chevronStart"
					:label="t('widgets.photo.back')"
					@click="back"
				/>
			</div>
		</template>

		<!-- A list of photos -->
		<template v-else-if="view === 'list'">
			<h3 class="photos__title">{{ snap.title }}</h3>
			<div
				class="photos__row photos__bottom"
				:class="{ 'side-nav__nav': sideNav }"
			>
				<SkyButton
					class="side-nav__labelled"
					variant="primary"
					icon="play"
					:label="t('widgets.photo.slideshow')"
					:disabled="assets.length === 0"
					@click="save({ view: 'slideshow' })"
				/>
				<SkyButton
					v-if="frames.length && frameSources"
					class="side-nav__labelled"
					icon="image"
					:label="t('widgets.photo.useForFrame')"
					@click="useForFrame()"
				/>
				<!-- Last: at the bottom of the side column, in reach. -->
				<SkyButton
					class="side-nav__labelled"
					icon="chevronStart"
					:label="t('widgets.photo.back')"
					@click="back"
				/>
			</div>
			<SkyDialog
				:open="choosingFrame"
				:title="t('widgets.photo.useForFrame')"
				@close="choosingFrame = false"
			>
				<div class="photos__row">
					<SkyButton
						v-for="(id, n) in frames"
						:key="id"
						:label="t('widgets.photo.frameNumber', { n: n + 1 })"
						@click="useForFrame(id)"
					/>
				</div>
			</SkyDialog>
			<SkyScrollArea class="photos__scroll">
				<p v-if="!loading && assets.length === 0" class="photos__muted">
					{{ t("widgets.photo.none") }}
				</p>
				<PhotoGrid
					:groups="grouped"
					:more="!!next"
					:loading="loading"
					@open="openPhoto"
					@more="loadList(true)"
				/>
			</SkyScrollArea>
		</template>

		<!-- Tabs -->
		<template v-else>
			<!-- Favourites and On this day are entries in the list of tabs: each opens its photos. -->
			<SkyTabs
				v-model="navTab"
				class="photos__bottom"
				:class="{ 'side-nav__nav': sideNav }"
				:tabs="navTabs"
				:vertical="sideNav"
				:label="t('widgets.photo.choose')"
			/>
			<!-- Beside the tabs at the bottom, in reach. -->
			<div
				v-if="tab === 'timeline' && months.length > 1"
				class="photos__scrub photos__bottom"
			>
				<input
					class="photos__slider"
					type="range"
					min="0"
					:max="months.length - 1"
					step="1"
					:value="scrub ?? months.length - 1"
					:aria-label="t('widgets.photo.scrub')"
					:aria-valuetext="scrubbed ? monthLabel(scrubbed.month) : ''"
					data-photo-scrub
					@input="scrubTo"
					@pointerdown.stop
				/>
				<SkyButton
					v-if="scrubbed"
					:label="
						t('widgets.photo.goTo', { month: monthLabel(scrubbed.month) })
					"
					data-photo-go-to
					@click="openScrubbed"
				/>
			</div>
			<SkyScrollArea class="photos__scroll">
				<PhotoGrid
					v-if="tab === 'timeline'"
					:groups="grouped"
					:more="!!next"
					:loading="loading"
					@open="openPhoto"
					@more="loadList(true)"
				/>
				<div v-else-if="tab === 'places'" class="photos__places">
					<button
						v-for="p in places"
						:key="`${p.country}|${p.region}|${p.city}`"
						type="button"
						class="photos__place"
						:style="{ paddingInlineStart: `${16 + placeDepth(p) * 32}px` }"
						@click="openPlace(p)"
					>
						<img v-if="p.cover" :src="p.cover" alt="" loading="lazy" />
						<span>{{ placeLabel(p) }}</span>
						<small class="photos__muted">{{ p.count }}</small>
					</button>
				</div>
				<form
					v-else-if="tab === 'search'"
					class="photos__search"
					@submit.prevent="search"
				>
					<TextField
						v-if="state?.features.textSearch"
						v-model="text"
						type="search"
						:maxlength="200"
						:label="t('widgets.photo.describe')"
						:placeholder="t('widgets.photo.describe')"
						@enter="search"
					/>
					<label class="photos__label"
						>{{ t("widgets.photo.from")
						}}<input v-model="from" class="photos__input" type="date"
					/></label>
					<label class="photos__label"
						>{{ t("widgets.photo.to")
						}}<input v-model="to" class="photos__input" type="date"
					/></label>
					<SkyButton
						variant="primary"
						icon="search"
						:label="t('widgets.photo.tabs.search')"
						@click="search"
					/>
				</form>
				<div v-else class="photos__sources">
					<button
						v-for="s in sources"
						:key="s.id"
						type="button"
						class="photos__source"
						@click="openSource(s)"
					>
						<img v-if="s.cover" :src="s.cover" alt="" loading="lazy" />
						<span v-else class="photos__source-none"
							><SkyIcon name="image" :size="40"
						/></span>
						<span>{{ s.name }}</span>
						<small v-if="s.count !== undefined" class="photos__muted">{{
							s.count
						}}</small>
					</button>
					<p v-if="sources.length === 0" class="photos__muted">
						{{ t("widgets.photo.none") }}
					</p>
				</div>
			</SkyScrollArea>
		</template>
	</div>
</template>

<style scoped>
/* Navigation is shown last (CSS order), at the bottom within reach. */
.photos__show {
	flex: 1;
	min-block-size: 0;
}
.photos__bottom {
	order: 1;
	padding-block-start: var(--sky-space-1);
	border-block-start: 1px solid var(--sky-border);
}
.photos {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
	block-size: 100%;
	min-block-size: 0;
}
.photos__scroll {
	flex: 1;
}
.photos__row {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--sky-hit-gap);
}
.photos__nav {
	justify-content: flex-end;
}
/* In the side column: three fixed columns, with Back across them at the bottom. */
.photos.side-nav .photos__nav--grid.side-nav__nav {
	display: grid;
	grid-template-columns: repeat(3, minmax(0, 1fr));
	align-content: end;
	gap: var(--sky-space-1);
}
.photos.side-nav .photos__nav--grid.side-nav__nav > .photos__back {
	grid-column: 1 / -1;
}
.photos__scrub {
	display: flex;
	align-items: center;
	gap: var(--sky-space-2);
}
.photos__slider {
	flex: 1;
	min-inline-size: 0;
	block-size: var(--sky-hit-min);
	touch-action: none;
}
.photos__title {
	margin: 0;
	font-size: var(--sky-text-large);
}
.photos__sources {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
	gap: var(--sky-space-1);
}
.photos__source,
.photos__place {
	display: flex;
	align-items: center;
	gap: var(--sky-space-2);
	min-block-size: var(--sky-hit-min);
	padding: var(--sky-space-1);
	border: 2px solid var(--sky-border);
	border-radius: var(--sky-radius-m);
	background: var(--sky-surface);
	color: var(--sky-text);
	font: inherit;
	font-size: var(--sky-text-body);
	text-align: start;
	cursor: pointer;
}
.photos__source img,
.photos__place img,
.photos__source-none {
	flex: none;
	inline-size: 72px;
	block-size: 72px;
	border-radius: var(--sky-radius-s);
	object-fit: cover;
}
.photos__source-none {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	background: var(--sky-surface-muted);
}
.photos__places {
	display: flex;
	flex-direction: column;
	gap: 4px;
}
.photos__photo {
	display: flex;
	flex: 1;
	flex-direction: column;
	gap: var(--sky-space-2);
	min-block-size: 0;
}
/* The photo takes all the space; with details, it shares it with the scrolling details. */
.photos__media {
	position: relative;
	flex: 1;
	min-block-size: 0;
}
.photos__photo--details .photos__media {
	flex: 3;
}
.photos__info-scroll {
	flex: 2;
}
.photos__muted {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
.photos__notice {
	margin: 0;
	padding: var(--sky-space-1) var(--sky-space-2);
	border-radius: var(--sky-radius-s);
	background: var(--sky-warning-bg);
	color: var(--sky-warning-text);
	font-size: var(--sky-text-body);
}
.photos__search {
	display: flex;
	flex-wrap: wrap;
	align-items: end;
	gap: var(--sky-hit-gap);
}
.photos__label {
	display: flex;
	flex-direction: column;
	gap: 4px;
	font-size: var(--sky-text-small);
}
.photos__input {
	min-block-size: var(--sky-hit-min);
	padding-inline: var(--sky-space-2);
	border: 2px solid var(--sky-border);
	border-radius: var(--sky-radius-s);
	background: var(--sky-surface);
	color: var(--sky-text);
	font: inherit;
	font-size: var(--sky-text-body);
}
</style>
