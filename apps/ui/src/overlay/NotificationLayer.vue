<script setup lang="ts">
/**
 * Presents notifications (design 4.4) as notification cards.
 * - Toasts (info), notices and alarms stack as cards just above the dock, in the shared zone,
 *   so every dismiss control is within everyone's reach. Cards overlay the layout; they never
 *   resize it.
 * - An interrupt dims the layout (never the dock) and shows a large card whose controls sit in
 *   the shared zone. Queued interrupts are counted on it.
 * Timer alarms are shown by the finished-timer takeover instead.
 *
 * Settings `noticeTopPct` moves both up, to a percentage of the screen from the top. A spacer
 * holds them there and gives way when they would not fit, so they move up rather than cover the
 * dock or leave the screen; the doorbell's card keeps its camera picture whole.
 */
import type { ActiveNotification, PresentedNotifications } from "@skyhold/core";
import { SkyButton, SkyIcon } from "@skyhold/ui-kit";
import { computed, onBeforeUnmount, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../bridge/useCore";
import { useSettings } from "../settings";
import { formatTime } from "../time";
import CameraStill from "./CameraStill.vue";
import { useReminderNotice } from "./reminderNotice";

const props = withDefaults(
	defineProps<{ dockTopPx: number; canvasHeightPx?: number }>(),
	{ canvasHeightPx: 1920 },
);
const { t } = useI18n();
const invoke = useInvoke();
const settings = useSettings();
const { when, whom, label, act } = useReminderNotice();
const wiping = useCoreState<unknown>("display.wipe", null);
const presented = useCoreState<PresentedNotifications>(
	"notifications.presented",
	{
		toasts: [],
		notices: [],
		alarm: null,
		alarmsWaiting: 0,
		interrupt: null,
		interruptsWaiting: 0,
	},
);

/**
 * The first picture of an interrupt's camera, kept while its unanswered notice shows (design 4.4):
 * taken as the bell rang, it is the one most likely to show who rang. Later stills are not kept.
 * A ring after the notice appears is a new notification, with its own first picture. It is held
 * only here, in memory, and dropped with the notice.
 */
const pictures = shallowRef<Record<string, string>>({});
function keepPicture(id: string, picture: Blob) {
	if (pictures.value[id]) return;
	pictures.value = { ...pictures.value, [id]: URL.createObjectURL(picture) };
}
watch(presented, (p) => {
	const active = new Set([p.interrupt, ...p.notices].map((n) => n?.id));
	for (const [id, url] of Object.entries(pictures.value)) {
		// While notices wait (wipe mode) none is presented, so nothing is dropped.
		if (active.has(id) || wiping.value) continue;
		URL.revokeObjectURL(url);
		const { [id]: _gone, ...rest } = pictures.value;
		pictures.value = rest;
	}
});
onBeforeUnmount(() => {
	for (const url of Object.values(pictures.value)) URL.revokeObjectURL(url);
});

/** Media an unanswered doorbell paused stays paused until someone resumes it (design 4.4). */
type Paused = { pauseReason?: string; pausedBy?: string } | null;
const sources = [
	"media.cast",
	"media.video",
	"media.hubPlayer",
	"media.web",
].map((path) => useCoreState<Paused>(path, null));
const mediaPaused = computed(() =>
	sources.some(
		(s) => (s.value?.pauseReason ?? s.value?.pausedBy) === "doorbell",
	),
);
const resumable = (n: ActiveNotification) =>
	n.downgradedAt !== undefined && mediaPaused.value;
async function resume(n: ActiveNotification) {
	const result = await invoke("media.play", {});
	if (result.status === "ok") await dismiss(n);
}
const titleOf = (n: ActiveNotification) =>
	n.key === "core:lag" && n.source === "core:watchdog"
		? t("notifications.coreSlow")
		: n.title;

/** Cards sit just above widgets' control bars, so they never cover Close or Expand. */
const BAR_CLEARANCE_PX = 80;
const ICON = {
	info: "info",
	notice: "bell",
	alarm: "alert",
	interrupt: "bell",
} as const;
/** Newest last, so the newest card sits nearest the dock. */
/** The spacer above the cards or the doorbell: pushes them down to their place, or to the dock. */
const spacer = computed(() => {
	const pct = settings.value.noticeTopPct;
	return typeof pct === "number"
		? { flex: `0 1 ${Math.round((props.canvasHeightPx * pct) / 100)}px` }
		: { flex: "1 1 0" };
});
const cards = computed(() => {
	const p = presented.value;
	const alarm = p.alarm && !p.alarm.key?.startsWith("timer:") ? [p.alarm] : [];
	return [...p.notices, ...p.toasts, ...alarm]
		.slice(-4)
		.sort((a, b) => a.raisedAt - b.raisedAt);
});

const time = (ms: number) =>
	formatTime(
		Temporal.Instant.fromEpochMilliseconds(ms),
		settings.value.locale,
		settings.value.timeZone,
	);
const dismiss = (n: ActiveNotification) =>
	invoke("notify.dismiss", { id: n.id });
</script>

<template>
	<div
		v-if="presented.interrupt"
		class="interrupt"
		data-covers-web
		:style="{ blockSize: `${props.dockTopPx}px` }"
	>
		<div class="place" :style="spacer" aria-hidden="true" />
		<section
			class="interrupt__card"
			role="alertdialog"
			:aria-label="presented.interrupt.title"
		>
			<header class="card__head">
				<span class="card__icon card__icon--interrupt"
					><SkyIcon name="bell" :size="40"
				/></span>
				<div class="card__text">
					<strong class="interrupt__title">{{
						presented.interrupt.title
					}}</strong>
					<span v-if="presented.interrupt.body">{{
						presented.interrupt.body
					}}</span>
				</div>
				<time class="card__time">{{ time(presented.interrupt.raisedAt) }}</time>
			</header>
			<div
				v-if="presented.interrupt.content?.kind === 'camera'"
				class="interrupt__camera"
			>
				<CameraStill
					v-if="presented.interrupt.content.ref"
					:key="presented.interrupt.content.ref"
					:camera="presented.interrupt.content.ref"
					@picture="keepPicture(presented.interrupt!.id, $event)"
				/>
				<template v-else>{{ t("notifications.cameraLoading") }}</template>
			</div>
			<footer class="interrupt__controls">
				<span v-if="presented.interruptsWaiting" class="interrupt__waiting">
					{{
						t("notifications.waiting", presented.interruptsWaiting, {
							named: { count: presented.interruptsWaiting },
						})
					}}
				</span>
				<SkyButton
					v-for="a in presented.interrupt.actions ?? []"
					:key="a.id"
					size="large"
					:label="a.label"
					@click="act(presented.interrupt!, a.id)"
				/>
				<SkyButton
					size="large"
					variant="primary"
					:label="t('notifications.dismiss')"
					@click="dismiss(presented.interrupt!)"
				/>
			</footer>
		</section>
	</div>

	<div
		class="stack-area"
		:style="{
			insetBlockEnd: `${props.canvasHeightPx - props.dockTopPx + BAR_CLEARANCE_PX}px`,
		}"
	>
		<div class="place" :style="spacer" aria-hidden="true" />
		<TransitionGroup tag="div" name="card" class="stack">
			<article
				v-for="n in cards"
				:key="n.id"
				class="card"
				data-covers-web
				:class="`card--${n.urgency}`"
				:role="n.urgency === 'alarm' ? 'alert' : 'status'"
			>
				<span class="card__icon" :class="`card__icon--${n.urgency}`"
					><SkyIcon :name="ICON[n.urgency]" :size="32"
				/></span>
				<div class="card__text">
					<strong>{{ titleOf(n) }}</strong>
					<span v-if="n.body" class="card__body">{{ n.body }}</span>
					<span v-if="whom(n)" class="card__body">{{ whom(n) }}</span>
					<img
						v-if="pictures[n.id]"
						class="card__picture"
						:src="pictures[n.id]"
						:alt="t('notifications.firstPicture')"
					/>
					<div v-if="n.actions?.length || resumable(n)" class="card__actions">
						<SkyButton
							v-if="resumable(n)"
							icon="play"
							:label="t('notifications.resume')"
							data-notice-resume
							@click="resume(n)"
						/>
						<SkyButton
							v-for="a in n.actions ?? []"
							:key="a.id"
							:label="label(n, a)"
							@click="act(n, a.id)"
						/>
					</div>
				</div>
				<time class="card__time">{{
					n.reminder ? when(n) : time(n.raisedAt)
				}}</time>
				<!-- Timer alarms have their own takeover, so every card dismisses the same way: a media
				     stop square here read as "stop playback". -->
				<SkyButton
					variant="quiet"
					icon="close"
					icon-only
					:label="t('notifications.dismiss')"
					@click="dismiss(n)"
				/>
			</article>
		</TransitionGroup>
	</div>
