<script setup lang="ts">
/**
 * The Watch widget (docs/plugins/jellyfin.md, "Watch widget"): Live TV with a guide, recordings,
 * films and series from a `video.library` provider, and the player. Bound to capabilities, never
 * to a plugin (design 5.3); a configured widget mapped to a kids instance shows the kids
 * presentation (D4): big posters only, a series straight to its episodes, On TV now only for the
 * instance's channels, no guide, recordings, record buttons or track menus.
 *
 * The open tab, item and what was playing (item and position, or a channel) are the resume
 * snapshot (design 4.2: 24 hours); never a stream URL. Video plays as the hub's own session
 * (`media.video`); the widget holds the view while it plays (design 4.7).
 */
import type {
	Channel,
	Programme,
	RecordingTimer,
	SeriesRecording,
	TvLiveState,
	VideoItem,
	VideoLibraryState,
	VideoQueries,
} from "@skyhold/sdk";
import { SkyButton, SkyIcon, SkyScrollArea, SkyTabs } from "@skyhold/ui-kit";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useInvoke } from "../../bridge/useCore";
import { useCapability, useCapabilityQuery } from "../../capabilities";
import { useSettings } from "../../settings";
import { useNow } from "../../time";
import { useToast } from "../../toast";
import ElementPlaceholder from "../ElementPlaceholder.vue";
import TextField from "../TextField.vue";
import { useSideNav, useWidget } from "../context";
import {
	detailOf,
	formatClock,
	isOn,
	minutes,
	numbering,
	type WatchSnapshot,
} from "./model";
import { useVideoSession } from "./useVideoPlayback";
import WatchContinue from "./WatchContinue.vue";
import WatchGuide from "./WatchGuide.vue";
import WatchPlayer from "./WatchPlayer.vue";
import WatchPoster from "./WatchPoster.vue";

type Tab = NonNullable<WatchSnapshot["tab"]>;

const { t } = useI18n();
const { instance, saveSnapshot, setHold } = useWidget();
const sideNav = useSideNav();
const ask = useCapabilityQuery();
const invoke = useInvoke();
const toast = useToast();
const settings = useSettings();
const now = useNow();
const nowMs = computed(() => now.value.epochMilliseconds);
const library = useCapability("video.library");
const tv = useCapability("tv.live");
const lib = computed(() => library.data.value as VideoLibraryState | null);
const live = computed(() => tv.data.value as TvLiveState | null);
const kids = computed(() => lib.value?.presentation === "kids");
const notNow = computed(() => lib.value?.access.allowed === false);
const channels = computed<Channel[]>(() =>
	live.value?.available ? live.value.channels : [],
);
const canRecord = computed(
	() => !kids.value && live.value?.features.record === true,
);

const snap = computed<WatchSnapshot>(
	() => (instance.value.snapshot as WatchSnapshot) ?? {},
);
const save = (patch: Partial<WatchSnapshot>) =>
	saveSnapshot({ ...snap.value, ...patch });

async function query<Q extends keyof VideoQueries>(
	capability: "video.library" | "tv.live",
	name: Q,
	params: VideoQueries[Q]["params"],
): Promise<VideoQueries[Q]["result"] | null> {
	const outcome = await ask<VideoQueries[Q]["result"]>(
		capability,
		name,
		params,
	);
	return outcome.ok ? outcome.result : null;
}

// ---- Playing ------------------------------------------------------------------------------

const allSessions = useVideoSession();
const session = computed(() =>
	allSessions.value?.widgetId === instance.value.id ? allSessions.value : null,
);
/** The player shows while this widget has a session that has not stopped. */
const showPlayer = computed(
	() => !!session.value && session.value.state !== "stopped",
);
watch(
	() => session.value?.desired === "playing",
	(holds) => {
		if (holds !== instance.value.holds) setHold(holds);
	},
	{ immediate: true },
);

const playingItem = ref<VideoItem | null>(null);
const nextEpisode = ref<VideoItem | null>(null);

