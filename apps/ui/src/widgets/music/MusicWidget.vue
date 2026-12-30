<script setup lang="ts">
/**
 * Music widget (docs/plugins/music-assistant.md, "Media widget: music"): browse the
 * `media.library`, open items, search, and play on a chosen `media.players` speaker. Navigation
 * (the categories, or Back from an open item) and the player bar stay at the bottom, within
 * reach; the content scrolls above them. Tab, item, search and chosen player are the resume snapshot
 * (design 4.2: 24 hours); playback position is the provider's.
 *
 * A library whose provider has no speakers of its own (Jellyfin, D6) plays only on the core's hub
 * player (ADR-030), shown as "This hub".
 */
import {
	searchFor,
	type HubPlayerState,
	type LibrarySnapshot,
} from "@skyhold/core";
import type {
	MediaItem,
	MediaKind,
	MediaLibraryState,
	MediaPlayer,
	MediaQueries,
} from "@skyhold/sdk";
import { effectivePlayer } from "@skyhold/sdk";
import {
	SkyButton,
	SkyDialog,
	SkyIcon,
	SkyScrollArea,
	SkySlider,
	SkyTabs,
} from "@skyhold/ui-kit";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../../bridge/useCore";
import {
	useCapability,
	useCapabilityQuery,
	useWidgetSources,
} from "../../capabilities";
import { useNow } from "../../time";
import ElementPlaceholder from "../ElementPlaceholder.vue";
import { useSideNav, useWidget } from "../context";
import { useToast } from "../../toast";
import SearchForm from "../SearchForm.vue";
import { useListed } from "../useListed";
import { useSearch } from "../useSearch";
import NowPlayingView from "./NowPlayingView.vue";
import SeekBar from "./SeekBar.vue";
import { clock, livePosition, usePlayers } from "./usePlayers";
import MediaMuteButton from "../../MediaMuteButton.vue";
import { useMediaVolume } from "../../mediaVolume";

interface Snapshot extends LibrarySnapshot {
	player?: string;
}

const { t } = useI18n();
const { instance, saveSnapshot } = useWidget();
const sideNav = useSideNav();
const ask = useCapabilityQuery();
const invoke = useInvoke();
const now = useNow();
const library = useCapability("media.library");
const hub = useCoreState<HubPlayerState | null>("media.hubPlayer", null);
const sources = useWidgetSources();
const selectedLibrary = useCoreState<{ provider: string } | null>(
	"plugins.capabilities.media.library",
	null,
);
/** The library's provider instance: the widget's mapping, else the core's choice. */
const libraryInstance = computed(
	() => sources.value["media.library"]?.[0] ?? selectedLibrary.value?.provider,
);
const { players: speakers, stale: speakersStale } = usePlayers(libraryInstance);
/** The library's provider has no speakers of its own: play on this hub only (D6). */
const hubOnly = computed(
	() =>
		!!libraryInstance.value &&
		!speakers.value.some((p) => p.id.startsWith(`${libraryInstance.value}/`)),
);
/** The hub player as a player the bar can show and control with `player: "hub"`. */
/** This hub plays at the hub's Media volume (ADR-036); a speaker has its own. */
const mediaVolume = useMediaVolume();
const hubPlayer = computed<MediaPlayer>(() => {
	const h = hub.value;
	const item = h?.queue[h.index];
	return {
		id: "hub",
		name: t("widgets.media.thisHub"),
		type: "hub",
		available: true,
		state: h?.desired === "playing" ? "playing" : item ? "paused" : "idle",
		...(item
			? {
					item: {
						title: item.title,
						...(item.artists ? { artists: item.artists } : {}),
						...(item.durationSec ? { durationSec: item.durationSec } : {}),
						...(item.artworkUrl
							? {
									artwork: {
										small: item.artworkUrl,
										screen: item.artworkUrl,
										full: item.artworkUrl,
									},
								}
							: {}),
					},
				}
			: {}),
		...(h ? { positionSec: h.positionSec, positionAt: h.measuredAt } : {}),
		volume: mediaVolume.level.value,
		muted: h?.muted === true,
		repeat: h?.repeat ?? "off",
		controls: { next: true, previous: true, seek: true },
	};
});
const players = computed<MediaPlayer[]>(() =>
	hubOnly.value ? [hubPlayer.value] : speakers.value,
);
const stale = computed(() => !hubOnly.value && speakersStale.value);
const snap = computed<Snapshot>(
	() => (instance.value.snapshot as Snapshot) ?? {},
);
const save = (patch: Snapshot) => saveSnapshot({ ...snap.value, ...patch });
const toast = useToast();

