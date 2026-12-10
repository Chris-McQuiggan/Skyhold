<script setup lang="ts">
/**
 * Settings › Dock: which apps are always in the dock, and their order. A row of slots mirrors
 * the dock: drag an app along it (tileDrag.ts), or tap it and use the buttons below, so dragging
 * is never the only way. One tap on another app adds it. Every app stays in Apps whether or not
 * it is in the dock. Apps that are not set up (no provider, or not built yet) are hidden
 * everywhere unless Show apps that are not set up is on; a hidden pinned app keeps its place in
 * the setting, so it returns when set up or shown. Rearrange apps opens Apps to change its order.
 */
import { MAX_PINNED_APPS } from "@skyhold/core";
import {
	SkyButton,
	SkyIcon,
	SkyToggle,
	inserted,
	useTileDrag,
} from "@skyhold/ui-kit";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useInvoke } from "../bridge/useCore";
import { useSettings } from "../settings";
import { useAppName, useApps, type OfferedApp } from "./apps";

const emit = defineEmits<{ rearrange: [] }>();
const { t } = useI18n();
const invoke = useInvoke();
const settings = useSettings();
const { available } = useApps();
const label = useAppName();

/** A change shows at once; if the core refuses it, the saved dock is back. */
const pending = ref<string[] | null>(null);
const saved = computed(() => pending.value ?? settings.value.pinnedApps);
watch(
	() => settings.value.pinnedApps,
	() => (pending.value = null),
);
const pinned = computed(() => {
	const offered = new Map(available.value.map((a) => [a.id, a]));
	return saved.value
		.map((id) => offered.get(id))
		.filter((a): a is OfferedApp => !!a);
});
const ids = () => pinned.value.map((p) => p.id);
const unpinned = computed(() =>
	available.value.filter((a) => !saved.value.includes(a.id)),
);
const free = computed(() => Math.max(0, MAX_PINNED_APPS - saved.value.length));
const full = computed(() => free.value === 0);

/** Saves a new order of the shown pinned apps, keeping hidden ones (not set up) at the end. */
async function save(shown: string[]) {
	const visible = new Set(ids());
	const hidden = saved.value.filter((id) => !visible.has(id));
	pending.value = [...shown, ...hidden];
	const mine = pending.value;
	const result = await invoke("settings.update", { pinnedApps: [...mine] });
	if (result.status !== "ok" && pending.value === mine) pending.value = null;
}

/** The dock app the buttons act on. */
const selectedId = ref<string | null>(null);
const selected = computed(() =>
	pinned.value.find((a) => a.id === selectedId.value),
);
const position = computed(() =>
	selected.value ? pinned.value.indexOf(selected.value) : -1,
);
function move(by: -1 | 1) {
	if (selected.value)
		void save(inserted(ids(), selected.value.id, position.value + by));
}
function remove() {
	const id = selected.value?.id;
	selectedId.value = null;
	if (id) void save(ids().filter((i) => i !== id));
}
const add = (id: string) => void save([...ids(), id]);

const grid = ref<HTMLElement | null>(null);
const ghost = ref<HTMLElement | null>(null);
const tiles = useTileDrag({
	grid,
	ghost,
	ids,
	enabled: () => true,
	onStart: () => (selectedId.value = null),
	onDrop: (id, index) => void save(inserted(ids(), id, index)),
});
const { held, size } = tiles;
const heldApp = computed(() => pinned.value.find((a) => a.id === held.value));
onBeforeUnmount(tiles.cancel);
function tap(id: string) {
	if (tiles.wasDragged()) return;
	selectedId.value = selectedId.value === id ? null : id;
}

const showUnavailable = computed({
	get: () => settings.value.showUnavailableApps,
	set: (v: boolean) =>
		void invoke("settings.update", { showUnavailableApps: v }),
});
</script>

