<script setup lang="ts">
/**
 * The dock (design 4.3): always visible along the bottom of the shared zone. Row one holds
 * Home, Timer and the launcher; row two holds the placement prompt, or what is said with the voice
 * assistant where the layout has no place for it, running timers and now playing.
 *
 * While editing the layout, the launcher is hidden (nothing opens until Done) and row one holds
 * the elements to add and the editing controls (EditTray.vue). Running timers stay in row two, because the layout shows
 * placeholders instead of live timers (ADR-024).
 */
import type { ResolvedLayout, WidgetInstance } from "@skyhold/core";
import { SkyButton, SkyIcon, SkyProgress } from "@skyhold/ui-kit";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../bridge/useCore";
import { usePlacement } from "../layout/placement";
import { useTimers } from "../timers";
import EditTray from "./EditTray.vue";
import DockAssistant from "./DockAssistant.vue";
import DockTimers from "./DockTimers.vue";
import DockNowPlaying from "./DockNowPlaying.vue";
import { useAppName, useApps, useAppStatus } from "./apps";
import { useProblems } from "./problems";
import { useAssistantCard } from "../widgets/assistant/useAssistant";
import { useHubSession } from "../widgets/music/useHubSession";
import type { NowPlaying } from "@skyhold/core";

const emit = defineEmits<{
	apps: [];
	timer: [];
	manageTimer: [timerId: string];
	timerList: [];
}>();
const { t, n } = useI18n();
const invoke = useInvoke();
const placement = usePlacement();
const instances = useCoreState<Record<string, WidgetInstance>>(
	"widgets.instances",
	{},
);
const editing = useCoreState<{ canUndo?: boolean } | null>(
	"layout.editing",
	null,
);
const dockPx = useCoreState<number>("layout.dockPx", 184);
const resolved = useCoreState<ResolvedLayout | null>("layout.resolved", null);
const { ordered: activeTimers } = useTimers();
// Running timers appear in the dock whenever the layout does not show them within everyone's
// reach: a timers element anywhere but the shared zone does not count (design 4.3, ADR-024).
const layoutShowsTimers = computed(() =>
	(resolved.value?.bands ?? []).some(
		(b) =>
			b.zone === "shared" &&
			b.slots.some(
				(s) =>
					s.widgetId && instances.value[s.widgetId]?.type === "ambient-timers",
			),
	),
);
const problems = useProblems();
const problemCount = computed(() => problems.value.length);
// Notifications that timed out unseen: their count shows on Apps, where the notification center
// opens (ADR-038).
const unseen = useCoreState<{ unseen: number }>("notifications.history", {
	unseen: 0,
});
const resume = useCoreState<{ templateId: string } | null>(
	"layout.resume",
	null,
);
// Now playing appears in the dock when no now-playing element is shown within reach: one in
// the stretch zone does not count (design 4.3, ADR-024).
const nowPlaying = useCoreState<NowPlaying | null>("media.nowPlaying", null);
const layoutShowsNowPlaying = computed(() =>
	(resolved.value?.bands ?? []).some(
		(b) =>
			b.zone !== "stretch" &&
			b.slots.some(
				(s) =>
					s.widgetId && instances.value[s.widgetId]?.type === "now-playing",
			),
	),
);
/**
 * What the dock shows, as the Now playing element does (ADR-021 D4): a web widget's media that
 * plays, in its frame or in the background (ADR-033), so a paused book never stands in for the
 * video in front of people and the Media volume is to hand; an audio cast or the hub player,
 * whichever plays or was paused last; a room player, then background web media that is paused.
 * Native video is left out: it plays only while its widget, with its own controls, is open.
 */
const { webMedia, castShown, hubShown, hubPosition, shown } = useHubSession();
const dockMedia = computed(() => {
	if (layoutShowsNowPlaying.value && !editing.value) return null;
	if (shown.value === "web" && webMedia.value?.state === "playing")
		return { web: webMedia.value };
	const web = webMedia.value?.background ? webMedia.value : undefined;
	if (castShown.value && shown.value !== "hub")
		return { cast: castShown.value };
	if (hubShown.value)
		return { hub: { ...hubShown.value, positionSec: hubPosition.value } };
	if (nowPlaying.value) return { playing: nowPlaying.value };
	return web ? { web } : null;
});
const { inDock: assistant } = useAssistantCard();
const timersShown = computed(() =>
	layoutShowsTimers.value && !editing.value ? [] : activeTimers.value,
);