</template>

<style scoped>
/* From the top of the screen to just above the dock: the cards sit where the spacer puts them. */
.stack-area {
	position: absolute;
	inset-block-start: 0;
	inset-inline: var(--sky-space-3);
	z-index: var(--sky-z-notifications);
	display: flex;
	flex-direction: column;
	overflow: hidden;
	pointer-events: none;
}
.place {
	min-block-size: 0;
}
.stack {
	flex: none;
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--sky-space-1);
	padding-block-end: var(--sky-space-2);
	pointer-events: none;
}
.card {
	display: flex;
	align-items: flex-start;
	gap: var(--sky-space-2);
	inline-size: min(100%, 820px);
	box-sizing: border-box;
	padding: var(--sky-space-2) var(--sky-space-1) var(--sky-space-2)
		var(--sky-space-2);
	border-radius: var(--sky-radius-m);
	border-inline-start: 8px solid var(--sky-accent);
	background: var(--sky-surface);
	color: var(--sky-text);
	box-shadow: 0 6px 18px rgb(0 0 0 / 0.25);
	font-size: var(--sky-text-body);
	pointer-events: auto;
}
.card--info {
	border-inline-start-color: var(--sky-text-muted);
}
.card--alarm {
	border-inline-start-color: var(--sky-danger);
	animation: pulse var(--sky-pulse-period) ease-in-out infinite alternate;
}
.card__icon {
	display: grid;
	place-items: center;
	flex: none;
	inline-size: 56px;
	block-size: 56px;
	border-radius: 50%;
	background: color-mix(in srgb, var(--sky-accent) 15%, transparent);
	color: var(--sky-accent);
}
.card__icon--info {
	background: var(--sky-surface-muted);
	color: var(--sky-text-muted);
}
.card__icon--alarm,
.card__icon--interrupt {
	background: color-mix(in srgb, var(--sky-danger) 15%, transparent);
	color: var(--sky-danger);
}
.card__text {
	flex: 1;
	display: flex;
	flex-direction: column;
	gap: 2px;
	min-inline-size: 0;
	align-self: center;
}
.card__body {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
.card__picture {
	max-inline-size: 320px;
	margin-block-start: var(--sky-space-1);
	border-radius: var(--sky-radius-s);
}
.card__actions {
	display: flex;
	flex-wrap: wrap;
	gap: var(--sky-hit-gap);
	margin-block-start: var(--sky-space-1);
}
.card__time {
	flex: none;
	align-self: center;
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
	font-variant-numeric: tabular-nums;
}
.card-enter-active,
.card-leave-active {
	transition:
		transform var(--sky-motion-medium) var(--sky-ease),
		opacity var(--sky-motion-medium) var(--sky-ease);
}
.card-enter-from,
.card-leave-to {
	transform: translateY(24px);
	opacity: 0;
}
.interrupt {
	position: absolute;
	inset-inline: 0;
	inset-block-start: 0;
	z-index: var(--sky-z-interrupt);
	display: flex;
	flex-direction: column;
	box-sizing: border-box;
	padding: var(--sky-space-3);
	background: var(--sky-scrim);
}
/* Just above the dock by default, so its controls are in the shared zone; or where the spacer
   puts it. It is as tall as its content, so the camera picture is whole. */
.interrupt__card {
	flex: none;
	max-block-size: 100%;
	box-sizing: border-box;
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-3);
	padding: var(--sky-space-3);
	border-radius: var(--sky-radius-l);
	border-block-start: 10px solid var(--sky-danger);
	background: var(--sky-surface);
	color: var(--sky-text);
	box-shadow: 0 10px 30px rgb(0 0 0 / 0.35);
	font-size: var(--sky-text-body);
	animation: pulse var(--sky-pulse-period) ease-in-out 6 alternate;
}
.card__head {
	display: flex;
	align-items: center;
	gap: var(--sky-space-2);
}
.interrupt__title {
	font-size: var(--sky-text-heading);
}
.interrupt__camera {
	flex: 0 1 auto;
	min-block-size: 0;
	overflow: hidden;
	display: grid;
	place-items: center;
	aspect-ratio: 16 / 9;
	border-radius: var(--sky-radius-m);
	background: #000;
	color: #fff;
}
.interrupt__controls {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: flex-end;
	gap: var(--sky-hit-gap);
}
.interrupt__waiting {
	margin-inline-end: auto;
	color: var(--sky-text-muted);
}
@keyframes pulse {
	from {
		filter: brightness(1);
	}
	to {
		filter: brightness(1.15);
	}
}
:root[data-motion="reduced"] .card--alarm,
:root[data-motion="reduced"] .interrupt__card {
	animation: none;
	outline: 6px solid var(--sky-text);
	outline-offset: -6px;
}
</style>