async function play(
	item: VideoItem,
	startSec = 0,
	tracks: { audioTrack?: number; subtitle?: number } = {},
) {
	playingItem.value = item;
	const detail = detailOf(item);
	const r = await invoke("video.play", {
		widgetId: instance.value.id,
		id: item.id,
		title: item.name.slice(0, 200),
		...(detail ? { detail: detail.slice(0, 200) } : {}),
		...(item.poster ? { artworkUrl: item.poster.small } : {}),
		...(startSec > 0 ? { startSec } : {}),
		...tracks,
	});
	if (r.status !== "ok")
		return toast(t("widgets.watchView.errors.failed"), "watch");
	save({
		playing: {
			id: item.id,
			positionSec: startSec,
			title: item.name,
			...(detail ? { detail } : {}),
		},
	});
	nextEpisode.value = null;
	if (item.kind === "episode" && item.seasonId) {
		const season = await query("video.library", "video.item", {
			id: item.seasonId,
		});
		const list = season?.children ?? [];
		const at = list.findIndex((e) => e.id === item.id);
		nextEpisode.value =
			at >= 0 ? (list.slice(at + 1).find((e) => e.playable) ?? null) : null;
	}
}

async function playChannel(c: Channel, audioTrack?: number) {
	playingItem.value = null;
	nextEpisode.value = null;
	const detail = c.now?.title;
	const r = await invoke("video.play", {
		widgetId: instance.value.id,
		id: c.id,
		live: true,
		title: c.name.slice(0, 200),
		...(detail ? { detail: detail.slice(0, 200) } : {}),
		...(c.logo ? { artworkUrl: c.logo.small } : {}),
		...(audioTrack !== undefined ? { audioTrack } : {}),
	});
	if (r.status !== "ok")
		return toast(t("widgets.watchView.errors.failed"), "watch");
	save({ playing: { id: c.id, live: true, title: c.name } });
}

function changeChannel(step: 1 | -1) {
	const list = channels.value;
	const at = list.findIndex((c) => c.id === session.value?.id);
	const next = list[(at + step + list.length) % list.length];
	if (next) void playChannel(next);
}

function retry() {
	const s = session.value;
	const p = snap.value.playing;
	if (!s || !p) return;
	if (p.live) {
		const c = channels.value.find((x) => x.id === p.id);
		if (c) void playChannel(c);
		return;
	}
	void play(
		playingItem.value ?? {
			id: p.id,
			kind: "film",
			name: p.title,
			playable: true,
		},
		s.positionSec,
	);
}

function changeTracks(choice: { audioTrack?: number; subtitle?: number }) {
	const s = session.value;
	if (!s) return;
	const audioTrack = choice.audioTrack ?? s.src?.audioTrack;
	if (s.live) {
		const c = channels.value.find((x) => x.id === s.id);
		if (c) void playChannel(c, audioTrack);
		return;
	}
	const item = playingItem.value;
	if (!item) return;
	void play(item, s.positionSec, {
		...(audioTrack !== undefined ? { audioTrack } : {}),
		...(choice.subtitle !== undefined ? { subtitle: choice.subtitle } : {}),
	});
}

// The position is part of the snapshot, saved now and then while playing.
let lastSaved = 0;
watch(
	() => session.value?.positionSec,
	(position) => {
		const p = snap.value.playing;
		if (!p || p.live || position === undefined) return;
		if (
			Math.abs(position - (p.positionSec ?? 0)) < 15 &&
			Date.now() - lastSaved < 15_000
		)
			return;
		lastSaved = Date.now();
		save({ playing: { ...p, positionSec: Math.floor(position) } });
	},
);
onBeforeUnmount(() => {
	const p = snap.value.playing;
	const s = session.value;
	if (p && s && !p.live)
		save({ playing: { ...p, positionSec: Math.floor(s.positionSec) } });
});

