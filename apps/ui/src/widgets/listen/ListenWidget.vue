<script setup lang="ts">
/**
 * Listen widget (docs/plugins/audiobookshelf.md, "Listen widget"): one person's audiobooks and
 * podcasts from `spoken.library`, played on the hub player (ADR-030). It binds to the
 * capability, never to a plugin: each configured widget maps it to one person's provider instance
 * (D3), and the heading says whose it is.
 *
 * - Home puts progress first; Books, Authors, Series and Podcasts browse; Search finds anything.
 * - An item offers Continue (from the most recent listening, on any device) or Play from the
 *   start, its chapters, its history, and Mark as finished when its provider has that command.
 * - The player bar (ListenBar.vue), at the bottom within reach, shows the hub player's item from
 *   this library: the chapter and the time left in it, skip back and forward, speed, and chapter
 *   previous and next.
 *
 * Tab, open item and search are the resume snapshot (design 4.2: 24 hours); the listening place
 * belongs to the provider and the hub player.
 */
import {
	searchFor,
	type HubPlayerState,
	type LibrarySnapshot,
} from "@skyhold/core";
import type {
	SpokenCategory,
	SpokenDetail,
	SpokenHistoryEntry,
	SpokenItem,
	SpokenLibraryState,
	SpokenQueries,
	SpokenShelf,
} from "@skyhold/sdk";
import { SkyButton, SkyIcon, SkyScrollArea, SkyTabs } from "@skyhold/ui-kit";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../../bridge/useCore";
import { useCapability, useCapabilityQuery } from "../../capabilities";
import { useSettings } from "../../settings";
import { formatShortDate, useNow } from "../../time";
import { useToast } from "../../toast";
import ElementPlaceholder from "../ElementPlaceholder.vue";
import { clock } from "../music/usePlayers";
import SearchForm from "../SearchForm.vue";
import { useSideNav, useWidget } from "../context";
import { useListed } from "../useListed";
import { useSearch } from "../useSearch";
import ListenBar from "./ListenBar.vue";
import ListenEntry from "./ListenEntry.vue";
import ListenHistory from "./ListenHistory.vue";
import { fraction, playableKind, resumePlace, secondsLeft } from "./model";
import { useDuration, useHubControl } from "./useListen";

const { t, locale } = useI18n();
const { instance, saveSnapshot } = useWidget();
const sideNav = useSideNav();
const ask = useCapabilityQuery();
const invoke = useInvoke();
const control = useHubControl();
const toast = useToast();
const now = useNow();
const settings = useSettings();
const library = useCapability("spoken.library");
const hub = useCoreState<HubPlayerState | null>("media.hubPlayer", null);
const instances = useCoreState<
	Record<string, { commands?: string[]; queries?: string[] } | undefined>
>("plugins.instances", {});

const state = computed(() => library.data.value as SpokenLibraryState | null);
const snap = computed<LibrarySnapshot>(
	() => (instance.value.snapshot as LibrarySnapshot) ?? {},
);
const save = (patch: LibrarySnapshot) =>
	saveSnapshot({ ...snap.value, ...patch });

async function query<Q extends keyof SpokenQueries>(
	name: Q,
	params: SpokenQueries[Q]["params"],
): Promise<SpokenQueries[Q]["result"] | null> {
	const outcome = await ask<SpokenQueries[Q]["result"]>(
		"spoken.library",
		name,
		params,
	);
	return outcome.ok ? outcome.result : null;
}

// ---- Words --------------------------------------------------------------------------------

const duration = useDuration();
const left = (seconds: number) =>
	t("widgets.listenView.left", { time: duration(seconds) });