<template>
	<div class="dock-settings">
		<section class="dock-settings__section">
			<h3 class="dock-settings__heading">
				<span>{{ t("settings.dock.inDock") }}</span>
				<span class="dock-settings__count">{{
					t("settings.dock.count", {
						count: saved.length,
						max: MAX_PINNED_APPS,
					})
				}}</span>
			</h3>
			<div ref="grid" class="dock-settings__dock" data-dock-settings="pinned">
				<button
					v-for="app in pinned"
					:key="app.id"
					type="button"
					class="dock-settings__tile"
					:class="{
						'dock-settings__tile--not-set-up': !app.setUp,
						'dock-settings__tile--selected': selected?.id === app.id,
						'dock-settings__tile--placeholder': held === app.id,
					}"
					:style="tiles.orderOf(app.id)"
					:aria-pressed="selected?.id === app.id"
					:data-app="app.id"
					:data-app-setting="app.id"
					data-apps-tile
					@pointerdown="tiles.down(app.id, $event)"
					@pointermove="tiles.move"
					@pointerup="tiles.up"
					@pointercancel="tiles.up"
					@click="tap(app.id)"
				>
					<SkyIcon :name="app.icon" :size="40" />
					<span class="dock-settings__tile-name">{{ label(app) }}</span>
					<small v-if="!app.setUp">{{ t("settings.dock.notSetUp") }}</small>
				</button>
				<span
					v-for="n in free"
					:key="`free-${n}`"
					class="dock-settings__free"
					aria-hidden="true"
				/>
				<div
					v-if="heldApp"
					ref="ghost"
					class="dock-settings__tile dock-settings__ghost"
					:style="{
						inlineSize: `${size.width}px`,
						blockSize: `${size.height}px`,
					}"
					aria-hidden="true"
				>
					<SkyIcon :name="heldApp.icon" :size="40" />
					<span class="dock-settings__tile-name">{{ label(heldApp) }}</span>
					<small v-if="!heldApp.setUp">{{ t("settings.dock.notSetUp") }}</small>
				</div>
			</div>
			<div class="dock-settings__actions">
				<template v-if="selected">
					<SkyButton
						icon="chevronStart"
						icon-only
						:label="t('settings.dock.earlier', { name: label(selected) })"
						:disabled="position === 0"
						@click="move(-1)"
					/>
					<SkyButton
						icon="chevronEnd"
						icon-only
						:label="t('settings.dock.later', { name: label(selected) })"
						:disabled="position === pinned.length - 1"
						@click="move(1)"
					/>
					<SkyButton
						icon="trash"
						:label="t('settings.dock.removeShort')"
						:aria-label="t('settings.dock.remove', { name: label(selected) })"
						@click="remove"
					/>
				</template>
				<p v-else class="dock-settings__note">
					{{ t(pinned.length ? "settings.dock.hint" : "settings.dock.none") }}
				</p>
			</div>
		</section>

		<section class="dock-settings__section">
			<h3 class="dock-settings__heading">
				{{ t("settings.dock.notInDock") }}
			</h3>
			<p v-if="full" class="dock-settings__note">
				{{ t("settings.dock.full", { max: MAX_PINNED_APPS }) }}
			</p>
			<div
				v-if="unpinned.length"
				class="dock-settings__others"
				data-dock-settings="unpinned"
			>
				<button
					v-for="app in unpinned"
					:key="app.id"
					type="button"
					class="dock-settings__other"
					:class="{ 'dock-settings__tile--not-set-up': !app.setUp }"
					:data-app-setting="app.id"
					:aria-label="t('settings.dock.addNamed', { name: label(app) })"
					:disabled="full"
					@click="add(app.id)"
				>
					<SkyIcon :name="app.icon" :size="32" />
					<span class="dock-settings__other-name">
						{{ label(app) }}
						<small v-if="!app.setUp">{{ t("settings.dock.notSetUp") }}</small>
					</span>
					<SkyIcon v-if="!full" name="plus" :size="24" />
				</button>
			</div>
		</section>

		<section class="dock-settings__section dock-settings__section--ruled">
			<SkyToggle
				v-model="showUnavailable"
				:label="t('settings.dock.showUnavailable')"
			/>
			<SkyButton
				class="dock-settings__rearrange"
				icon="apps"
				:label="t('settings.dock.rearrange')"
				@click="emit('rearrange')"
			/>
			<p class="dock-settings__note" data-dock-settings="admin-note">
				{{ t("settings.dock.setUpOnAdmin") }}
			</p>
		</section>
	</div>
</template>