const status = useAppStatus();
// Pinned apps that are not set up stay pinned but are shown only while Settings › Dock shows
// apps that are not set up, dimmed. Apps lists every app on offer.
const apps = useApps();
const appName = useAppName();
const pinned = computed(() =>
	apps.pinned.value.map((app) => ({
		id: app.id,
		icon: app.icon,
		name: appName(app),
		setUp: app.setUp,
		status: status(app.id),
	})),
);
const placingName = computed(() => {
	const app = apps.byId(placement.state.app);
	return app ? appName(app) : "";
});
</script>

<template>
	<nav
		class="dock"
		:aria-label="t('dock.label')"
		:style="{ blockSize: `${dockPx}px` }"
	>
		<!-- While editing, the elements to add and the controls take the launcher's row. -->
		<div v-if="editing" class="dock__row" data-dock="edit-controls">
			<EditTray :can-undo="editing.canUndo === true" />
		</div>
		<div v-else class="dock__row">
			<button
				type="button"
				class="dock__item"
				@click="invoke('layout.apply', { layoutId: 'ambient' })"
			>
				<SkyIcon name="home" /><span class="dock__label">{{
					t("dock.home")
				}}</span>
			</button>
			<button
				type="button"
				class="dock__item"
				data-dock="timer"
				@click="emit('timer')"
			>
				<SkyIcon name="timer" /><span class="dock__label">{{
					t("dock.timer")
				}}</span>
			</button>
			<button
				v-if="resume"
				type="button"
				class="dock__item dock__item--resume"
				data-dock="resume"
				@click="invoke('layout.resume', {})"
			>
				<SkyIcon name="resume" /><span class="dock__label">{{
					t("dock.resume")
				}}</span>
			</button>
			<button
				v-for="app in pinned"
				:key="app.id"
				type="button"
				class="dock__item dock__item--app"
				:class="{
					'dock__item--open': app.status === 'open',
					'dock__item--kept': app.status === 'kept',
					'dock__item--placing': placement.state.app === app.id,
					'dock__item--not-set-up': !app.setUp,
				}"
				:data-app="app.id"
				:aria-description="
					app.status === 'open'
						? t('dock.open')
						: app.status === 'kept'
							? t('dock.willResume')
							: !app.setUp
								? t('settings.dock.notSetUp')
								: undefined
				"
				@pointerdown="placement.iconPointerDown(app.id, $event)"
				@keydown.enter.prevent="placement.start(app.id)"
			>
				<SkyIcon :name="app.icon" /><span class="dock__label">{{
					app.name
				}}</span>
				<span v-if="app.status" class="dock__marker" aria-hidden="true">
					<SkyIcon
						:name="app.status === 'open' ? 'eye' : 'background'"
						:size="18"
					/>
				</span>
			</button>
			<button
				type="button"
				class="dock__item"
				data-dock="apps"
				@click="emit('apps')"
			>
				<SkyIcon name="apps" /><span class="dock__label">{{
					t("dock.apps")
				}}</span>
				<span
					v-if="unseen.unseen > 0"
					class="dock__badge"
					data-dock="unseen"
					role="img"
					:aria-label="t('dock.unseen', { count: unseen.unseen })"
					>{{ n(unseen.unseen) }}</span
				>
				<span
					v-if="problemCount"
					class="dock__badge dock__badge--warning"
					:class="{ 'dock__badge--start': unseen.unseen > 0 }"
					role="img"
					:aria-label="t('settings.problems', { count: problemCount })"
					>!</span
				>
			</button>
		</div>
		<div class="dock__row dock__row--second">
			<template v-if="placement.state.app">
				<div class="dock__prompt" role="status">
					<span>{{ t("dock.prompt", { name: placingName }) }}</span>
					<div class="dock__countdown">
						<SkyProgress
							:value="placement.fractionLeft.value"
							:label="
								t('dock.secondsLeft', { seconds: placement.secondsLeft.value })
							"
						/>
						<span>{{
							t("dock.secondsLeft", { seconds: placement.secondsLeft.value })
						}}</span>
					</div>
				</div>
				<SkyButton :label="t('common.cancel')" @click="placement.cancel()" />
			</template>
			<template v-else>
				<DockAssistant v-if="assistant" :view="assistant" />
				<DockTimers
					:timers="timersShown"
					@manage-timer="(id) => emit('manageTimer', id)"
					@timer-list="emit('timerList')"
				/>
				<DockNowPlaying v-if="dockMedia" v-bind="dockMedia" />
			</template>
		</div>
	</nav>