async function query<Q extends keyof MediaQueries>(
	capability: "media.library" | "media.players",
	name: Q,
	params: MediaQueries[Q]["params"],
): Promise<MediaQueries[Q]["result"] | null> {
	const outcome = await ask<MediaQueries[Q]["result"]>(
		capability,
		name,
		params,
	);
	return outcome.ok ? outcome.result : null;
}

// ---- Player -------------------------------------------------------------------------------

const player = computed<MediaPlayer | undefined>(() => {
	const list = players.value;
	if (hubOnly.value) return hubPlayer.value;
	return (
		list.find((p) => p.id === snap.value.player) ??
		list.find((p) => p.room && p.available) ??
		list.find((p) => p.hub && p.available) ??
		list.find((p) => p.available)
	);
});
/** What the chosen player is playing, through its group when it is in one. */
const shown = computed(() =>
	player.value?.id === "hub"
		? hubPlayer.value
		: player.value
			? effectivePlayer(players.value, player.value)
			: undefined,
);
const position = computed(() =>
	shown.value ? livePosition(shown.value, now) : null,
);
const choosing = ref(false);
const can = (control: "next" | "previous" | "seek") =>
	shown.value?.controls?.[control] !== false;

async function control(commandId: string, args: Record<string, unknown> = {}) {
	if (!shown.value) return;
	const result = await invoke(commandId, { player: shown.value.id, ...args });
	if (result.status !== "ok") toast(t("widgets.media.failed"), "music.result");
}
async function enqueue(
	item: MediaItem,
	mode: "play" | "next" | "add",
	startItem?: MediaItem,
) {
	if (!player.value) return;
	const result = await invoke("media.enqueue", {
		player: player.value.id,
		item: item.id,
		mode,
		...(startItem ? { startItem: startItem.id } : {}),
	});
	if (result.status !== "ok") toast(t("widgets.media.failed"), "music.result");
	else if (mode !== "play")
		toast(
			t(mode === "next" ? "widgets.media.playingNext" : "widgets.media.added", {
				name: item.name,
			}),
			"music.result",
		);
}
/**
 * Volume is a button that lays a slider over the player bar, so the bar's buttons keep one line
 * at any width. A press elsewhere, or the close button, hides it.
 */
const volumeOpen = ref(false);
const volumePanel = ref<HTMLElement | null>(null);
const outsideVolume = (e: PointerEvent) => {
	if (volumePanel.value && !volumePanel.value.contains(e.target as Node))
		volumeOpen.value = false;
};
watch(volumeOpen, (on) => {
	if (on) document.addEventListener("pointerdown", outsideVolume, true);
	else document.removeEventListener("pointerdown", outsideVolume, true);
});
onBeforeUnmount(() =>
	document.removeEventListener("pointerdown", outsideVolume, true),
);
/** What plays on this hub can be muted; one touch turns the sound on again. */
const hubMuted = computed(
	() => shown.value?.id === "hub" && shown.value.muted === true,
);
function volume() {
	if (hubMuted.value) void mediaVolume.mute(false);
	else volumeOpen.value = !volumeOpen.value;
}
function setVolume(level: number) {
	if (shown.value?.id === "hub") return void mediaVolume.set(level);
	void control("media.volume", { level });
}

// ---- Browse -------------------------------------------------------------------------------

const categories = computed(
	() => (library.data.value as MediaLibraryState | null)?.categories ?? [],
);
const tab = computed<string>({
	get: () => snap.value.tab ?? "home",
	set: (next) => save({ tab: next, item: undefined }),
});
const tabs = computed(() => [
	{ id: "home", label: t("widgets.media.home") },
	...categories.value
		.filter((k) => k !== "track" && k !== "episode")
		.map((k) => ({ id: k, label: t(`widgets.media.kinds.${k}`) })),
	{ id: "search", label: t("widgets.media.search") },
]);

const list = ref<MediaItem[]>([]);
const next = ref<string | undefined>();
const loading = ref(false);
async function load(more = false) {
	const kind = tab.value;
	loading.value = true;
	if (kind === "home") {
		list.value =
			(await query("media.library", "media.recent", { limit: 30 }))?.items ??
			[];
		next.value = undefined;
	} else if (kind !== "search") {
		const result = await query("media.library", "media.list", {
			kind: kind as MediaKind,
			limit: 60,
			...(more && next.value ? { cursor: next.value } : {}),
		});
		list.value = more
			? [...list.value, ...(result?.items ?? [])]
			: (result?.items ?? []);
		next.value = result?.next;
	}
	loading.value = false;
}
watch(tab, () => void load(), { immediate: true });

