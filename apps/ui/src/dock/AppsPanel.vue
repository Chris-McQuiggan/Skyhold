<script setup lang="ts">
/**
 * Apps: every app that is set up, Clean the screen and, when a network is set, Wi-Fi,
 * which opens the code to join it. Settings is one compact row
 * at the foot that opens the settings dialog over this one; it carries the
 * count of anything not working, and opens straight to Status when there is something.
 *
 * Rearranging, started from Settings › Dock, changes the order of the apps: drag one into place (ui-kit tileDrag.ts), or tap one and then the place
 * it should go (so dragging is never the only way). Each change is saved as it is made.
 */
import type { WifiState } from "@skyhold/core";
import { SkyButton, SkyDialog, SkyIcon, useTileDrag } from "@skyhold/ui-kit";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../bridge/useCore";
import { usePlacement } from "../layout/placement";
import { useAppOrder } from "./appOrder";
import { useAppName, useAppStatus } from "./apps";
import { useProblems } from "./problems";
import type { SettingsTab } from "./SettingsDialog.vue";

const props = defineProps<{ open: boolean }>();
const rearranging = defineModel<boolean>("rearranging", { default: false });
const emit = defineEmits<{
	close: [];
	rearranged: [];
	settings: [tab: SettingsTab];
	wifi: [];
	notifications: [];
}>();
const { t, n } = useI18n();
const invoke = useInvoke();
const placement = usePlacement();
const problems = useProblems();
const wifi = useCoreState<WifiState>("settings.wifi", null);
// Notifications that timed out unseen (ADR-038): the same count as the badge on Apps.
const notifications = useCoreState<{ unseen: number }>(
	"notifications.history",
	{ unseen: 0 },
);
// Every app that is set up, pinned or not, so nothing left out of the dock is out of reach.
const { apps, custom, move, reset } = useAppOrder();
const appName = useAppName();
const status = useAppStatus();

/** The app picked by a tap, waiting for a tap on its new place. */
const picked = ref<string | null>(null);
const grid = ref<HTMLElement | null>(null);
const ghost = ref<HTMLElement | null>(null);
const tiles = useTileDrag({
	grid,
	ghost,
	ids: () => apps.value.map((a) => a.id),
	enabled: () => rearranging.value,
	onStart: () => (picked.value = null),
	onDrop: (id, index) => {
		const target = apps.value[index];
		if (target) void move(id, target.id);
	},
});
const { held, size } = tiles;
const heldApp = computed(() => apps.value.find((a) => a.id === held.value));

function stopRearranging() {
	rearranging.value = false;
	picked.value = null;
	tiles.cancel();
}
watch(
	() => props.open,
	(open) => {
		if (!open) stopRearranging();
	},
);
function done() {
	stopRearranging();
	emit("rearranged");
}

function tap(app: string) {
	if (!rearranging.value) return launch(app);
	if (tiles.wasDragged()) return;
	const from = picked.value;
	picked.value = from ? null : app;
	if (from && from !== app) void move(from, app);
}
function launch(app: string) {
	emit("close");
	placement.start(app);
}
function wipe() {
	emit("close");
	void invoke("wipe.start", {});
}
const openSettings = () =>
	emit("settings", problems.value.length ? "status" : "general");
</script>

<template>
	<SkyDialog
		:open="open"
		:title="t('layout.apps.title')"
		@close="emit('close')"
	>
		<p v-if="rearranging" class="apps__hint">
			{{ t("layout.apps.rearrangeHint") }}
		</p>
		<div ref="grid" class="apps">
			<button
				v-for="app in apps"
				:key="app.id"
				type="button"
				class="apps__item"
				:class="{
					'apps__item--not-set-up': !app.setUp,
					'apps__item--movable': rearranging,
					'apps__item--picked': picked === app.id,
					'apps__item--placeholder': held === app.id,
				}"
				:style="tiles.orderOf(app.id)"
				:aria-pressed="rearranging ? picked === app.id : undefined"
				:aria-description="
					status(app.id) === 'open'
						? t('dock.open')
						: status(app.id) === 'kept'
							? t('dock.willResume')
							: undefined
				"
				:data-app="app.id"
				data-apps-tile
				@pointerdown="tiles.down(app.id, $event)"
				@pointermove="tiles.move"
				@pointerup="tiles.up"
				@pointercancel="tiles.up"
				@click="tap(app.id)"
			>
				<SkyIcon :name="app.icon" :size="48" />
				<span>{{ appName(app) }}</span>
				<span v-if="!app.setUp" class="apps__not-set-up">{{
					t("settings.dock.notSetUp")
				}}</span>
				<!-- As on the dock: an eye for on screen, layered windows for kept to resume. -->
				<span
					v-if="status(app.id)"
					class="apps__marker"
					:class="{ 'apps__marker--kept': status(app.id) === 'kept' }"
					aria-hidden="true"
					:data-app-status="status(app.id)"
				>
					<SkyIcon
						:name="status(app.id) === 'open' ? 'eye' : 'background'"
						:size="22"
					/>
				</span>
			</button>
			<div
				v-if="heldApp"
				ref="ghost"
				class="apps__item apps__ghost"
				:class="{ 'apps__item--not-set-up': !heldApp.setUp }"
				:style="{
					inlineSize: `${size.width}px`,
					blockSize: `${size.height}px`,
				}"
				aria-hidden="true"
			>
				<SkyIcon :name="heldApp.icon" :size="48" />
				<span>{{ appName(heldApp) }}</span>
				<span v-if="!heldApp.setUp" class="apps__not-set-up">{{
					t("settings.dock.notSetUp")
				}}</span>
			</div>
		</div>
		<button
			v-if="!rearranging"
			type="button"
			class="apps__settings"
			data-apps="settings"
			@click="openSettings"
		>
			<SkyIcon name="settings" :size="28" />
			<span class="apps__settings-label">{{ t("settings.title") }}</span>
			<span v-if="problems.length" class="apps__settings-problems">
				<SkyIcon name="alert" :size="24" />
				{{ t("settings.problems", { count: problems.length }) }}
			</span>
			<SkyIcon name="chevronEnd" :size="24" />
		</button>
		<template v-if="rearranging" #actions>
			<SkyButton
				icon="retry"
				:label="t('layout.apps.defaultOrder')"
				:disabled="!custom"
				@click="((picked = null), void reset())"
			/>
			<SkyButton
				variant="primary"
				:label="t('layout.apps.done')"
				@click="done"
			/>
		</template>
		<template v-else #actions>
			<SkyButton icon="square" :label="t('settings.wipe')" @click="wipe" />
			<SkyButton
				icon="bell"
				data-apps="notifications"
				@click="emit('notifications')"
			>
				{{ t("notifications.center.title") }}
				<span v-if="notifications.unseen" class="apps__badge">{{
					n(notifications.unseen)
				}}</span>
			</SkyButton>
			<SkyButton
				v-if="wifi"
				icon="wifi"
				:label="t('wifi.title')"
				data-apps="wifi"
				@click="emit('wifi')"
			/>
			<SkyButton
				variant="primary"
				:label="t('common.close')"
				@click="emit('close')"
			/>
		</template>
	</SkyDialog>