function published(iso: string | undefined): string {
	if (!iso) return "";
	const zone = settings.value.timeZone;
	const day = Temporal.Instant.from(iso).toZonedDateTimeISO(zone).toPlainDate();
	const today = now.value.toZonedDateTimeISO(zone).toPlainDate();
	const days = today.since(day).days;
	if (days === 0) return t("widgets.listenView.today");
	if (days === 1) return t("widgets.listenView.yesterday");
	return formatShortDate(Temporal.Instant.from(iso), locale.value, zone);
}
/** The line under an item's title. */
function detail(i: SpokenItem): string {
	const parts: string[] = [];
	if (i.kind === "episode") {
		if (i.podcast) parts.push(i.podcast.title);
		if (i.publishedAt) parts.push(published(i.publishedAt));
	} else if (i.authors?.length) parts.push(i.authors.join(", "));
	// Not every answer of a library says how many there are.
	if (i.count !== undefined)
		parts.push(
			i.kind === "podcast"
				? t("widgets.listenView.episodes", { n: i.count })
				: t("widgets.listenView.books", { n: i.count }),
		);
	const rest = secondsLeft(i);
	if (i.progress?.finished) parts.push(t("widgets.listenView.finished"));
	else if (rest !== null && i.progress?.positionSec) parts.push(left(rest));
	else if (i.durationSec) parts.push(duration(i.durationSec));
	return parts.join(" · ");
}
const percent = (i: SpokenItem) => {
	const f = fraction(i);
	return f === null ? null : Math.round(f * 100);
};
/** A book's title in its series' list, with its number in the series. */
const inSeries = (series: SpokenItem, i: SpokenItem) =>
	i.series?.[0]?.sequence && series.kind === "series"
		? t("widgets.listenView.numbered", {
				n: i.series[0].sequence,
				title: i.title,
			})
		: i.title;

// ---- Browse -------------------------------------------------------------------------------

const TABS: Record<SpokenCategory, string> = {
	audiobook: "books",
	author: "authors",
	series: "series",
	podcast: "podcasts",
};
const tab = computed<string>({
	get: () => snap.value.tab ?? "home",
	set: (next) => save({ tab: next, item: undefined }),
});
const tabs = computed(() => [
	{ id: "home", label: t("widgets.listenView.tabs.home") },
	...(state.value?.categories ?? []).map((c) => ({
		id: c,
		label: t(`widgets.listenView.tabs.${TABS[c]}`),
	})),
	...(state.value?.features.search
		? [{ id: "search", label: t("widgets.listenView.tabs.search") }]
		: []),
]);

const shelves = ref<SpokenShelf[]>([]);
const list = ref<SpokenItem[]>([]);
const next = ref<string | undefined>();
const loading = ref(false);
const failed = ref(false);
async function load(more = false) {
	const kind = tab.value;
	loading.value = true;
	failed.value = false;
	if (kind === "home") {
		const r = await query("spoken.home", { limit: 12 });
		shelves.value = r?.shelves ?? [];
		failed.value = !r;
	} else if (kind !== "search") {
		const r = await query("spoken.list", {
			kind: kind as SpokenCategory,
			limit: 60,
			...(kind === "audiobook" ? { sort: "title" as const } : {}),
			...(more && next.value ? { cursor: next.value } : {}),
		});
		list.value = more ? [...list.value, ...(r?.items ?? [])] : (r?.items ?? []);
		next.value = r?.next;
		failed.value = !r;
	}
	loading.value = false;
}
watch(
	[tab, () => !!state.value],
	([, ready]) => {
		if (ready) void load();
	},
	{ immediate: true },
);

const search = useSearch<SpokenItem>(
	() => snap.value,
	save,
	async (words) =>
		(await query("spoken.search", searchFor(words)))?.items ?? null,
);
const grouped = computed(() => {
	const order = [
		"audiobook",
		"author",
		"series",
		"podcast",
		"episode",
	] as const;
	return order
		.map((kind) => ({
			kind,
			items: search.found.filter((i) => i.kind === kind),
		}))
		.filter((g) => g.items.length);
});

// ---- One item -----------------------------------------------------------------------------

const opened = ref<{ item: SpokenDetail; children: SpokenItem[] } | null>(null);
async function openItem(id: string | undefined) {
	const found = id ? await query("spoken.item", { id }) : null;
	if (id !== snap.value.item) return;
	opened.value = found;
	if (!id || found) return;
	// Back to where it was chosen, to try it again.
	save({ item: undefined });
	toast(t("widgets.listenView.failed"), "listen");
}
watch(() => snap.value.item, openItem, { immediate: true });
const open = (i: SpokenItem) => save({ item: i.id });

/** What there is to choose from, in the order shown. */
const listed = computed(() => {
	if (opened.value) return opened.value.children;
	if (tab.value === "home") return shelves.value.flatMap((s) => s.items);
	return tab.value === "search"
		? grouped.value.flatMap((g) => g.items)
		: list.value;
});
useListed(() => listed.value.map(({ id, title }) => ({ id, name: title })));