const search = useSearch<MediaItem>(
	() => snap.value,
	save,
	async (words) =>
		(await query("media.library", "media.search", searchFor(words)))?.items ??
		null,
);

const opened = ref<{ item: MediaItem; children: MediaItem[] } | null>(null);
watch(
	() => snap.value.item,
	async (id) => {
		const found = id
			? await query("media.library", "media.item", { id })
			: null;
		if (id !== snap.value.item) return;
		opened.value = found;
		if (!id || found) return;
		// Back to where it was chosen, to try it again.
		save({ item: undefined });
		toast(t("widgets.media.failed"), "music.result");
	},
	{ immediate: true },
);
const collection = (k: MediaKind) =>
	["album", "playlist", "podcast", "audiobook"].includes(k);
const shownList = computed(() =>
	tab.value === "search" ? search.found : list.value,
);
useListed(() => {
	// Now playing covers it.
	if (snap.value.now && shown.value) return [];
	return opened.value ? opened.value.children : shownList.value;
});
</script>

<template>
	<ElementPlaceholder v-if="!library.data.value && !players.length" />
	<div v-else class="music" :class="{ 'side-nav': sideNav }">
		<NowPlayingView
			v-if="snap.now && shown"
			:player="shown"
			:hub="hub"
			:position="position"
			:stale="stale"
			@back="save({ now: undefined })"
		/>
		<template v-else-if="opened">
			<h3 class="music__title">{{ opened.item.name }}</h3>
			<div class="music__row">
				<SkyButton
					v-if="opened.item.playable"
					variant="primary"
					icon="play"
					:label="t('widgets.media.play')"
					@click="enqueue(opened.item, 'play')"
				/>
				<SkyButton
					v-if="opened.item.playable"
					:label="t('widgets.media.playNext')"
					@click="enqueue(opened.item, 'next')"
				/>
				<SkyButton
					v-if="opened.item.playable"
					:label="t('widgets.media.addToQueue')"
					@click="enqueue(opened.item, 'add')"
				/>
			</div>
			<SkyScrollArea class="music__list-scroll">
				<ul class="music__list">
					<li v-for="c in opened.children" :key="c.id" class="music__entry">
						<button
							type="button"
							class="music__open"
							@click="
								collection(c.kind) || c.kind === 'artist'
									? save({ item: c.id })
									: enqueue(
											collection(opened.item.kind) ? opened.item : c,
											'play',
											collection(opened.item.kind) ? c : undefined,
										)
							"
						>
							<img
								v-if="c.artwork"
								:src="c.artwork.small"
								alt=""
								loading="lazy"
							/>
							<span>
								{{ c.name }}
								<small v-if="c.artists?.length" class="music__muted">{{
									c.artists.join(", ")
								}}</small>
							</span>
							<small v-if="c.durationSec" class="music__muted">{{
								clock(c.durationSec)
							}}</small>
						</button>
						<SkyButton
							v-if="c.playable"
							variant="quiet"
							:label="t('widgets.media.playNext')"
							@click="enqueue(c, 'next')"
						/>
						<SkyButton
							v-if="c.playable"
							variant="quiet"
							icon="plus"
							icon-only
							:label="t('widgets.media.addToQueue')"
							@click="enqueue(c, 'add')"
						/>
					</li>
				</ul>
			</SkyScrollArea>
			<nav class="music__nav" :class="{ 'side-nav__nav': sideNav }">
				<SkyButton
					class="side-nav__labelled"
					icon="chevronStart"
					:label="t('widgets.media.back')"
					@click="save({ item: undefined })"
				/>
			</nav>
		</template>

		<template v-else>
			<SearchForm
				v-if="tab === 'search'"
				v-model="search.text"
				:words="search.words"
				:state="search.state"
				:found="search.found.length"
				@search="search.run"
			/>
			<p v-else-if="!loading && list.length === 0" class="music__muted">
				{{ t("widgets.media.empty") }}
			</p>
			<SkyScrollArea class="music__grid-scroll">
				<div class="music__grid">
					<button
						v-for="i in shownList"
						:key="i.id"
						type="button"
						class="music__card"
						@click="
							collection(i.kind) || i.kind === 'artist'
								? save({ item: i.id })
								: enqueue(i, 'play')
						"
					>
						<img
							v-if="i.artwork"
							:src="i.artwork.small"
							alt=""
							loading="lazy"
						/>
						<span v-else class="music__card-none"
							><SkyIcon name="music" :size="40"
						/></span>
						<span class="music__name">{{ i.name }}</span>
						<small v-if="i.artists?.length" class="music__muted">{{
							i.artists.join(", ")
						}}</small>
					</button>
					<SkyButton
						v-if="next"
						class="music__more"
						:label="t('widgets.media.more')"
						:disabled="loading"
						@click="load(true)"
					/>
				</div>
			</SkyScrollArea>
			<nav class="music__nav" :class="{ 'side-nav__nav': sideNav }">
				<SkyTabs
					:vertical="sideNav"
					v-model="tab"
					:tabs="tabs"
					:label="t('widgets.media.choose')"
				/>
			</nav>
		</template>

		<!-- Player bar: always at the bottom of the widget -->
		<div class="music__bar" :class="{ 'music__bar--stale': stale }">
			<div class="music__bar-text">
				<button
					type="button"
					class="music__bar-open"
					:disabled="!shown"
					:aria-expanded="snap.now === true"
					:aria-label="t('widgets.media.queue.open')"
					data-music-open-now
					@click="save({ now: snap.now ? undefined : true })"
				>
					<img
						v-if="shown?.item?.artwork"
						class="music__bar-art"
						:src="shown.item.artwork.small"
						alt=""
					/>
					<span class="music__bar-names">
						<strong>{{
							shown?.item?.title ?? t("widgets.media.nothing")
						}}</strong>
						<small class="music__muted">
							{{ t("widgets.media.playingOn", { player: shown?.name ?? "—" }) }}
						</small>
					</span>
				</button>
			</div>
			<SeekBar
				v-if="position !== null && shown?.item?.durationSec"
				class="music__bar-seek"
				:position="position"
				:duration="shown.item.durationSec"
				:seekable="can('seek') && !stale"
				times
				compact
				@seek="(seconds) => control('media.seek', { seconds })"
			/>
			<!-- The buttons keep together on one line, beside the progress or, in a narrow bar,
			     below it. -->
			<div class="music__bar-buttons">
				<SkyButton
					v-if="can('previous')"
					icon="previous"
					icon-only
					:label="t('widgets.media.previous')"
					:disabled="!shown || stale"
					@click="control('media.previous')"
				/>
				<SkyButton
					variant="shared"
					icon-only
					round
					:icon="shown?.state === 'playing' ? 'pause' : 'play'"
					:label="
						shown?.state === 'playing'
							? t('widgets.media.pause')
							: t('widgets.media.play')
					"
					:disabled="!shown || stale"
					@click="
						control(shown?.state === 'playing' ? 'media.pause' : 'media.play')
					"
				/>
				<SkyButton
					v-if="can('next')"
					icon="next"
					icon-only
					:label="t('widgets.media.next')"
					:disabled="!shown || stale"
					@click="control('media.next')"
				/>
				<SkyButton
					:icon="hubMuted ? 'speakerOff' : 'speaker'"
					icon-only
					:label="
						hubMuted ? t('widgets.media.unmute') : t('widgets.media.volume')
					"
					:aria-expanded="hubMuted ? undefined : volumeOpen"
					:disabled="!shown || stale"
					data-music-volume
					@click.stop="volume"
				/>
				<SkyButton
					icon="speakers"
					icon-only
					:label="t('widgets.media.choosePlayer')"
					data-music-choose-player
					@click="choosing = true"
				/>
			</div>
			<div
				v-if="volumeOpen && shown"
				ref="volumePanel"
				class="music__volume"
				data-music-volume-panel
				@click.stop
			>
				<MediaMuteButton
					v-if="shown.id === 'hub' && (hubMuted || shown.state === 'playing')"
					:muted="hubMuted"
					@mute="volumeOpen = false"
				/>
				<SkySlider
					class="music__volume-slider"
					:value="shown.volume ?? 0"
					:max="shown.maxVolume ?? 100"
					:label="t('widgets.media.volume')"
					@change="setVolume"
				/>
				<SkyButton
					icon-only
					icon="close"
					:label="t('common.close')"
					@click.stop="volumeOpen = false"
				/>
			</div>
		</div>
		<SkyDialog
			:open="choosing"
			:title="t('widgets.media.choosePlayer')"
			@close="choosing = false"
		>
			<div class="music__players">
				<SkyButton
					v-for="p in players.filter(
						(x) =>
							x.type !== 'group' ||
							!x.members?.every((m) => players.some((y) => y.id === m)),
					)"
					:key="p.id"
					:label="p.hub ? t('widgets.media.thisHub') : p.name"
					:pressed="p.id === player?.id"
					:disabled="!p.available"
					@click="
						save({ player: p.id });
						choosing = false;
					"
				/>
			</div>
		</SkyDialog>
	</div>
