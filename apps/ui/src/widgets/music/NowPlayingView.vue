<script setup lang="ts">
/**
 * The Music widget's now playing view (docs/plugins/music-assistant.md, "Now playing view"): large
 * artwork, a bar to seek, shuffle, repeat and the queue, where an entry can be played or removed.
 * The player bar below it keeps play, skip and volume. The queue is read again when the item
 * changes, after a change made here, and now and then, since others change it too.
 */
import type { HubPlayerState } from "@skyhold/core";
import type { MediaPlayer, MediaQueries, QueueEntry } from "@skyhold/sdk";
import { SkyButton, SkyScrollArea } from "@skyhold/ui-kit";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useInvoke } from "../../bridge/useCore";
import { useCapabilityQuery } from "../../capabilities";
import { useToast } from "../../toast";
import SeekBar from "./SeekBar.vue";
import { clock } from "./usePlayers";

const REFRESH_MS = 15_000;
const PAGE = 100;
const NEXT_REPEAT = { off: "all", all: "one", one: "off" } as const;

const props = defineProps<{
	player: MediaPlayer;
	/** The hub player's own queue, when that is the player. */
	hub: HubPlayerState | null;
	position: number | null;
	stale: boolean;
}>();
const emit = defineEmits<{ back: [] }>();
const { t } = useI18n();
const ask = useCapabilityQuery();
const invoke = useInvoke();
const toast = useToast();

const isHub = computed(() => props.player.id === "hub");
const loaded = ref<QueueEntry[]>([]);
const current = ref<number | undefined>();
const next = ref<string | undefined>();
const failed = ref(false);
let asked = 0;

async function load(more = false) {
	if (isHub.value) return;
	const turn = ++asked;
	const outcome = await ask<MediaQueries["media.queue"]["result"]>(
		"media.players",
		"media.queue",
		{
			player: props.player.id,
			limit: PAGE,
			...(more && next.value ? { cursor: next.value } : {}),
		},
	);
	// A later request, or another player, wins.
	if (turn !== asked) return;
	failed.value = !outcome.ok;
	if (!outcome.ok) return;
	loaded.value = more
		? [...loaded.value, ...outcome.result.entries]
		: outcome.result.entries;
	current.value = outcome.result.currentIndex;
	next.value = outcome.result.next;
}
watch(
	() => [props.player.id, props.player.item?.title, props.player.shuffle],
	([id], before) => {
		if (id !== before?.[0]) loaded.value = [];
		void load();
	},
	{ immediate: true },
);
const timer = setInterval(() => void load(), REFRESH_MS);
onBeforeUnmount(() => {
	clearInterval(timer);
	asked++;
});

interface Row {
	id: string;
	title: string;
	artists?: string[];
	durationSec?: number;
	now: boolean;
	/** Played already, or playing: it cannot be taken out. */
	past: boolean;
}
const rows = computed<Row[]>(() => {
	if (isHub.value)
		return (props.hub?.queue ?? []).map((i, n) => ({
			id: `hub/${n}/${i.id}`,
			title: i.title,
			...(i.artists ? { artists: i.artists } : {}),
			...(i.durationSec ? { durationSec: i.durationSec } : {}),
			now: n === props.hub?.index,
			past: n <= (props.hub?.index ?? -1),
		}));
	return loaded.value.map((e, n) => {
		const at = e.index ?? n;
		return {
			id: e.id,
			title: e.item.name,
			...(e.item.artists ? { artists: e.item.artists } : {}),
			...(e.item.durationSec ? { durationSec: e.item.durationSec } : {}),
			now: at === current.value,
			past: current.value !== undefined && at <= current.value,
		};
	});
});

async function control(commandId: string, args: object = {}): Promise<boolean> {
	const result = await invoke(commandId, { player: props.player.id, ...args });
	if (result.status !== "ok") toast(t("widgets.media.failed"), "music.result");
	return result.status === "ok";
}
async function play(row: Row) {
	if (await control("media.queue-play", { entry: row.id })) await load();
}
async function remove(row: Row) {
	if (!(await control("media.queue-remove", { entry: row.id }))) return;
	await load();
	// The provider keeps what it has already sent to the speaker, without saying so.
	if (!isHub.value && rows.value.some((r) => r.id === row.id && !r.past))
		toast(t("widgets.media.queue.kept"), "music.result");
}
const repeat = computed(() => props.player.repeat ?? "off");
</script>