/**
 * The hub player's current item, when it is from this app's own library: another person's book,
 * playing or paused, is theirs to see and control, in their own app.
 */
const current = computed(() => {
	const h = hub.value;
	const item = h?.queue[h.index];
	const provider = library.provider.value;
	return h &&
		item?.spoken &&
		h.state !== "idle" &&
		provider !== null &&
		item.id.startsWith(`${provider}/`)
		? { h, item }
		: null;
});
const hubPosition = computed(() => {
	const h = hub.value;
	if (!h) return 0;
	const elapsed =
		h.desired === "playing"
			? ((now.value.epochMilliseconds - h.measuredAt) / 1000) *
				(current.value?.item.rate ?? 1)
			: 0;
	return Math.max(0, h.positionSec + elapsed);
});
const isCurrent = (i: SpokenItem) => current.value?.item.id === i.id;
/** Where the opened item plays on from. */
const resumeAt = computed(() => {
	const i = opened.value?.item;
	if (!i) return null;
	const c = isCurrent(i) ? current.value : null;
	return resumePlace(
		i,
		c
			? {
					positionSec: hubPosition.value,
					syncedSec: c.item.syncedSec,
					playing: c.h.desired === "playing",
				}
			: null,
	);
});

async function play(i: SpokenItem, startSec?: number) {
	const r = await invoke("media.enqueue", {
		player: "hub",
		item: i.id,
		mode: "play",
		...(startSec !== undefined ? { startSec: Math.floor(startSec) } : {}),
	});
	if (r.status === "failed" && r.code === "cannot-play")
		toast(t("widgets.listenView.cannotPlay"), "listen");
	else if (r.status !== "ok") toast(t("widgets.listenView.failed"), "listen");
}
/** Carry on from where it was last listened to, here or elsewhere: the core checks. */
function resume(i: SpokenItem) {
	if (isCurrent(i)) void control("media.play");
	else void play(i);
}
function playChapter(i: SpokenItem, startSec: number) {
	if (isCurrent(i))
		void control("media.seek", { seconds: startSec, exact: true });
	else void play(i, startSec);
}

/** The provider's own finished command, when it has one (UI-only plugin command, D9). */
function ownCommand(
	id: string,
	name: "set-finished" | "set-position",
): { instanceId: string; command: string } | null {
	const instanceId = id.slice(0, id.indexOf("/"));
	const command = instances.value[instanceId]?.commands?.find(
		(c) => /^plugin\.[a-z0-9-]+\.(.+)$/.exec(c)?.[1] === name,
	);
	return command ? { instanceId, command } : null;
}
const finishCommand = (id: string) => ownCommand(id, "set-finished");
async function setFinished(i: SpokenItem, finished: boolean) {
	const c = finishCommand(i.id);
	if (!c) return;
	const r = await invoke(c.command, {
		instanceId: c.instanceId,
		item: i.id,
		finished,
	});
	if (r.status !== "ok") toast(t("widgets.listenView.failed"), "listen");
	else await openItem(i.id);
}

// ---- History (D10) ------------------------------------------------------------------------

const history = ref<{
	id: string;
	title: string;
	/** Where it was when opened, for an item the hub does not have. */
	place: number | null;
	entries: SpokenHistoryEntry[] | null | undefined;
	partial: boolean;
	busy: boolean;
} | null>(null);
const hasHistory = (id: string) => {
	const provider = instances.value[id.slice(0, id.indexOf("/"))];
	return provider?.queries?.includes("spoken.history") === true;
};
async function loadHistory() {
	const h = history.value;
	if (!h) return;
	const r = await query("spoken.history", { id: h.id });
	// Closed, or opened for another item, meanwhile.
	if (history.value !== h) return;
	h.entries = r?.entries;
	h.partial = r?.partial === true;
}
function showHistory(i: { id: string; title: string }, place: number | null) {
	history.value = {
		id: i.id,
		title: i.title,
		place,
		entries: null,
		partial: false,
		busy: false,
	};
	void loadHistory();
}
const historyPlace = computed(() => {
	const h = history.value;
	if (!h) return null;
	return current.value?.item.id === h.id ? hubPosition.value : h.place;
});
/** Put the item's place back, here and for the person's other devices, without playing it. */
async function goBack(seconds: number) {
	const h = history.value;
	const c = h && ownCommand(h.id, "set-position");
	if (!h || !c || h.busy) return;
	h.busy = true;
	const onHub = current.value?.item.id === h.id;
	const seek = () =>
		invoke("media.seek", { player: "hub", seconds, exact: true });
	const put = () =>
		invoke(c.command, {
			instanceId: c.instanceId,
			item: h.id,
			positionSec: seconds,
		});
	// While it plays, the hub moves first: its old place must not be sent after the new one.
	const playing = onHub && current.value?.h.desired === "playing";
	let r = playing ? await seek() : await put();
	if (r.status === "ok" && playing) r = await put();
	else if (r.status === "ok" && onHub && current.value?.item.id === h.id)
		r = await seek();
	h.busy = false;
	if (r.status !== "ok") {
		toast(t("widgets.listenView.history.backFailed"), "listen");
		return;
	}
	toast(
		t("widgets.listenView.history.wentBack", { time: clock(seconds) }),
		"listen",
	);
	h.place = seconds;
	await loadHistory();
	if (opened.value?.item.id === h.id) await openItem(h.id);
}