/** Back from a resumed widget with nothing playing: offer to carry on (never by itself). */
const resumable = computed(() =>
	!showPlayer.value && snap.value.playing ? snap.value.playing : null,
);
async function resume() {
	const p = resumable.value;
	if (!p) return;
	if (p.live) {
		const c = channels.value.find((x) => x.id === p.id);
		if (c) void playChannel(c);
		return;
	}
	const found = await query("video.library", "video.item", { id: p.id });
	if (found) void play(found.item, p.positionSec ?? 0);
}

// ---- Browsing -----------------------------------------------------------------------------

const libraries = computed(() => lib.value?.libraries ?? []);
const tabs = computed(() => {
	const out: Array<{ id: Tab; label: string }> = [];
	if (channels.value.length)
		out.push({ id: "guide", label: t("widgets.watchView.tabs.guide") });
	if (libraries.value.some((l) => l.kind === "recordings"))
		out.push({
			id: "recordings",
			label: t("widgets.watchView.tabs.recordings"),
		});
	if (libraries.value.some((l) => l.kind === "films"))
		out.push({ id: "films", label: t("widgets.watchView.tabs.films") });
	if (libraries.value.some((l) => l.kind === "series"))
		out.push({ id: "series", label: t("widgets.watchView.tabs.series") });
	if (lib.value?.features.search)
		out.push({ id: "search", label: t("widgets.watchView.tabs.search") });
	return out;
});
const tab = computed<Tab>({
	get: () => {
		const chosen = snap.value.tab;
		return chosen && tabs.value.some((x) => x.id === chosen)
			? chosen
			: (tabs.value[0]?.id ?? "films");
	},
	set: (next) => save({ tab: next, item: undefined, programme: undefined }),
});

const items = ref<VideoItem[]>([]);
const more = ref<string | undefined>();
const genres = ref<string[]>([]);
const genre = ref<string | null>(null);
const loading = ref(false);

async function loadList(append = false) {
	const kinds: Array<"films" | "series"> = kids.value
		? ["films", "series"]
		: tab.value === "films" || tab.value === "series"
			? [tab.value]
			: [];
	if (!kinds.length && tab.value !== "recordings") return;
	loading.value = true;
	const ids = libraries.value
		.filter((l) =>
			tab.value === "recordings" && !kids.value
				? l.kind === "recordings"
				: kinds.includes(l.kind as "films" | "series"),
		)
		.map((l) => l.id);
	const out: VideoItem[] = append ? [...items.value] : [];
	let nextCursor: string | undefined;
	for (const library of ids) {
		const r = await query("video.library", "video.list", {
			library,
			sort: tab.value === "recordings" ? "added" : "name",
			...(genre.value ? { genre: genre.value } : {}),
			...(append && more.value ? { cursor: more.value } : {}),
			limit: 60,
		});
		if (!r) continue;
		out.push(...r.items);
		if (!append && r.genres) genres.value = r.genres;
		nextCursor = ids.length === 1 ? r.next : undefined;
	}
	items.value = out;
	more.value = nextCursor;
	loading.value = false;
}
watch([tab, genre, () => libraries.value.length, kids], () => void loadList(), {
	immediate: true,
});

const home = ref<VideoQueries["video.home"]["result"] | null>(null);
async function loadHome() {
	home.value = await query("video.library", "video.home", { limit: 20 });
}
// The provider republishes when something changed elsewhere (watched on the television).
watch(
	() => lib.value?.updatedAt,
	() => void loadHome(),
	{ immediate: true },
);
const continueWatching = computed(() => [
	...(home.value?.continueWatching ?? []),
	...(home.value?.nextUp ?? []).filter(
		(n) => !home.value?.continueWatching.some((c) => c.id === n.id),
	),
]);

const text = ref(snap.value.search ?? "");
const results = ref<VideoItem[]>([]);
async function search() {
	const value = text.value.trim();
	if (!value) return;
	save({ search: value });
	results.value =
		(await query("video.library", "video.search", { text: value, limit: 40 }))
			?.items ?? [];
}

// ---- An open item -------------------------------------------------------------------------