<template>
	<div class="now" data-music-now>
		<div class="now__top">
			<img
				v-if="player.item?.artwork"
				class="now__art"
				:src="player.item.artwork.screen"
				alt=""
			/>
			<div class="now__text">
				<h3 class="now__title">
					{{ player.item?.title ?? t("widgets.media.nothing") }}
				</h3>
				<span v-if="player.item?.artists?.length">{{
					player.item.artists.join(", ")
				}}</span>
				<SeekBar
					v-if="position !== null && player.item?.durationSec"
					:position="position"
					:duration="player.item.durationSec"
					:seekable="player.controls?.seek !== false && !stale"
					times
					@seek="(seconds) => control('media.seek', { seconds })"
				/>
				<div class="now__row">
					<SkyButton
						:label="t('widgets.media.queue.shuffle')"
						:pressed="isHub ? undefined : player.shuffle === true"
						:disabled="stale"
						data-music-shuffle
						@click="
							control('media.shuffle', {
								on: isHub ? true : player.shuffle !== true,
							})
						"
					/>
					<SkyButton
						:label="t(`widgets.media.queue.repeat.${repeat}`)"
						:pressed="repeat !== 'off'"
						:disabled="stale"
						data-music-repeat
						@click="control('media.repeat', { mode: NEXT_REPEAT[repeat] })"
					/>
				</div>
			</div>
		</div>
		<p v-if="failed" class="now__muted">
			{{ t("widgets.media.queue.failed") }}
		</p>
		<SkyScrollArea class="now__scroll">
			<ol class="now__list">
				<li
					v-for="r in rows"
					:key="r.id"
					class="now__entry"
					:aria-current="r.now ? 'true' : undefined"
				>
					<button
						type="button"
						class="now__play"
						:disabled="stale"
						:aria-label="t('widgets.media.queue.play', { name: r.title })"
						@click="play(r)"
					>
						<span class="now__name">
							{{ r.title }}
							<small v-if="r.artists?.length" class="now__muted">{{
								r.artists.join(", ")
							}}</small>
						</span>
						<small v-if="r.durationSec" class="now__muted">{{
							clock(r.durationSec)
						}}</small>
					</button>
					<SkyButton
						v-if="!r.past"
						variant="quiet"
						icon="close"
						icon-only
						:disabled="stale"
						:label="t('widgets.media.queue.remove', { name: r.title })"
						@click="remove(r)"
					/>
				</li>
			</ol>
			<SkyButton
				v-if="next && !isHub"
				:label="t('widgets.media.more')"
				@click="load(true)"
			/>
		</SkyScrollArea>
		<nav class="now__row now__nav">
			<SkyButton
				icon="chevronStart"
				:label="t('widgets.media.back')"
				@click="emit('back')"
			/>
		</nav>
	</div>
</template>

<style scoped>
.now {
	display: flex;
	flex: 1;
	flex-direction: column;
	gap: var(--sky-space-2);
	min-block-size: 0;
}
.now__top {
	display: flex;
	flex-wrap: wrap;
	gap: var(--sky-space-3);
}
.now__art {
	inline-size: min(100%, 320px);
	aspect-ratio: 1;
	border-radius: var(--sky-radius-m);
	object-fit: cover;
}
.now__text {
	display: flex;
	flex: 1 1 24ch;
	flex-direction: column;
	gap: var(--sky-space-1);
	min-inline-size: 0;
	font-size: var(--sky-text-body);
	overflow-wrap: anywhere;
}
.now__title {
	margin: 0;
	font-size: var(--sky-text-large);
}
.now__row {
	display: flex;
	flex-wrap: wrap;
	gap: var(--sky-hit-gap);
}
.now__scroll {
	flex: 1;
}
.now__list {
	margin: 0;
	padding: 0;
	list-style: none;
}
.now__entry {
	display: flex;
	align-items: center;
	border-block-end: 1px solid var(--sky-border);
}
.now__entry[aria-current] {
	background: var(--sky-surface-muted);
	font-weight: var(--sky-weight-bold);
}
.now__play {
	display: flex;
	flex: 1;
	align-items: center;
	gap: var(--sky-space-2);
	min-inline-size: 0;
	min-block-size: var(--sky-hit-min);
	padding-inline: var(--sky-space-1);
	border: 0;
	background: none;
	color: inherit;
	font: inherit;
	font-size: var(--sky-text-body);
	text-align: start;
	cursor: pointer;
}
.now__name {
	display: flex;
	flex: 1;
	flex-direction: column;
	min-inline-size: 0;
	overflow-wrap: anywhere;
}
.now__muted {
	margin: 0;
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
.now__nav {
	padding-block-start: var(--sky-space-1);
	border-block-start: 1px solid var(--sky-border);
}
</style>