// ---- Catching up --------------------------------------------------------------------------

// A paused item's place follows the person's phone while it is on screen.
const CATCH_UP_MS = 60_000;
let catchUpTimer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
	const catchUp = () => void invoke("media.catch-up", {});
	catchUp();
	catchUpTimer = setInterval(catchUp, CATCH_UP_MS);
});
onBeforeUnmount(() => clearInterval(catchUpTimer));
</script>

<template>
	<ElementPlaceholder v-if="!state" />
	<div v-else class="listen" :class="{ 'side-nav': sideNav }">
		<!-- One item -->
		<template v-if="opened">
			<SkyScrollArea class="listen__scroll">
				<!-- The heading scrolls with the content, so it gives the list its height. -->
				<h3 class="listen__heading">
					{{ t("widgets.listenView.heading", { owner: state.owner }) }}
				</h3>
				<div class="listen__item">
					<img
						v-if="opened.item.cover"
						class="listen__cover"
						:src="opened.item.cover.screen"
						alt=""
					/>
					<div class="listen__about">
						<h4 class="listen__title">{{ opened.item.title }}</h4>
						<p v-if="opened.item.authors?.length" class="listen__muted">
							{{ opened.item.authors.join(", ") }}
						</p>
						<p v-if="opened.item.narrators?.length" class="listen__muted">
							{{
								t("widgets.listenView.narratedBy", {
									names: opened.item.narrators.join(", "),
								})
							}}
						</p>
						<p v-if="opened.item.series?.length" class="listen__muted">
							{{
								opened.item.series
									.map((s) =>
										s.sequence
											? t("widgets.listenView.inSeries", {
													name: s.name,
													n: s.sequence,
												})
											: s.name,
									)
									.join(" · ")
							}}
						</p>
						<p class="listen__muted">{{ detail(opened.item) }}</p>
					</div>
				</div>
				<p
					v-for="(para, n) in opened.item.description ?? []"
					:key="n"
					class="listen__para"
				>
					{{ para }}
				</p>
				<template v-if="opened.item.chapters?.length">
					<h5 class="listen__shelf">{{ t("widgets.listenView.chapters") }}</h5>
					<ul class="listen__list">
						<li v-for="c in opened.item.chapters" :key="c.startSec">
							<ListenEntry
								:title="c.title"
								:aside="duration(c.endSec - c.startSec)"
								:disabled="!opened.item.playable"
								@click="playChapter(opened.item, c.startSec)"
							/>
						</li>
					</ul>
				</template>
				<ul v-if="opened.children.length" class="listen__list">
					<li v-for="c in opened.children" :key="c.id">
						<ListenEntry
							:title="inSeries(opened.item, c)"
							:detail="detail(c)"
							:cover="c.cover?.small"
							:finished="c.progress?.finished"
							@click="open(c)"
						/>
						<SkyButton
							v-if="c.playable && c.kind === 'episode'"
							variant="quiet"
							icon="play"
							icon-only
							:label="t('widgets.listenView.play')"
							@click="play(c)"
						/>
					</li>
				</ul>
			</SkyScrollArea>
			<!-- The item's actions and Back: beside the content in the side column, in reach. The
			     smaller actions share a row of icons there. -->
			<nav class="listen__nav" :class="{ 'side-nav__nav': sideNav }">
				<template v-if="playableKind(opened.item) && opened.item.playable">
					<SkyButton
						v-if="resumeAt !== null"
						class="side-nav__labelled"
						variant="primary"
						icon="play"
						:label="
							t('widgets.listenView.continueFrom', {
								time: duration(resumeAt),
							})
						"
						data-continue="here"
						@click="resume(opened.item)"
					/>
					<SkyButton
						class="side-nav__labelled"
						:variant="resumeAt === null ? 'primary' : 'secondary'"
						:icon="resumeAt === null ? 'play' : undefined"
						:label="
							resumeAt === null
								? t('widgets.listenView.play')
								: t('widgets.listenView.fromStart')
						"
						data-play="start"
						@click="play(opened.item, 0)"
					/>
				</template>
				<p v-else-if="playableKind(opened.item)" class="listen__muted">
					{{ t("widgets.listenView.cannotPlay") }}
				</p>
				<div class="listen__nav-icons">
					<SkyButton
						v-if="playableKind(opened.item) && hasHistory(opened.item.id)"
						variant="quiet"
						icon="history"
						:icon-only="sideNav"
						:label="t('widgets.listenView.history.title')"
						data-open-history
						@click="showHistory(opened.item, resumeAt)"
					/>
					<SkyButton
						v-if="playableKind(opened.item) && finishCommand(opened.item.id)"
						variant="quiet"
						:icon="opened.item.progress?.finished ? 'undo' : 'check'"
						:icon-only="sideNav"
						:label="
							opened.item.progress?.finished
								? t('widgets.listenView.markNotStarted')
								: t('widgets.listenView.markFinished')
						"
						data-finished
						@click="setFinished(opened.item, !opened.item.progress?.finished)"
					/>
					<SkyButton
						icon="chevronStart"
						:icon-only="sideNav"
						:label="t('widgets.listenView.back')"
						@click="save({ item: undefined })"
					/>
				</div>
			</nav>
		</template>

		<!-- Home, lists and search -->
		<template v-else>
			<SearchForm
				v-if="tab === 'search'"
				v-model="search.text"
				:words="search.words"
				:state="search.state"
				:found="search.found.length"
				:hint="t('widgets.listenView.searchHint')"
				@search="search.run"
			/>
			<p v-if="failed" class="listen__muted">
				{{ t("widgets.listenView.unavailable") }}
			</p>
			<SkyScrollArea class="listen__scroll">
				<h3 class="listen__heading">
					{{ t("widgets.listenView.heading", { owner: state.owner }) }}
				</h3>
				<template v-if="tab === 'home'">
					<p
						v-if="!loading && !failed && !shelves.length"
						class="listen__muted"
					>
						{{ t("widgets.listenView.empty") }}
					</p>
					<section v-for="s in shelves" :key="s.kind" :data-shelf="s.kind">
						<h5 class="listen__shelf">
							{{ t(`widgets.listenView.shelves.${s.kind}`) }}
						</h5>
						<ul class="listen__list">
							<li v-for="i in s.items" :key="i.id">
								<ListenEntry
									:title="i.title"
									:detail="detail(i)"
									:cover="i.cover?.small"
									thumb
									:percent="s.kind === 'continue' ? percent(i) : null"
									@click="open(i)"
								/>
								<SkyButton
									v-if="i.playable && s.kind === 'continue'"
									variant="quiet"
									icon="play"
									icon-only
									:label="
										t('widgets.listenView.resumeTitle', { title: i.title })
									"
									@click="resume(i)"
								/>
							</li>
						</ul>
					</section>
				</template>
				<template v-else-if="tab === 'search'">
					<section v-for="g in grouped" :key="g.kind">
						<h5 class="listen__shelf">
							{{ t(`widgets.listenView.kinds.${g.kind}`) }}
						</h5>
						<ul class="listen__list">
							<li v-for="i in g.items" :key="i.id">
								<ListenEntry
									:title="i.title"
									:detail="detail(i)"
									:cover="i.cover?.small"
									@click="open(i)"
								/>
							</li>
						</ul>
					</section>
				</template>
				<div v-else class="listen__grid">
					<p v-if="!loading && !failed && !list.length" class="listen__muted">
						{{ t("widgets.listenView.empty") }}
					</p>
					<button
						v-for="i in list"
						:key="i.id"
						type="button"
						class="listen__card"
						@click="open(i)"
					>
						<img v-if="i.cover" :src="i.cover.small" alt="" loading="lazy" />
						<span v-else class="listen__card-none"
							><SkyIcon
								:name="i.kind === 'author' ? 'people' : 'headphones'"
								:size="40"
						/></span>
						<span class="listen__name">
							<SkyIcon
								v-if="i.progress?.finished"
								name="check"
								:size="20"
								:aria-label="t('widgets.listenView.finished')"
							/>
							{{ i.title }}
						</span>
						<small class="listen__muted">{{ detail(i) }}</small>
					</button>
					<SkyButton
						v-if="next"
						class="listen__more"
						:label="t('widgets.listenView.more')"
						:disabled="loading"
						@click="load(true)"
					/>
				</div>
			</SkyScrollArea>
			<nav class="listen__nav" :class="{ 'side-nav__nav': sideNav }">
				<SkyTabs
					:vertical="sideNav"
					v-model="tab"
					:tabs="tabs"
					:label="t('widgets.listenView.choose')"
				/>
			</nav>
		</template>

		<ListenBar
			v-if="current"
			:current="current"
			:position="hubPosition"
			:can-history="hasHistory(current.item.id)"
			@history="showHistory(current.item, hubPosition)"
		/>
		<ListenHistory
			v-if="history"
			open
			:title="t('widgets.listenView.history.of', { title: history.title })"
			:entries="history.entries"
			:partial="history.partial"
			:place="historyPlace"
			:can-return="!!ownCommand(history.id, 'set-position')"
			:busy="history.busy"
			@close="history = null"
			@back="goBack"
		/>
	</div>