</template>

<style scoped>
.music {
	/* The bar's width, beside any side column: its layout follows it. */
	container: music / inline-size;
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
	block-size: 100%;
	min-block-size: 0;
}
.music__row {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--sky-hit-gap);
}
.music__title {
	margin: 0;
	font-size: var(--sky-text-large);
}
.music__grid-scroll,
.music__list-scroll {
	flex: 1;
}
.music__grid {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
	align-content: start;
	gap: var(--sky-space-1);
}
.music__more {
	grid-column: 1 / -1;
}
.music__nav {
	display: flex;
	flex-wrap: wrap;
	gap: var(--sky-hit-gap);
	padding-block-start: var(--sky-space-1);
	border-block-start: 1px solid var(--sky-border);
}
.music__card {
	display: flex;
	min-inline-size: 0;
	overflow-wrap: anywhere;
	flex-direction: column;
	gap: 4px;
	padding: var(--sky-space-1);
	border: 2px solid var(--sky-border);
	border-radius: var(--sky-radius-m);
	background: var(--sky-surface);
	color: var(--sky-text);
	font: inherit;
	text-align: start;
	cursor: pointer;
}
.music__card img,
.music__card-none {
	aspect-ratio: 1;
	inline-size: 100%;
	border-radius: var(--sky-radius-s);
	object-fit: cover;
}
.music__card-none {
	display: flex;
	align-items: center;
	justify-content: center;
	background: var(--sky-surface-muted);
}
.music__name {
	font-size: var(--sky-text-body);
}
.music__list {
	margin: 0;
	padding: 0;
	list-style: none;
}
.music__entry {
	display: flex;
	align-items: center;
	gap: var(--sky-space-1);
	border-block-end: 1px solid var(--sky-border);
}
.music__open {
	display: flex;
	flex: 1;
	align-items: center;
	gap: var(--sky-space-2);
	min-block-size: var(--sky-hit-min);
	padding: 0;
	border: 0;
	background: none;
	color: inherit;
	font: inherit;
	font-size: var(--sky-text-body);
	text-align: start;
	cursor: pointer;
}
.music__open img {
	inline-size: 56px;
	block-size: 56px;
	border-radius: var(--sky-radius-s);
}
.music__open {
	min-inline-size: 0;
}
.music__open img {
	flex: none;
}
.music__open span {
	display: flex;
	flex: 1;
	flex-direction: column;
	min-inline-size: 0;
	overflow-wrap: anywhere;
}
.music__muted {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
/* The item on top; the progress and the buttons share the line below. */
.music__bar {
	position: relative;
	display: grid;
	grid-template:
		"text text" auto
		"seek buttons" auto / minmax(0, 1fr) auto;
	align-items: center;
	gap: var(--sky-space-1) var(--sky-space-2);
	padding: var(--sky-space-1);
	border-radius: var(--sky-radius-m);
	background: var(--sky-surface-muted);
}
.music__bar--stale {
	opacity: 0.6;
}
.music__bar-art {
	inline-size: 64px;
	block-size: 64px;
	border-radius: var(--sky-radius-s);
	object-fit: cover;
}
.music__bar-open {
	display: flex;
	align-items: center;
	gap: var(--sky-space-1);
	min-block-size: var(--sky-hit-min);
	padding: 0;
	border: 0;
	background: none;
	color: inherit;
	font: inherit;
	text-align: start;
	cursor: pointer;
}
.music__bar-names {
	display: flex;
	flex-direction: column;
	min-inline-size: 0;
	overflow-wrap: anywhere;
}
.music__bar-text {
	grid-area: text;
	display: flex;
	flex-direction: column;
	min-inline-size: 0;
	font-size: var(--sky-text-body);
}
.music__bar-seek {
	grid-area: seek;
}
.music__bar-buttons {
	grid-area: buttons;
	display: flex;
	gap: var(--sky-space-1);
	justify-self: end;
}
/* Too narrow for the progress beside the buttons: each has a line. */
@container music (inline-size < 480px) {
	.music__bar {
		grid-template:
			"text" auto
			"seek" auto
			"buttons" auto / minmax(0, 1fr);
	}
}
/* Over the whole bar, so it fits however narrow the bar is. */
.music__volume {
	position: absolute;
	inset: 0;
	z-index: 1;
	display: flex;
	align-items: center;
	gap: var(--sky-space-2);
	padding: var(--sky-space-1) var(--sky-space-2);
	border-radius: inherit;
	background: var(--sky-surface-muted);
}
.music__volume-slider {
	flex: 1;
	min-inline-size: 0;
}
.music__players {
	display: flex;
	flex-direction: column;
	gap: var(--sky-hit-gap);
}
</style>