</template>

<style scoped>
.apps {
	position: relative;
	display: grid;
	/* The dialog's full width, so rearranging shows the same rows and columns. */
	inline-size: 816px;
	max-inline-size: 100%;
	grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
	gap: var(--sky-hit-gap);
}
.apps__item {
	position: relative;
	display: flex;
	border: 2px solid var(--sky-button-border);
	border-radius: var(--sky-radius-control);
	background: var(--sky-button-bg);
	box-shadow: 0 var(--sky-control-edge) 0 var(--sky-button-edge);
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: var(--sky-space-1);
	min-block-size: 140px;
	color: var(--sky-text);
	font: inherit;
	font-size: var(--sky-text-body);
	cursor: pointer;
}
.apps__item:active {
	transform: translateY(var(--sky-control-edge));
	box-shadow: none;
}
/* Top corner, clear of the name, as on the dock. */
.apps__marker {
	position: absolute;
	inset-block-start: var(--sky-space-1);
	inset-inline-end: var(--sky-space-1);
	display: grid;
	place-items: center;
	inline-size: 32px;
	block-size: 32px;
	border-radius: 50%;
	background: var(--sky-accent);
	color: var(--sky-accent-text);
}
.apps__marker--kept {
	background: var(--sky-text);
	color: var(--sky-bg);
}
.apps__item--not-set-up {
	border-style: dashed;
	color: var(--sky-text-muted);
}
.apps__hint {
	margin: 0 0 var(--sky-space-2);
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
.apps__item--movable {
	touch-action: none;
	user-select: none;
}
.apps__item--picked {
	border-color: var(--sky-accent);
	outline: 4px solid var(--sky-accent);
	outline-offset: -4px;
}
/* Where the dragged app goes: an empty slot among the others. */
.apps__item--placeholder,
.apps__item--placeholder:active {
	border: 3px dashed var(--sky-accent);
	background: color-mix(in srgb, var(--sky-accent) 16%, transparent);
	box-shadow: none;
	transform: none;
}
.apps__item--placeholder > * {
	visibility: hidden;
}
/* The app under the finger. tileDrag.ts sets its transform, in physical px from this corner. */
.apps__ghost {
	position: absolute;
	inset: 0 auto auto 0;
	z-index: 1;
	box-sizing: border-box;
	min-block-size: 0;
	border-color: var(--sky-accent);
	box-shadow: var(--sky-elevation-2);
	pointer-events: none;
	will-change: transform;
}
.apps__not-set-up {
	font-size: var(--sky-text-small);
}
/* Settings: one line, smaller than the app tiles, so plainly not another app. */
.apps__settings {
	display: flex;
	align-items: center;
	gap: var(--sky-space-2);
	box-sizing: border-box;
	inline-size: 100%;
	min-block-size: var(--sky-hit-min);
	margin-block-start: var(--sky-space-4);
	padding-inline: var(--sky-space-2);
	border: 2px solid var(--sky-button-border);
	border-radius: var(--sky-radius-control);
	background: var(--sky-button-bg);
	box-shadow: 0 var(--sky-control-edge) 0 var(--sky-button-edge);
	color: var(--sky-text);
	font: inherit;
	font-size: var(--sky-text-small);
	font-weight: var(--sky-weight-medium);
	text-align: start;
	cursor: pointer;
	touch-action: manipulation;
}
.apps__settings:active {
	transform: translateY(var(--sky-control-edge));
	box-shadow: none;
}
.apps__settings:focus-visible {
	outline: 4px solid var(--sky-focus);
	outline-offset: 2px;
}
.apps__settings-label {
	flex: 1;
}
.apps__settings-problems {
	display: inline-flex;
	align-items: center;
	gap: var(--sky-space-1);
	padding: 4px var(--sky-space-2);
	border-radius: 999px;
	background: var(--sky-warning-bg);
	color: var(--sky-warning-text);
}
.apps__badge {
	margin-inline-start: var(--sky-space-1);
	min-inline-size: 28px;
	padding-inline: 6px;
	border-radius: 999px;
	background: var(--sky-shared);
	color: var(--sky-shared-text);
	font-size: var(--sky-text-small);
	font-weight: var(--sky-weight-bold);
}
</style>
