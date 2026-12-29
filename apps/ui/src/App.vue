<script setup lang="ts">
/**
 * The renderer root: a logical canvas whose short edge is 1080 CSS px and whose long edge follows
 * the window's shape, in portrait or landscape (design 7.1). It is scaled to fit the window, so
 * the same layout runs on any display and in a development window. The window's shape is reported
 * to the core, which owns the canvas size (`layout.canvas`).
 */
import {
	computed,
	onMounted,
	onUnmounted,
	provide,
	ref,
	watchEffect,
	watch,
} from "vue";
import {
	activeSpecialTheme,
	type AlarmRinging,
	type Chime,
	type DisplayState,
} from "@skyhold/core";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "./bridge/useCore";
import AppsPanel from "./dock/AppsPanel.vue";
import SettingsDialog, { type SettingsTab } from "./dock/SettingsDialog.vue";
import EditGhost from "./layout/EditGhost.vue";
import { createEditLayout, EDIT_LAYOUT } from "./layout/editLayout";
import AppDock from "./dock/AppDock.vue";
import LayoutCanvas from "./layout/LayoutCanvas.vue";
import { installMouseDragScroll } from "./layout/mouseScroll";
import { createPlacement, PLACEMENT } from "./layout/placement";
import DragGhost from "./layout/DragGhost.vue";
import TargetOverlay from "./layout/TargetOverlay.vue";
import CastPrompt from "./overlay/CastPrompt.vue";
import ConfirmationPrompt from "./overlay/ConfirmationPrompt.vue";
import { useAlarm } from "./overlay/alarm";
import { useChime } from "./overlay/chime";
import { isTone } from "./overlay/tones";
import CastAudio from "./widgets/cast/CastAudio.vue";
import HubAudio from "./widgets/hub/HubAudio.vue";
import DimOverlay from "./overlay/DimOverlay.vue";
import ThemeDecor from "./overlay/ThemeDecor.vue";
import AssistantLight from "./widgets/assistant/AssistantLight.vue";
import NotificationCenter from "./overlay/NotificationCenter.vue";
import NotificationLayer from "./overlay/NotificationLayer.vue";
import SetupWizard from "./setup/SetupWizard.vue";
import TimerSheet from "./overlay/TimerSheet.vue";
import PinPrompt from "./overlay/PinPrompt.vue";
import WipeOverlay from "./overlay/WipeOverlay.vue";
import { TIMER_UI, type TimerUi } from "./overlay/timerUi";
import WifiDialog from "./wifi/WifiDialog.vue";
import { useLoudness } from "./loudness";
import { useSettings } from "./settings";
import { useNow } from "./time";

const { locale } = useI18n();
const invoke = useInvoke();
const settings = useSettings();
const dockPx = useCoreState<number>("layout.dockPx", 184);
const canvas = useCoreState<{ widthPx: number; heightPx: number }>(
	"layout.canvas",
	{ widthPx: 1080, heightPx: 1920 },
);
const placement = createPlacement((app, targetId) =>
	invoke("widget.open", { configured: app, target: { targetId } }),
);
provide(PLACEMENT, placement);
provide(EDIT_LAYOUT, createEditLayout());
const appsOpen = ref(false);
const settingsOpen = ref(false);
const wifiOpen = ref(false);
const rearrangingApps = ref(false);
const settingsTab = ref<SettingsTab>("general");
const timerOpen = ref(false);
const managedTimer = ref<string | null>(null);
const timerList = ref(false);
const timerCustom = ref(false);
const timerUi: TimerUi = {
	manage: (id) => {
		timerList.value = false;
		managedTimer.value = id;
		timerOpen.value = true;
	},
	list: () => {
		managedTimer.value = null;
		timerList.value = true;
		timerOpen.value = true;
	},
	start: (options) => {
		managedTimer.value = null;
		timerList.value = false;
		timerCustom.value = options?.custom === true;
		timerOpen.value = true;
	},
};
provide(TIMER_UI, timerUi);
const centerOpen = ref(false);

// Started in safe mode (design 9): the health screen shows, with the way out of it.
const safeMode = useCoreState<{ active: boolean }>("health.safeMode", {
	active: false,
});
watch(
	() => safeMode.value.active,
	(active) => {
		if (!active) return;
		settingsTab.value = "status";
		settingsOpen.value = true;
	},
	{ immediate: true },
);
// A new hub offers setup, unless something more urgent needs attention first (design 7.4).
const setupOpen = ref(false);
watch(
	() => settings.value.setupDone === false && !safeMode.value.active,
	(needed) => {
		if (needed) setupOpen.value = true;
	},
	{ immediate: true },
);

