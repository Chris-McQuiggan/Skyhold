<script setup lang="ts">
/**
 * Now playing element (design 8.1, ADR-021 D4): what the core chose at `media.nowPlaying`, with
 * play and pause acting on the effective player (a whole group). Tapping it opens the app that is
 * playing (`useMediaApp`). It never holds the view. Previous, next and the seek bar show when the
 * player's source accepts them.
 *
 * The hub's own media shows here first (`useHubSession`): a web widget's (YouTube, Kids TV,
 * ADR-033), a video's, a cast's or the hub player's, whichever plays or was paused last. Each
 * section's buttons are for what it shows, whatever else plays or is paused: `web.media`,
 * `video.media` and `cast.media`, or `media.*` with a player. Tapping web media that plays in the
 * background opens it.
 */
import type { NowPlaying } from "@skyhold/core";
import { SkyButton, SkyIcon } from "@skyhold/ui-kit";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../../bridge/useCore";
import { useNow } from "../../time";
import ElementPlaceholder from "../ElementPlaceholder.vue";
import MediaVolumeControl from "./MediaVolumeControl.vue";
import SeekBar from "./SeekBar.vue";
import { livePosition } from "./usePlayers";
import { useMediaApp } from "./useMediaApp";
import { useHubSession } from "./useHubSession";
import { useCastControls } from "../cast/useCastControls";

const { t } = useI18n();
const invoke = useInvoke();
const now = useNow();
const playing = useCoreState<NowPlaying | null>("media.nowPlaying", null);
const { hubPosition, shown, ...own } = useHubSession();
const webShown = computed(() =>
	shown.value === "web" ? own.webMedia.value : null,
);
const videoShown = computed(() =>
	shown.value === "video" ? own.videoShown.value : null,
);
const castShown = computed(() =>
	shown.value === "cast" ? own.castShown.value : null,
);
const hubShown = computed(() =>
	shown.value === "hub" ? own.hubShown.value : null,
);
const settings = useCoreState<{
	skipBackSec?: number;
	skipForwardSec?: number;
} | null>("settings.core", null);
/** A spoken item's current chapter (ADR-030). */
const hubChapter = computed(() => {
	const chapters = hubShown.value?.item.chapters;
	if (!hubShown.value?.item.spoken || !chapters?.length) return null;
	const at = hubPosition.value;
	return (chapters.find((c) => at >= c.startSec && at < c.endSec) ?? null)
		?.title;
});
function hubSkip(seconds: number) {
	void invoke("media.seek", {
		player: "hub",
		seconds: Math.max(0, hubPosition.value + seconds),
		relative: seconds,
	});
}
type Action = "play" | "pause" | "stop" | "next" | "previous";
function webMedia(action: Action) {
	const w = webShown.value;
	if (w) void invoke("web.media", { widgetId: w.widgetId, action });
}
function videoMedia(action: Action) {
	const v = videoShown.value;
	if (v) void invoke("video.media", { widgetId: v.widgetId, action });
}
const { can: canCast, control: castMedia } = useCastControls(
	() => castShown.value,
);
const { appForWeb, appForHub, appForPlayer, appForCast, openApp } =
	useMediaApp();
/** The app playing it, which a tap opens. */
const hubApp = computed(() =>
	hubShown.value ? appForHub(hubShown.value.item) : null,
);
const castApp = computed(() => appForCast());
const playerApp = computed(() =>
	playing.value ? appForPlayer(playing.value) : null,
);
function openWeb() {
	const w = webShown.value;
	if (w?.background) void openApp(appForWeb(w));
}
const position = computed(() =>
	playing.value ? livePosition(playing.value, now) : null,
);
const can = (control: "next" | "previous" | "seek") =>
	playing.value?.controls?.[control] !== false;
const where = computed(() =>
	playing.value
		? playing.value.here.length
			? t("widgets.media.groupHere", {
					group: playing.value.name,
					here: playing.value.here.join(", "),
				})
			: playing.value.name
		: "",
);
function toggle() {
	const p = playing.value;
	if (p)
		void invoke(p.state === "playing" ? "media.pause" : "media.play", {
			player: p.player,
		});
}
function command(commandId: string, args: Record<string, unknown> = {}) {
	const p = playing.value;
	if (p) void invoke(commandId, { player: p.player, ...args });
}
</script>