const opened = ref<VideoQueries["video.item"]["result"] | null>(null);
watch(
	() => snap.value.item,
	async (id) => {
		opened.value = id
			? await query("video.library", "video.item", {
					id,
					// Kids: a series opens straight to its episodes, in order.
					...(kids.value ? { episodes: true } : {}),
				})
			: null;
	},
	{ immediate: true },
);
const openItem = (i: VideoItem) => {
	if (i.playable && kids.value) return void play(i, i.resumeSec ?? 0);
	save({ item: i.id });
};
const back = () => {
	const o = opened.value;
	// From an episode list, back to the season list of its series.
	if (o?.item.kind === "season" && o.item.seriesId && !kids.value)
		return save({ item: o.item.seriesId });
	save({ item: undefined, programme: undefined });
};
/** Kids: the next unwatched episode first. */
const episodes = computed(() => {
	const list = opened.value?.children ?? [];
	if (!kids.value) return list;
	const next = list.findIndex((e) => e.playable && !e.played);
	return next > 0 ? [...list.slice(next), ...list.slice(0, next)] : list;
});

// ---- Programmes and recordings ------------------------------------------------------------

const guideCachedAt = ref<string | null>(null);
const programme = ref<Programme | null>(null);
watch(
	() => snap.value.programme,
	async (id) => {
		programme.value = id
			? ((await query("tv.live", "tv.programme", { id }))?.programme ?? null)
			: null;
	},
	{ immediate: true },
);
const channelOf = (p: Programme) =>
	channels.value.find((c) => c.id === p.channelId);
const time = (instant: string) =>
	formatClock(instant, settings.value.locale, settings.value.timeZone);

const recordings = ref<{ timers: RecordingTimer[]; series: SeriesRecording[] }>(
	{
		timers: [],
		series: [],
	},
);
async function loadRecordings() {
	recordings.value = (await query("tv.live", "tv.recordings", {})) ?? {
		timers: [],
		series: [],
	};
}
watch(
	tab,
	(x) => {
		if (x === "recordings") void loadRecordings();
	},
	{ immediate: true },
);

async function record(p: Programme, series: boolean) {
	const r = await invoke("plugin.jellyfin.record", {
		instanceId: p.id.split("/")[0],
		programme: p.id,
		...(series ? { series: true } : {}),
	});
	toast(
		r.status === "ok"
			? t(
					series
						? "widgets.watchView.seriesRecordingSet"
						: "widgets.watchView.recordingSet",
				)
			: t("widgets.watchView.recordFailed"),
		"watch",
	);
	if (r.status === "ok") {
		programme.value =
			(await query("tv.live", "tv.programme", { id: p.id }))?.programme ?? p;
		void loadRecordings();
	}
}
async function cancelRecording(id: string, series: boolean) {
	const r = await invoke("plugin.jellyfin.cancel-recording", {
		instanceId: id.split("/")[0],
		recording: id,
		...(series ? { series: true } : {}),
	});
	if (r.status !== "ok") toast(t("widgets.watchView.recordFailed"), "watch");
	void loadRecordings();
	if (programme.value)
		programme.value =
			(await query("tv.live", "tv.programme", { id: programme.value.id }))
				?.programme ?? programme.value;
}

const onTvNow = computed(() =>
	channels.value.map((c) => ({ c, p: c.now })).filter((x) => !!x.p),
);
const kidsTv = ref(false);
</script>