<style scoped>
.dock-settings {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-4);
}
.dock-settings__section {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
}
.dock-settings__section--ruled {
	padding-block-start: var(--sky-space-3);
	border-block-start: 2px solid var(--sky-border);
}
.dock-settings__heading {
	display: flex;
	justify-content: space-between;
	gap: var(--sky-space-2);
	margin: 0;
	font-size: var(--sky-text-body);
	font-weight: var(--sky-weight-medium);
}
.dock-settings__count {
	color: var(--sky-text-muted);
	font-weight: normal;
}
.dock-settings__note {
	margin: 0;
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
/* As many slots as the dock holds. */
.dock-settings__dock {
	position: relative;
	display: grid;
	grid-template-columns: repeat(v-bind(MAX_PINNED_APPS), minmax(0, 1fr));
	gap: var(--sky-hit-gap);
}
.dock-settings__tile,
.dock-settings__free {
	box-sizing: border-box;
	min-block-size: 128px;
	border-radius: var(--sky-radius-control);
}
.dock-settings__tile {
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: 4px;
	padding: 4px;
	border: 2px solid var(--sky-button-border);
	background: var(--sky-button-bg);
	box-shadow: 0 var(--sky-control-edge) 0 var(--sky-button-edge);
	color: var(--sky-text);
	font: inherit;
	font-size: var(--sky-text-small);
	cursor: pointer;
	touch-action: none;
	user-select: none;
}
.dock-settings__tile-name {
	display: -webkit-box;
	overflow: hidden;
	max-inline-size: 100%;
	overflow-wrap: anywhere;
	text-align: center;
	-webkit-box-orient: vertical;
	-webkit-line-clamp: 2;
}
.dock-settings small {
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
.dock-settings__tile--not-set-up {
	border-style: dashed;
	color: var(--sky-text-muted);
}
.dock-settings__tile--selected {
	border-color: var(--sky-accent);
	outline: 4px solid var(--sky-accent);
	outline-offset: -4px;
}
/* Where the dragged app goes: an empty slot among the others. */
.dock-settings__tile--placeholder {
	border: 3px dashed var(--sky-accent);
	background: color-mix(in srgb, var(--sky-accent) 16%, transparent);
	box-shadow: none;
}
.dock-settings__tile--placeholder > * {
	visibility: hidden;
}
/* Free slots stay after the apps while those move by CSS order (tileDrag.ts). */
.dock-settings__free {
	order: 99;
	border: 2px dashed var(--sky-border);
}
/* The app under the finger. tileDrag.ts sets its transform, in physical px from this corner. */
.dock-settings__ghost {
	position: absolute;
	inset: 0 auto auto 0;
	z-index: 1;
	min-block-size: 0;
	border-color: var(--sky-accent);
	box-shadow: var(--sky-elevation-2);
	pointer-events: none;
	will-change: transform;
}
/* Always as tall as its buttons, so choosing an app moves nothing below. */
.dock-settings__actions {
	display: flex;
	align-items: center;
	gap: var(--sky-hit-gap);
	min-block-size: calc(var(--sky-hit-min) + var(--sky-control-edge));
}
.dock-settings__others {
	display: grid;
	grid-template-columns: repeat(2, minmax(0, 1fr));
	gap: var(--sky-hit-gap);
}
.dock-settings__other {
	display: flex;
	align-items: center;
	gap: var(--sky-space-2);
	min-block-size: var(--sky-hit-min);
	padding: 4px var(--sky-space-2);
	border: 2px solid var(--sky-button-border);
	border-radius: var(--sky-radius-control);
	background: var(--sky-button-bg);
	box-shadow: 0 var(--sky-control-edge) 0 var(--sky-button-edge);
	color: var(--sky-text);
	font: inherit;
	font-size: var(--sky-text-body);
	text-align: start;
	cursor: pointer;
	touch-action: manipulation;
}
.dock-settings__other:active:not(:disabled) {
	transform: translateY(var(--sky-control-edge));
	box-shadow: none;
}
.dock-settings__other:disabled {
	opacity: 0.45;
	cursor: default;
}
.dock-settings__tile:focus-visible,
.dock-settings__other:focus-visible {
	outline: 4px solid var(--sky-focus);
	outline-offset: 2px;
}
.dock-settings__other-name {
	flex: 1;
	display: flex;
	flex-direction: column;
	min-inline-size: 0;
	overflow-wrap: anywhere;
}
.dock-settings__rearrange {
	align-self: flex-start;
}
</style>