<template>
	<div v-if="webShown" class="np-host" data-web-now-playing>
		<div
			class="np"
			:role="webShown.background ? 'button' : undefined"
			:aria-label="
				webShown.background
					? t('widgets.webNow.open', { app: webShown.name })
					: undefined
			"
			@click="openWeb"
		>
			<span class="np__art np__art--none"
				><SkyIcon :name="webShown.icon" :size="40"
			/></span>
			<div class="np__text">
				<strong class="np__title">{{ webShown.title }}</strong>
				<span v-if="webShown.artist" class="np__muted">{{
					webShown.artist
				}}</span>
				<span class="np__muted">{{
					webShown.pausedBy === "doorbell"
						? t("widgets.castView.pausedDoorbell")
						: webShown.background
							? t("widgets.webNow.background", { app: webShown.name })
							: webShown.name
				}}</span>
			</div>
			<div class="np__controls">
				<SkyButton
					v-if="webShown.previous"
					class="np__more"
					icon-only
					icon="previous"
					:label="t('widgets.media.previous')"
					@click.stop="webMedia('previous')"
				/>
				<SkyButton
					variant="shared"
					size="large"
					icon-only
					round
					:icon="webShown.state === 'playing' ? 'pause' : 'play'"
					:label="
						webShown.state === 'playing'
							? t('widgets.media.pause')
							: t('widgets.media.play')
					"
					@click.stop="
						webMedia(webShown.state === 'playing' ? 'pause' : 'play')
					"
				/>
				<SkyButton
					v-if="webShown.next"
					class="np__more"
					icon-only
					icon="next"
					:label="t('widgets.media.next')"
					@click.stop="webMedia('next')"
				/>
				<SkyButton
					class="np__clear"
					v-if="webShown.state !== 'playing'"
					icon-only
					icon="close"
					:label="t('widgets.media.clear')"
					data-now-playing-clear
					@click.stop="invoke('media.clear', { source: 'web' })"
				/>
				<SkyButton
					v-else
					class="np__clear"
					icon-only
					icon="stop"
					:label="t('widgets.castView.stop')"
					@click.stop="webMedia('stop')"
				/>
				<MediaVolumeControl :playing="webShown.state === 'playing'" />
			</div>
		</div>
	</div>
	<div v-else-if="videoShown" class="np-host" data-video-now-playing>
		<div class="np">
			<img
				v-if="videoShown.artworkUrl"
				class="np__art"
				:src="videoShown.artworkUrl"
				alt=""
			/>
			<span v-else class="np__art np__art--none"
				><SkyIcon name="tv" :size="40"
			/></span>
			<div class="np__text">
				<strong class="np__title">{{ videoShown.title }}</strong>
				<span v-if="videoShown.detail" class="np__muted">{{
					videoShown.detail
				}}</span>
				<span v-if="videoShown.pauseReason === 'doorbell'" class="np__muted">{{
					t("widgets.castView.pausedDoorbell")
				}}</span>
			</div>
			<div class="np__controls">
				<SkyButton
					v-if="videoShown.previous"
					class="np__more"
					icon-only
					icon="previous"
					:label="t('widgets.media.previous')"
					@click.stop="videoMedia('previous')"
				/>
				<SkyButton
					variant="shared"
					size="large"
					icon-only
					round
					:icon="videoShown.desired === 'playing' ? 'pause' : 'play'"
					:label="
						videoShown.desired === 'playing'
							? t('widgets.media.pause')
							: t('widgets.media.play')
					"
					@click.stop="
						videoMedia(videoShown.desired === 'playing' ? 'pause' : 'play')
					"
				/>
				<SkyButton
					v-if="videoShown.next"
					class="np__more"
					icon-only
					icon="next"
					:label="t('widgets.media.next')"
					@click.stop="videoMedia('next')"
				/>
				<SkyButton
					class="np__clear"
					icon-only
					icon="stop"
					:label="t('widgets.castView.stop')"
					@click.stop="videoMedia('stop')"
				/>
				<MediaVolumeControl :playing="videoShown.desired === 'playing'" />
			</div>
		</div>
	</div>
	<div v-else-if="castShown" class="np-host" data-cast-now-playing>
		<div
			class="np"
			:role="castApp ? 'button' : undefined"
			:aria-label="
				castApp ? t('widgets.webNow.open', { app: castApp.name }) : undefined
			"
			@click="castApp && openApp(castApp)"
		>
			<img
				v-if="castShown.artworkUrl"
				class="np__art"
				:src="castShown.artworkUrl"
				alt=""
			/>
			<span v-else class="np__art np__art--none"
				><SkyIcon name="music" :size="40"
			/></span>
			<div class="np__text">
				<strong class="np__title">{{
					castShown.title ?? t("widgets.media.nothing")
				}}</strong>
				<span v-if="castShown.artists?.length" class="np__muted">{{
					castShown.artists.join(", ")
				}}</span>
				<span class="np__muted">{{
					castShown.pauseReason === "doorbell"
						? t("widgets.castView.pausedDoorbell")
						: t("widgets.castView.from", { sender: castShown.sender })
				}}</span>
			</div>
			<div class="np__controls">
				<SkyButton
					v-if="canCast('previous')"
					class="np__more"
					icon-only
					icon="previous"
					:label="t('widgets.media.previous')"
					@click.stop="castMedia('previous')"
				/>
				<SkyButton
					variant="shared"
					size="large"
					icon-only
					round
					:icon="castShown.desired === 'playing' ? 'pause' : 'play'"
					:label="
						castShown.desired === 'playing'
							? t('widgets.media.pause')
							: t('widgets.media.play')
					"
					@click.stop="
						castMedia(castShown.desired === 'playing' ? 'pause' : 'play')
					"
				/>
				<SkyButton
					v-if="canCast('next')"
					class="np__more"
					icon-only
					icon="next"
					:label="t('widgets.media.next')"
					@click.stop="castMedia('next')"
				/>
				<SkyButton
					class="np__clear"
					v-if="castShown.desired !== 'playing'"
					icon-only
					icon="close"
					:label="t('widgets.media.clear')"
					data-now-playing-clear
					@click.stop="invoke('media.clear', { source: 'cast' })"
				/>
				<SkyButton
					v-else
					class="np__clear"
					icon-only
					icon="stop"
					:label="t('widgets.castView.stop')"
					@click.stop="castMedia('stop')"
				/>
				<MediaVolumeControl :playing="castShown.desired === 'playing'" />
			</div>
		</div>
	</div>
	<div v-else-if="hubShown" class="np-host" data-hub-now-playing>
		<div
			class="np"
			:role="hubApp ? 'button' : undefined"
			:aria-label="
				hubApp ? t('widgets.webNow.open', { app: hubApp.name }) : undefined
			"
			@click="hubApp && openApp(hubApp)"
		>
			<img
				v-if="hubShown.item.artworkUrl"
				class="np__art"
				:src="hubShown.item.artworkUrl"
				alt=""
			/>
			<span v-else class="np__art np__art--none"
				><SkyIcon name="music" :size="40"
			/></span>
			<div class="np__text">
				<strong class="np__title">{{
					hubShown.item.owner
						? t("widgets.listenView.titleOwner", {
								title: hubShown.item.title,
								owner: hubShown.item.owner,
							})
						: hubShown.item.title
				}}</strong>
				<span v-if="hubChapter" class="np__muted">{{ hubChapter }}</span>
				<span v-else-if="hubShown.item.artists?.length" class="np__muted">{{
					hubShown.item.artists.join(", ")
				}}</span>
				<span v-if="hubShown.h.reason" class="np__muted">{{
					hubShown.h.reason === "cannot-play"
						? t("widgets.listenView.cannotPlay")
						: hubShown.h.reason
				}}</span>
				<SeekBar
					v-if="hubShown.item.durationSec"
					:position="hubPosition"
					:duration="hubShown.item.durationSec"
					:seekable="true"
					times
					@seek="(seconds) => invoke('media.seek', { player: 'hub', seconds })"
				/>
			</div>
			<div class="np__controls">
				<SkyButton
					class="np__more"
					v-if="hubShown.item.spoken"
					icon-only
					icon="skipBack"
					:label="
						t('widgets.media.skipBack', {
							seconds: settings?.skipBackSec ?? 10,
						})
					"
					data-skip="back"
					@click.stop="hubSkip(-(settings?.skipBackSec ?? 10))"
				/>
				<SkyButton
					class="np__more"
					v-else
					icon-only
					icon="previous"
					:label="t('widgets.media.previous')"
					@click.stop="invoke('media.previous', { player: 'hub' })"
				/>
				<SkyButton
					variant="shared"
					size="large"
					icon-only
					round
					:icon="hubShown.h.desired === 'playing' ? 'pause' : 'play'"
					:label="
						hubShown.h.desired === 'playing'
							? t('widgets.media.pause')
							: t('widgets.media.play')
					"
					@click.stop="
						invoke(
							hubShown.h.desired === 'playing' ? 'media.pause' : 'media.play',
							{
								player: 'hub',
							},
						)
					"
				/>
				<SkyButton
					class="np__more"
					v-if="hubShown.item.spoken"
					icon-only
					icon="skipForward"
					:label="
						t('widgets.media.skipForward', {
							seconds: settings?.skipForwardSec ?? 30,
						})
					"
					data-skip="forward"
					@click.stop="hubSkip(settings?.skipForwardSec ?? 30)"
				/>
				<SkyButton
					class="np__more"
					v-else
					icon-only
					icon="next"
					:label="t('widgets.media.next')"
					@click.stop="invoke('media.next', { player: 'hub' })"
				/>
				<MediaVolumeControl :playing="hubShown.h.desired === 'playing'" />
				<!-- Offered only while paused, but keeps its place, so nothing moves. -->
				<SkyButton
					class="np__clear"
					:class="{ np__idle: hubShown.h.desired === 'playing' }"
					:disabled="hubShown.h.desired === 'playing'"
					:aria-hidden="hubShown.h.desired === 'playing' || undefined"
					icon-only
					icon="close"
					:label="t('widgets.media.clear')"
					data-now-playing-clear
					@click.stop="invoke('media.clear', { source: 'hub' })"
				/>
			</div>
		</div>
	</div>
	<ElementPlaceholder v-else-if="!playing" />
	<div v-else class="np-host">
		<div
			class="np"
			:role="playerApp ? 'button' : undefined"
			:aria-label="
				playerApp
					? t('widgets.webNow.open', { app: playerApp.name })
					: undefined
			"
			@click="playerApp && openApp(playerApp)"
		>
			<img
				v-if="playing.item?.artwork"
				class="np__art"
				:src="playing.item.artwork.small"
				alt=""
			/>
			<span v-else class="np__art np__art--none"
				><SkyIcon name="music" :size="40"
			/></span>
			<div class="np__text">
				<strong class="np__title">{{
					playing.item?.title ?? t("widgets.media.nothing")
				}}</strong>
				<span v-if="playing.item?.artists?.length" class="np__muted">{{
					playing.item.artists.join(", ")
				}}</span>
				<span class="np__muted"
					><SkyIcon name="speaker" :size="20" /> {{ where }}</span
				>
				<SeekBar
					v-if="position !== null && playing.item?.durationSec"
					:position="position"
					:duration="playing.item.durationSec"
					:seekable="can('seek')"
					times
					@seek="(seconds) => command('media.seek', { seconds })"
				/>
			</div>
			<div class="np__controls">
				<SkyButton
					class="np__more"
					v-if="can('previous')"
					icon-only
					icon="previous"
					:label="t('widgets.media.previous')"
					@click.stop="command('media.previous')"
				/>
				<SkyButton
					variant="shared"
					size="large"
					icon-only
					round
					:icon="playing.state === 'playing' ? 'pause' : 'play'"
					:label="
						playing.state === 'playing'
							? t('widgets.media.pause')
							: t('widgets.media.play')
					"
					@click.stop="toggle"
				/>
				<SkyButton
					class="np__more"
					v-if="can('next')"
					icon-only
					icon="next"
					:label="t('widgets.media.next')"
					@click.stop="command('media.next')"
				/>
				<!-- Offered only while paused, but keeps its place, so nothing moves. -->
				<SkyButton
					class="np__clear"
					:class="{ np__idle: playing.state === 'playing' }"
					:disabled="playing.state === 'playing'"
					:aria-hidden="playing.state === 'playing' || undefined"
					icon-only
					icon="close"
					:label="t('widgets.media.clear')"
					data-now-playing-clear
					@click.stop="invoke('media.clear', { source: 'player' })"
				/>
			</div>
		</div>
	</div>