<template>
	<ElementPlaceholder v-if="!lib" />
	<div v-else-if="notNow" class="watch watch--notnow" data-watch-notnow>
		<SkyIcon name="clock" :size="96" />
		<p class="watch__big">{{ t("widgets.watchView.notNow") }}</p>
		<p v-if="lib.access.nextAllowedAt">
			{{
				t("widgets.watchView.notNowUntil", {
					time: time(lib.access.nextAllowedAt),
				})
			}}
		</p>
	</div>
	<div v-else-if="showPlayer" class="watch" :class="{ 'side-nav': sideNav }">
		<WatchPlayer
			:kids="kids"
			:next-episode="
				nextEpisode ? { id: nextEpisode.id, title: nextEpisode.name } : null
			"
			:can-channel="channels.length > 1"
			@close="save({ playing: undefined })"
			@guide="
				invoke('media.stop', {});
				save({ playing: undefined, tab: 'guide' });
			"
			@channel="changeChannel"
			@play-next="nextEpisode && play(nextEpisode)"
			@retry="retry"
			@tracks="changeTracks"
		/>
	</div>

	<!-- Kids presentation: big posters, Keep watching, On TV now (D4) -->
	<div v-else-if="kids" class="watch" data-watch-kids>
		<template v-if="opened">
			<SkyScrollArea class="watch__scroll">
				<div class="watch__posters watch__posters--big">
					<WatchPoster
						v-for="e in episodes"
						:key="e.id"
						big
						:name="e.name"
						:image="(e.wide ?? e.poster)?.screen"
						:disabled="!e.playable"
						@click="play(e, e.resumeSec ?? 0)"
					/>
				</div>
			</SkyScrollArea>
			<nav class="watch__nav" :class="{ 'side-nav__nav': sideNav }">
				<SkyButton
					size="large"
					icon="previous"
					:label="t('widgets.watchView.back')"
					@click="back"
				/>
			</nav>
		</template>
		<template v-else-if="kidsTv">
			<SkyScrollArea class="watch__scroll">
				<div class="watch__posters watch__posters--big">
					<WatchPoster
						v-for="x in onTvNow"
						:key="x.c.id"
						big
						:name="x.p?.title"
						:image="(x.p?.image ?? x.c.logo)?.screen"
						@click="playChannel(x.c)"
					/>
				</div>
			</SkyScrollArea>
			<nav class="watch__nav" :class="{ 'side-nav__nav': sideNav }">
				<SkyButton
					size="large"
					icon="previous"
					:label="t('widgets.watchView.back')"
					@click="kidsTv = false"
				/>
			</nav>
		</template>
		<template v-else>
			<form v-if="tab === 'search'" class="watch__row" @submit.prevent="search">
				<TextField
					v-model="text"
					type="search"
					:maxlength="200"
					:label="t('widgets.watchView.tabs.search')"
					:placeholder="t('widgets.watchView.searchHint')"
					@enter="search"
				/>
				<SkyButton
					variant="primary"
					size="large"
					icon="search"
					:label="t('widgets.watchView.tabs.search')"
					@click="search"
				/>
				<SkyButton
					size="large"
					icon="previous"
					:label="t('widgets.watchView.back')"
					@click="tab = 'films'"
				/>
			</form>
			<SkyScrollArea class="watch__scroll">
				<div class="watch__posters watch__posters--big">
					<WatchPoster
						v-for="i in tab === 'search' ? results : items"
						:key="i.id"
						big
						fallback
						:name="i.name"
						:image="i.poster?.screen"
						@click="openItem(i)"
					/>
				</div>
			</SkyScrollArea>
			<nav class="watch__nav" :class="{ 'side-nav__nav': sideNav }">
				<SkyButton
					v-if="resumable || continueWatching[0]"
					variant="primary"
					size="large"
					icon="play"
					:label="t('widgets.watchView.keepWatching')"
					@click="
						resumable
							? resume()
							: play(continueWatching[0]!, continueWatching[0]!.resumeSec ?? 0)
					"
				/>
				<SkyButton
					v-if="onTvNow.length"
					size="large"
					icon="tv"
					:label="t('widgets.watchView.onTvNow')"
					@click="kidsTv = true"
				/>
				<SkyButton
					v-if="lib.features.search && tab !== 'search'"
					size="large"
					icon="search"
					:label="t('widgets.watchView.tabs.search')"
					@click="tab = 'search'"
				/>
			</nav>
		</template>
	</div>

	<!-- Standard presentation -->
	<div v-else class="watch" :class="{ 'side-nav': sideNav }" data-watch>
		<!-- A programme's details -->
		<template v-if="programme">
			<div class="watch__details" data-watch-programme>
				<img
					v-if="programme.image"
					class="watch__still"
					:src="programme.image.screen"
					alt=""
				/>
				<h3 class="watch__title">{{ programme.title }}</h3>
				<p class="watch__muted">
					{{ channelOf(programme)?.name }} · {{ time(programme.start) }}–{{
						time(programme.end)
					}}
					<template v-if="programme.rating"> · {{ programme.rating }}</template>
				</p>
				<p v-if="programme.episodeTitle">{{ programme.episodeTitle }}</p>
				<p v-if="programme.overview" class="watch__overview">
					{{ programme.overview }}
				</p>
				<div class="watch__row">
					<SkyButton
						v-if="isOn(programme, nowMs) && channelOf(programme)"
						variant="primary"
						icon="play"
						:label="t('widgets.watchView.watch')"
						:disabled="!!guideCachedAt"
						@click="playChannel(channelOf(programme)!)"
					/>
					<template v-if="canRecord">
						<SkyButton
							v-if="programme.timer"
							icon="stop"
							:label="t('widgets.watchView.cancelRecording')"
							@click="cancelRecording(programme.timer, false)"
						/>
						<SkyButton
							v-else
							icon="pin"
							:label="t('widgets.watchView.record')"
							data-watch="record"
							@click="record(programme, false)"
						/>
						<template v-if="programme.flags?.series">
							<SkyButton
								v-if="programme.seriesTimer"
								:label="t('widgets.watchView.cancelSeriesRecording')"
								@click="cancelRecording(programme.seriesTimer, true)"
							/>
							<SkyButton
								v-else
								:label="t('widgets.watchView.recordSeries')"
								@click="record(programme, true)"
							/>
						</template>
					</template>
				</div>
			</div>
			<nav class="watch__nav" :class="{ 'side-nav__nav': sideNav }">
				<SkyButton
					icon="previous"
					:label="t('widgets.watchView.back')"
					@click="back"
				/>
			</nav>
		</template>

		<!-- An item's details: a film or episode, or a series' seasons and episodes -->
		<template v-else-if="opened">
			<SkyScrollArea class="watch__scroll">
				<div class="watch__details" data-watch-item>
					<div class="watch__hero">
						<img
							v-if="opened.item.poster"
							class="watch__hero-poster"
							:src="opened.item.poster.screen"
							alt=""
						/>
						<div>
							<h3 class="watch__title">{{ opened.item.name }}</h3>
							<p class="watch__muted">
								<template v-if="opened.item.seriesName"
									>{{ opened.item.seriesName }} ·
								</template>
								<template v-if="numbering(opened.item)"
									>{{ numbering(opened.item) }} ·
								</template>
								<template v-if="opened.item.year"
									>{{ opened.item.year }} ·
								</template>
								<template v-if="opened.item.runtimeSec">{{
									t("widgets.watchView.minutes", {
										n: minutes(opened.item.runtimeSec),
									})
								}}</template>
								<template v-if="opened.item.rating">
									· {{ opened.item.rating }}</template
								>
							</p>
							<p v-if="opened.item.overview" class="watch__overview">
								{{ opened.item.overview }}
							</p>
							<div v-if="opened.item.playable" class="watch__row">
								<template v-if="opened.item.resumeSec">
									<SkyButton
										variant="primary"
										icon="play"
										:label="
											t('widgets.watchView.resumeFrom', {
												n: minutes(opened.item.resumeSec),
											})
										"
										data-watch="resume"
										@click="play(opened.item, opened.item.resumeSec)"
									/>
									<SkyButton
										:label="t('widgets.watchView.fromStart')"
										@click="play(opened.item, 0)"
									/>
								</template>
								<SkyButton
									v-else
									variant="primary"
									icon="play"
									:label="t('widgets.watchView.play')"
									data-watch="play"
									@click="play(opened.item, 0)"
								/>
							</div>
							<div v-else-if="opened.nextUp" class="watch__row">
								<SkyButton
									variant="primary"
									icon="play"
									:label="t('widgets.watchView.playNextUp')"
									@click="save({ item: opened.nextUp })"
								/>
							</div>
						</div>
					</div>
					<ul v-if="opened.children.length" class="watch__list">
						<li v-for="c in opened.children" :key="c.id">
							<button
								type="button"
								class="watch__entry"
								:class="{ 'watch__entry--next': c.id === opened.nextUp }"
								@click="
									c.playable ? play(c, c.resumeSec ?? 0) : save({ item: c.id })
								"
							>
								<img
									v-if="c.wide ?? c.poster"
									:src="(c.wide ?? c.poster)!.small"
									alt=""
									loading="lazy"
								/>
								<span class="watch__entry-text">
									<strong>{{ numbering(c) }} {{ c.name }}</strong>
									<small v-if="c.runtimeSec" class="watch__muted">{{
										t("widgets.watchView.minutes", { n: minutes(c.runtimeSec) })
									}}</small>
								</span>
								<SkyIcon
									v-if="c.played"
									name="check"
									:size="24"
									:aria-label="t('widgets.watchView.watched')"
								/>
								<small v-else-if="c.unplayedCount" class="watch__count">{{
									c.unplayedCount
								}}</small>
							</button>
						</li>
					</ul>
				</div>
			</SkyScrollArea>
			<nav class="watch__nav" :class="{ 'side-nav__nav': sideNav }">
				<SkyButton
					icon="previous"
					:label="t('widgets.watchView.back')"
					@click="back"
				/>
			</nav>
		</template>

		<template v-else>
			<div v-if="resumable" class="watch__row watch__resume">
				<span>{{
					t("widgets.watchView.resumeTitle", { title: resumable.title })
				}}</span>
				<SkyButton
					variant="primary"
					icon="play"
					:label="t('widgets.watchView.resume')"
					@click="resume"
				/>
			</div>
			<WatchGuide
				v-if="tab === 'guide'"
				class="watch__scroll"
				:channels="channels"
				@open="(p) => save({ programme: p.id })"
				@stale="(at) => (guideCachedAt = at)"
			/>
			<SkyScrollArea v-else-if="tab === 'recordings'" class="watch__scroll">
				<section
					v-if="recordings.timers.length || recordings.series.length"
					class="watch__section"
				>
					<h4>{{ t("widgets.watchView.scheduled") }}</h4>
					<ul class="watch__list">
						<li v-for="x in recordings.timers" :key="x.id" class="watch__entry">
							<span class="watch__entry-text">
								<strong>{{ x.title }}</strong>
								<small class="watch__muted">
									{{
										x.state === "recording"
											? t("widgets.watchView.recordingNow")
											: time(x.start)
									}}
								</small>
							</span>
							<SkyButton
								variant="quiet"
								:label="t('widgets.watchView.cancel')"
								@click="cancelRecording(x.id, false)"
							/>
						</li>
						<li v-for="x in recordings.series" :key="x.id" class="watch__entry">
							<span class="watch__entry-text">
								<strong>{{ x.title }}</strong>
								<small class="watch__muted">{{
									t("widgets.watchView.seriesRecording")
								}}</small>
							</span>
							<SkyButton
								variant="quiet"
								:label="t('widgets.watchView.cancel')"
								@click="cancelRecording(x.id, true)"
							/>
						</li>
					</ul>
				</section>
				<div class="watch__posters">
					<WatchPoster
						v-for="i in items"
						:key="i.id"
						fallback
						:name="i.name"
						:image="(i.poster ?? i.wide)?.small"
						@click="openItem(i)"
					/>
				</div>
			</SkyScrollArea>
			<template v-else>
				<form
					v-if="tab === 'search'"
					class="watch__row"
					@submit.prevent="search"
				>
					<TextField
						v-model="text"
						type="search"
						:maxlength="200"
						:label="t('widgets.watchView.tabs.search')"
						:placeholder="t('widgets.watchView.searchHint')"
						@enter="search"
					/>
					<SkyButton
						variant="primary"
						icon="search"
						:label="t('widgets.watchView.tabs.search')"
						@click="search"
					/>
				</form>
				<div v-else-if="genres.length" class="watch__row watch__genres">
					<SkyButton
						:label="t('widgets.watchView.allGenres')"
						:pressed="genre === null"
						@click="genre = null"
					/>
					<SkyButton
						v-for="g in genres.slice(0, 12)"
						:key="g"
						:label="g"
						:pressed="genre === g"
						@click="genre = g"
					/>
				</div>
				<p
					v-if="!loading && (tab === 'search' ? results : items).length === 0"
					class="watch__muted"
				>
					{{ t("widgets.watchView.empty") }}
				</p>
				<SkyScrollArea class="watch__scroll">
					<div class="watch__posters">
						<WatchPoster
							v-for="i in tab === 'search' ? results : items"
							:key="i.id"
							fallback
							:name="i.name"
							:image="i.poster?.small"
							:seen="i.played"
							@click="openItem(i)"
						/>
						<SkyButton
							v-if="more && tab !== 'search'"
							:label="t('widgets.watchView.more')"
							:disabled="loading"
							@click="loadList(true)"
						/>
					</div>
				</SkyScrollArea>
			</template>
			<WatchContinue
				v-if="continueWatching.length"
				:items="continueWatching"
				@open="openItem"
			/>
			<nav class="watch__nav" :class="{ 'side-nav__nav': sideNav }">
				<SkyTabs
					:vertical="sideNav"
					v-model="tab"
					:tabs="tabs"
					:label="t('widgets.watchView.choose')"
				/>
			</nav>
		</template>
	</div>