</template>

<style scoped>
.listen {
	/* The bar's width, beside any side column: its layout follows it. */
	container: listen / inline-size;
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
	block-size: 100%;
	min-block-size: 0;
}
.listen__heading {
	margin: 0;
	font-size: var(--sky-text-large);
}
.listen__scroll {
	flex: 1;
}
.listen__item {
	display: flex;
	flex-wrap: wrap;
	gap: var(--sky-space-2);
}
.listen__cover {
	inline-size: 240px;
	max-inline-size: 100%;
	aspect-ratio: 1;
	border-radius: var(--sky-radius-m);
	object-fit: cover;
}
.listen__about {
	display: flex;
	flex: 1 1 30ch;
	flex-direction: column;
	gap: var(--sky-space-1);
	min-inline-size: 0;
}
.listen__about p,
.listen__title {
	margin: 0;
}
.listen__title {
	font-size: var(--sky-text-large);
}
.listen__para {
	margin-block: var(--sky-space-1);
	font-size: var(--sky-text-body);
	white-space: pre-line;
}
.listen__shelf {
	margin-block: var(--sky-space-2) var(--sky-space-1);
	font-size: var(--sky-text-body);
}
.listen__list {
	margin: 0;
	padding: 0;
	list-style: none;
}
.listen__list li {
	display: flex;
	align-items: center;
	gap: var(--sky-space-1);
	border-block-end: 1px solid var(--sky-border);
}
.listen__grid {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
	align-content: start;
	gap: var(--sky-space-1);
}
.listen__more {
	grid-column: 1 / -1;
}
.listen__card {
	display: flex;
	flex-direction: column;
	gap: 4px;
	min-inline-size: 0;
	padding: var(--sky-space-1);
	overflow-wrap: anywhere;
	border: 2px solid var(--sky-border);
	border-radius: var(--sky-radius-m);
	background: var(--sky-surface);
	color: var(--sky-text);
	font: inherit;
	text-align: start;
	cursor: pointer;
}
.listen__card img,
.listen__card-none {
	aspect-ratio: 1;
	inline-size: 100%;
	border-radius: var(--sky-radius-s);
	object-fit: cover;
}
.listen__card-none {
	display: flex;
	align-items: center;
	justify-content: center;
	background: var(--sky-surface-muted);
}
.listen__name {
	font-size: var(--sky-text-body);
}
.listen__muted {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
.listen__nav,
.listen__nav-icons {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--sky-hit-gap);
}
.listen__nav {
	padding-block-start: var(--sky-space-1);
	border-block-start: 1px solid var(--sky-border);
}
/* In the side column the icons share one row across its width. */
.side-nav__nav .listen__nav-icons {
	flex-wrap: nowrap;
	gap: var(--sky-space-1);
}
.side-nav__nav .listen__nav-icons > * {
	flex: 1;
}
</style>