</template>

<style scoped>
/*
 * Compresses with its slot, in width and height (container queries on the host). Wide: cover,
 * text and controls in one row, the cover no taller than the slot. Narrow with room: the
 * controls go under the text. Narrow and short: one row without the cover and with one
 * secondary line, then only play/pause and Clear (or Stop), which ends the media. Very short: title, seek bar and controls. Text never
 * wraps: it ends with an ellipsis.
 */
.np-host {
	position: relative;
	block-size: 100%;
	container-type: size;
}
.np {
	display: grid;
	grid-template-areas: "art text controls";
	grid-template-columns: auto minmax(0, 1fr) auto;
	align-items: center;
	column-gap: var(--sky-space-2);
	row-gap: var(--sky-space-1);
	block-size: 100%;
	min-inline-size: 0;
	overflow: hidden;
	cursor: pointer;
}
.np__art {
	grid-area: art;
	flex: none;
	inline-size: min(120px, 100cqb);
	block-size: min(120px, 100cqb);
	border-radius: var(--sky-radius-m);
	object-fit: cover;
}
.np__art--none {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	background: var(--sky-surface-muted);
	color: var(--sky-text-muted);
}
.np__text {
	display: flex;
	grid-area: text;
	flex-direction: column;
	gap: 4px;
	min-inline-size: 0;
}
.np__title,
.np__muted {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.np__title {
	font-size: var(--sky-text-body);
}
.np__muted {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
.np__muted :deep(.sky-icon) {
	vertical-align: text-bottom;
}
.np__idle {
	visibility: hidden;
}
.np__controls {
	display: flex;
	grid-area: controls;
	flex: none;
	align-items: center;
	justify-content: center;
	gap: var(--sky-hit-gap);
}
/*
 * Narrow with room: the controls go under the cover and text. A row of five controls (about
 * 410 px), the cover and a readable text column need about 680 px side by side; the text column
 * (title, two lines, seek bar and times) and a row of controls need about 280 px stacked.
 */
@container (max-width: 680px) and (min-height: 280px) {
	.np {
		grid-template-areas:
			"art text"
			"controls controls";
		grid-template-columns: auto minmax(0, 1fr);
		grid-template-rows: minmax(0, 1fr) auto;
	}
	.np__art {
		inline-size: 88px;
		block-size: 88px;
	}
}
/* Half of a portrait panel, where five controls would be a few pixels too wide. */
@container (max-width: 410px) and (min-height: 280px) {
	.np .np__controls .sky-button--large {
		min-inline-size: 72px;
		min-block-size: 72px;
	}
}
/* Narrow and short: one row without the cover, and one secondary line. */
@container (max-width: 680px) and (max-height: 279px) {
	.np {
		grid-template-areas: "text controls";
		grid-template-columns: minmax(0, 1fr) auto;
	}
	.np__art,
	.np__muted ~ .np__muted {
		display: none;
	}
}
/* Only play/pause, and Clear or Stop, when even that leaves the text too little. */
@container (max-width: 560px) and (max-height: 279px) {
	.np__controls .np__more {
		display: none;
	}
}
/* Very short: title, seek bar and controls. */
@container (max-height: 130px) {
	.np__muted,
	.np__text :deep(.seek__times) {
		display: none;
	}
}
</style>