</template>

<style scoped>
.watch {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
	block-size: 100%;
	min-block-size: 0;
}
.watch--notnow {
	align-items: center;
	justify-content: center;
	text-align: center;
}
.watch__big {
	margin: 0;
	font-size: var(--sky-text-title);
}
.watch__scroll {
	flex: 1;
	min-block-size: 0;
}
.watch__row {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--sky-hit-gap);
}
.watch__nav {
	display: flex;
	flex-wrap: wrap;
	gap: var(--sky-hit-gap);
}
.watch__title {
	margin: 0;
	font-size: var(--sky-text-large);
}
.watch__muted {
	margin: 0;
	color: var(--sky-text-muted);
}
.watch__overview {
	max-inline-size: 60ch;
}
.watch__details {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
}
.watch__hero {
	display: flex;
	gap: var(--sky-space-3);
}
.watch__hero-poster {
	inline-size: 10rem;
	aspect-ratio: 2 / 3;
	object-fit: cover;
	border-radius: var(--sky-radius-m);
}
.watch__still {
	inline-size: 100%;
	max-inline-size: 32rem;
	border-radius: var(--sky-radius-m);
}
.watch__posters {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(8rem, 1fr));
	gap: var(--sky-space-2);
}
.watch__posters--big {
	grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr));
	gap: var(--sky-space-3);
}
.watch__list {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
	margin: 0;
	padding: 0;
	list-style: none;
}
.watch__entry {
	display: flex;
	align-items: center;
	gap: var(--sky-space-2);
	inline-size: 100%;
	min-block-size: var(--sky-hit-min);
	padding: var(--sky-space-1);
	border: 1px solid var(--sky-border);
	border-radius: var(--sky-radius-m);
	background: none;
	color: inherit;
	font: inherit;
	text-align: start;
}
.watch__entry img {
	inline-size: 8rem;
	aspect-ratio: 16 / 9;
	object-fit: cover;
	border-radius: var(--sky-radius-s);
}
.watch__entry--next {
	border-color: var(--sky-accent);
}
.watch__entry-text {
	flex: 1;
	display: flex;
	flex-direction: column;
	min-inline-size: 0;
}
.watch__count {
	padding: 0 var(--sky-space-1);
	border-radius: var(--sky-radius-s);
	background: var(--sky-accent);
	color: var(--sky-accent-text);
}
.watch__section h4 {
	margin: 0 0 var(--sky-space-1);
}
.watch__resume {
	justify-content: space-between;
	padding: var(--sky-space-2);
	border-radius: var(--sky-radius-m);
	background: var(--sky-surface-muted);
}
</style>