</template>

<style scoped>
.dock {
	position: absolute;
	inset-inline: 0;
	inset-block-end: 0;
	display: flex;
	flex-direction: column;
	gap: 12px;
	box-sizing: border-box;
	padding: 12px var(--sky-space-3);
	background: var(--sky-dock-bg);
	color: var(--sky-dock-text);
	z-index: 40;
}
/* Both rows always have the same fixed height, whatever they show, so nothing shifts. */
.dock__row {
	display: flex;
	gap: var(--sky-hit-gap);
	flex: 1 1 0;
	min-block-size: 0;
	overflow: hidden;
}
.dock__row--second {
	align-items: stretch;
}
.dock__item {
	position: relative;
	flex: 1;
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: 2px;
	min-inline-size: var(--sky-hit-min);
	padding: 0 4px;
	border: 2px solid transparent;
	border-radius: var(--sky-radius-m);
	background: var(--sky-dock-item);
	color: inherit;
	font: inherit;
	font-size: var(--sky-text-small);
	font-weight: var(--sky-weight-medium);
	cursor: pointer;
	touch-action: none;
	user-select: none;
}
/* A label on two lines shrinks the icon, so both lines fit the row's fixed height. */
.dock__item > .sky-icon {
	flex: 0 1 32px;
	min-block-size: 22px;
}
.dock__label {
	flex: none;
	display: -webkit-box;
	-webkit-box-orient: vertical;
	-webkit-line-clamp: 2;
	line-clamp: 2;
	max-inline-size: 100%;
	overflow: hidden;
	line-height: 1.1;
	text-align: center;
}
.dock__item:disabled {
	opacity: 0.45;
	cursor: default;
}
/* Shown only on request (Settings › Dock): plainly not ready to use. */
.dock__item--not-set-up {
	opacity: 0.5;
	border-style: dashed;
	border-color: currentColor;
}
.dock__item--open {
	background: var(--sky-dock-text);
	color: var(--sky-dock-bg);
}
.dock__item--placing {
	border-color: var(--sky-accent);
	background: var(--sky-surface);
	color: var(--sky-text);
}
/* Top corner, clear of the label: an eye for on screen, layered windows for kept in the background. */
.dock__marker {
	position: absolute;
	inset-block-start: 2px;
	inset-inline-end: 2px;
	display: grid;
	place-items: center;
	inline-size: 26px;
	block-size: 26px;
	border-radius: 50%;
	background: var(--sky-accent);
	color: var(--sky-accent-text);
}
.dock__item--kept .dock__marker {
	background: var(--sky-dock-text);
	color: var(--sky-dock-bg);
}
.dock__item--resume {
	border-color: var(--sky-accent);
}
.dock__badge {
	position: absolute;
	inset-block-start: 4px;
	inset-inline-end: 8px;
	min-inline-size: 28px;
	padding-inline: 6px;
	border-radius: 999px;
	background: var(--sky-shared);
	color: var(--sky-shared-text);
	font-size: var(--sky-text-small);
	font-weight: var(--sky-weight-bold);
}
.dock__badge--start {
	inset-inline: 8px auto;
}
.dock__badge--warning {
	background: var(--sky-danger);
	color: var(--sky-danger-text);
}
.dock__prompt {
	flex: 1;
	display: flex;
	flex-direction: column;
	justify-content: center;
	gap: var(--sky-space-1);
	padding-inline: var(--sky-space-3);
	border-radius: var(--sky-radius-m);
	background: var(--sky-surface);
	color: var(--sky-text);
	font-size: var(--sky-text-small);
	font-weight: var(--sky-weight-bold);
}
.dock__countdown {
	display: grid;
	grid-template-columns: 1fr auto;
	align-items: center;
	gap: var(--sky-space-2);
	font-weight: var(--sky-weight-regular);
}
</style>