// Touch activity keeps the current view open (design 4.7); reported at most every 5 seconds.
let lastActivity = 0;
function activity() {
	const now = Date.now();
	if (now - lastActivity < 5_000) return;
	lastActivity = now;
	void invoke("presence.activity", {});
}
// Every alarm is audible as well as visual (design 4.4), finished timers included. The core says
// when one rings: the administrator sets for how long, and how soon again (ADR-044).
const ringing = useCoreState<AlarmRinging | null>(
	"notifications.ringing",
	null,
);
// The chosen timer sound: a shipped tone, or a file still in the sounds folder; otherwise the
// default tone.
const sounds = useCoreState<{ files: Array<{ id: string }> }>(
	"settings.sounds",
	{ files: [] },
);
const alarmSound = computed(() => {
	const id = settings.value.timerSound;
	if (isTone(id)) return id === "default" ? null : id;
	return id && sounds.value.files.some((f) => f.id === id) ? id : null;
});
// A finished timer rings at the Alarms volume; other alarms at Notifications (ADR-036).
const loudness = useLoudness();
useAlarm(
	computed(() => ringing.value !== null),
	alarmSound,
	computed(() => loudness.value[ringing.value?.category ?? "alarms"]),
);
// An interrupt, such as the doorbell, chimes as it comes (design 4.4).
useChime(
	useCoreState<Chime | null>("notifications.chime", null),
	computed(() => loudness.value.notifications),
);
const scale = ref(1);
provide("canvas-scale", scale);
const now = useNow();

/** Edit mode, from Settings › Display: it needs the whole screen, so both dialogs close. */
function editLayout() {
	settingsOpen.value = false;
	appsOpen.value = false;
	void invoke("layout.edit", { active: true });
}
function fit() {
	scale.value = Math.min(
		window.innerWidth / canvas.value.widthPx,
		window.innerHeight / canvas.value.heightPx,
	);
}
watch(canvas, fit);
// The window's shape decides the canvas's; reported once settled after a resize.
let reportTimer: ReturnType<typeof setTimeout> | undefined;
function reportViewport() {
	clearTimeout(reportTimer);
	reportTimer = setTimeout(() => {
		void invoke("layout.viewport", {
			widthPx: Math.max(1, Math.round(window.innerWidth)),
			heightPx: Math.max(1, Math.round(window.innerHeight)),
		});
	}, 150);
}
function resized() {
	fit();
	reportViewport();
}
const canvasEl = ref<HTMLElement | null>(null);
let removeMouseScroll: (() => void) | undefined;
onMounted(() => {
	resized();
	window.addEventListener("resize", resized);
	// A mouse drag scrolls as a finger does.
	if (canvasEl.value)
		removeMouseScroll = installMouseDragScroll(canvasEl.value);
});
onUnmounted(() => {
	window.removeEventListener("resize", resized);
	clearTimeout(reportTimer);
	removeMouseScroll?.();
});

// "auto" follows the time of day in the configured time zone (design 8 theming).
const theme = computed(() => {
	const s = settings.value;
	if (s.theme !== "auto") return s.theme;
	const hour = now.value.toZonedDateTimeISO(s.timeZone).hour;
	return hour >= 7 && hour < 19 ? "light" : "dark";
});
// A special theme on its days, in the configured time zone. High contrast wins over it.
// One set for now or a range, or a yearly one around its occasion (design 8 theming).
const showing = computed(() => {
	const s = settings.value;
	if (s.highContrast) return null;
	const today = now.value.toZonedDateTimeISO(s.timeZone).toPlainDate();
	return activeSpecialTheme(s, today.toString());
});
const look = computed(() => showing.value?.theme ?? null);
const decorations = computed(() => !!showing.value?.decorations);
const display = useCoreState<DisplayState | null>("display", null);
const layoutEditing = useCoreState<{ startedAt: number } | null>(
	"layout.editing",
	null,
);

watchEffect(() => {
	const s = settings.value;
	locale.value = s.locale;
	const root = document.documentElement;
	root.lang = s.locale;
	root.dataset.theme = theme.value;
	root.dataset.contrast = s.highContrast ? "high" : "normal";
	if (look.value) root.dataset.look = look.value;
	else delete root.dataset.look;
	root.dataset.motion = s.reducedMotion ? "reduced" : "normal";
});
</script>

<template>
	<div class="stage">
		<main
			ref="canvasEl"
			class="canvas"
			@pointerdown.capture="activity"
			:style="{
				zoom: scale,
				inlineSize: `${canvas.widthPx}px`,
				blockSize: `${canvas.heightPx}px`,
			}"
		>
			<ThemeDecor
				v-if="decorations && look"
				:look="look"
				:width-px="canvas.widthPx"
				:height-px="canvas.heightPx"
				:dock-px="dockPx"
				:dark="theme === 'dark'"
				:still="settings.reducedMotion"
				:paused="(display?.softwareDim ?? 0) >= 1"
				:editing="!!layoutEditing"
			/>
			<LayoutCanvas />
			<ConfirmationPrompt />
			<NotificationLayer
				:dock-top-px="canvas.heightPx - dockPx"
				:canvas-height-px="canvas.heightPx"
			/>
			<TargetOverlay :dock-top-px="canvas.heightPx - dockPx" />
			<TimerSheet
				:open="timerOpen"
				:timer-id="managedTimer"
				:list="timerList"
				:start-on-pad="timerCustom"
				:bottom-px="dockPx"
				@close="
					((timerOpen = false),
					(managedTimer = null),
					(timerList = false),
					(timerCustom = false))
				"
				@manage="timerUi.manage"
			/>
			<AppDock
				@apps="appsOpen = true"
				@timer="
					((managedTimer = null), (timerList = false), (timerOpen = true))
				"
				@manage-timer="timerUi.manage"
				@timer-list="timerUi.list"
			/>
			<AssistantLight :dock-px="dockPx" />
			<NotificationCenter :open="centerOpen" @close="centerOpen = false" />
			<AppsPanel
				v-model:rearranging="rearrangingApps"
				:open="appsOpen"
				@rearranged="((settingsTab = 'dock'), (settingsOpen = true))"
				@close="appsOpen = false"
				@wifi="((appsOpen = false), (wifiOpen = true))"
				@notifications="((appsOpen = false), (centerOpen = true))"
				@settings="(tab) => ((settingsTab = tab), (settingsOpen = true))"
			/>
			<SettingsDialog
				:open="settingsOpen"
				:tab="settingsTab"
				@close="settingsOpen = false"
				@edit-layout="editLayout"
				@setup="
					((settingsOpen = false), (appsOpen = false), (setupOpen = true))
				"
				@rearrange="
					((settingsOpen = false), (appsOpen = true), (rearrangingApps = true))
				"
			/>
			<SetupWizard
				:open="setupOpen"
				@close="setupOpen = false"
				@edit-layout="((setupOpen = false), editLayout())"
			/>
			<WifiDialog :open="wifiOpen" @close="wifiOpen = false" />
			<DimOverlay />
			<CastAudio />
			<HubAudio />
			<PinPrompt />
			<CastPrompt :bottom-px="dockPx" />
			<WipeOverlay />
		</main>
		<DragGhost :scale="scale" />
		<EditGhost :scale="scale" />
	</div>
</template>

<style>
@import "@skyhold/ui-kit/tokens.css";
@import "@skyhold/ui-kit/isolate.css";

html,
body {
	margin: 0;
	block-size: 100%;
	background: #000;
	font-family: var(--sky-font);
	-webkit-font-smoothing: antialiased;
	overscroll-behavior: none;
}
#app {
	block-size: 100%;
}
.stage {
	display: grid;
	place-items: center;
	block-size: 100%;
	overflow: hidden;
}
.canvas {
	position: relative;
	overflow: hidden;
	background: var(--sky-bg);
	color: var(--sky-text);
	user-select: none;
	-webkit-user-select: none;
}
/*
 * An app's navigation (useSideNav): at the bottom of a layout element, it stands in a column at
 * the inline start in an app frame, so the content keeps the height. The app puts `side-nav` on
 * its root and `side-nav__nav` on each navigation block. Scoped to frames, and so more specific
 * than an app's own padding and border on those blocks.
 *
 * The column fills from the bottom, within reach. A button with an icon shows only the icon (its
 * label stays its accessible name), unless the app marks it `side-nav__labelled` because the icon
 * alone would not say what it does. The controls stand in a single file; beside no tabs, those that
 * do not fit start a second file beside the first, and the files share the width. With tabs the
 * column stays a single file so the tabs can scroll.
 */
.frame .side-nav {
	position: relative;
	padding-inline-start: calc(var(--sky-side-nav) + var(--sky-space-2));
}
.frame .side-nav .side-nav__nav {
	position: absolute;
	inset-block: 0;
	inset-inline-start: 0;
	display: flex;
	flex-direction: column;
	flex-wrap: nowrap;
	justify-content: flex-end;
	/* Every control takes the column's width, whatever the app's own row does. */
	align-items: stretch;
	gap: var(--sky-space-1);
	inline-size: var(--sky-side-nav);
	margin: 0;
	padding: 0;
	padding-inline-end: var(--sky-space-1);
	/* Room for the buttons' hard bottom edge, which the column would otherwise clip. */
	padding-block-end: var(--sky-control-edge);
	box-sizing: border-box;
	border-block-start: none;
	border-inline-end: 1px solid var(--sky-border);
	/* Nothing in the column is clipped by it: the tabs scroll by themselves. */
	overflow: visible;
}
/* Labelled buttons in the column keep less padding, so a short label fits beside two arrows. */
.frame .side-nav .side-nav__nav .sky-button {
	padding-inline: var(--sky-space-1);
}
.frame .side-nav .side-nav__nav:not(:has(.sky-tabs)) {
	flex-wrap: wrap;
	align-content: stretch;
}
.frame
	.side-nav
	.side-nav__nav
	> .sky-button:has(> .sky-icon):not(.side-nav__labelled) {
	padding-inline: 0;
}
.frame
	.side-nav
	.side-nav__nav
	> .sky-button:has(> .sky-icon):not(.side-nav__labelled)
	> .sky-button__label {
	position: absolute;
	inline-size: 1px;
	block-size: 1px;
	overflow: hidden;
	clip-path: inset(50%);
	white-space: nowrap;
}
</style>
