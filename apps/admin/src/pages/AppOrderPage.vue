<script setup lang="ts">
/**
 * App order: the order of the panel's Apps menu (`appOrder`), which the panel also changes
 * (Settings › Dock › Rearrange apps). Tiles are dragged into place as on the panel, or chosen and
 * moved with the buttons. Nothing changes on the panel until it is saved. The dock has its own
 * order, set on the Panel page or the panel.
 */
import { SkyIcon, inOrder, moved, useTileDrag } from "@skyhold/ui-kit";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import type { ConfiguredWidget } from "@skyhold/core";
import { op } from "../api";
import { useTypeName } from "../appNames";
import { useUnsavedGuard } from "../guard";
import { useAction, useOp } from "../use";

const { t } = useI18n();
const view = useOp("widgets.read");
const settings = useOp("settings.read");
const save = useAction();
const typeName = useTypeName(() => view.data.value?.types ?? []);

/** The order to save: empty is the default order. */
const draft = ref<string[]>([]);
async function load() {
	await Promise.all([view.load(), settings.load()]);
	draft.value = [...(settings.data.value?.appOrder ?? [])];
}
onMounted(load);
const ready = computed(() => !!view.data.value && !!settings.data.value);

// A glance-only app is never in the Apps menu (ADR-034).
const known = computed(() =>
	(view.data.value?.configured ?? []).filter((c) => !c.glanceOnly),
);
/** Every app in the draft's order, removed ones included: those keep their places. */
const all = computed(() =>
	inOrder(
		known.value.map((c) => c.id),
		draft.value,
	),
);
const apps = computed(() =>
	all.value
		.map((id) => known.value.find((c) => c.id === id)!)
		.filter((c) => !c.hidden),
);
const ids = () => apps.value.map((a) => a.id);
const label = (a: ConfiguredWidget) => a.name ?? typeName(a.type);
const setUp = (id: string) => !!view.data.value?.available.includes(id);

const changed = computed(
	() =>
		ready.value &&
		JSON.stringify(draft.value) !==
			JSON.stringify(settings.data.value!.appOrder),
);
useUnsavedGuard(changed);

function put(id: string, index: number) {
	const target = ids()[index];
	if (target) draft.value = moved(all.value, ids(), id, target);
}

const selectedId = ref<string | null>(null);
const selected = computed(() =>
	apps.value.find((a) => a.id === selectedId.value),
);
const position = computed(() =>
	selected.value ? apps.value.indexOf(selected.value) : -1,
);
const grid = ref<HTMLElement | null>(null);
const ghost = ref<HTMLElement | null>(null);
const tiles = useTileDrag({
	grid,
	ghost,
	ids,
	enabled: () => !save.busy.value,
	onStart: () => (selectedId.value = null),
	onDrop: put,
});
const { held, size } = tiles;
const heldApp = computed(() => apps.value.find((a) => a.id === held.value));
onBeforeUnmount(tiles.cancel);
function tap(id: string) {
	if (tiles.wasDragged()) return;
	selectedId.value = selectedId.value === id ? null : id;
}

async function saveOrder() {
	const appOrder = [...draft.value];
	const r = await save.run(
		() => op("settings.update", { appOrder }),
		() => t("appOrder.saved"),
	);
	if (r !== undefined && settings.data.value)
		settings.data.value = { ...settings.data.value, appOrder };
}
</script>

<template>
	<h1>{{ t("nav.appOrder") }}</h1>
	<p class="muted">{{ t("appOrder.intro") }}</p>
	<p v-if="view.error.value" class="error">{{ view.error.value }}</p>
	<p v-if="settings.error.value" class="error">{{ settings.error.value }}</p>
	<template v-if="ready">
		<div class="card">
			<div ref="grid" class="order">
				<button
					v-for="app in apps"
					:key="app.id"
					type="button"
					class="tile"
					:class="{
						'tile--not-set-up': !setUp(app.id),
						'tile--selected': selected?.id === app.id,
						'tile--placeholder': held === app.id,
					}"
					:style="tiles.orderOf(app.id)"
					:aria-pressed="selected?.id === app.id"
					:data-app="app.id"
					data-apps-tile
					@pointerdown="tiles.down(app.id, $event)"
					@pointermove="tiles.move"
					@pointerup="tiles.up"
					@pointercancel="tiles.up"
					@click="tap(app.id)"
				>
					<SkyIcon :name="app.icon" :size="32" />
					<span>{{ label(app) }}</span>
					<small v-if="!setUp(app.id)">{{ t("appOrder.notSetUp") }}</small>
				</button>
				<div
					v-if="heldApp"
					ref="ghost"
					class="tile ghost"
					:style="{
						inlineSize: `${size.width}px`,
						blockSize: `${size.height}px`,
					}"
					aria-hidden="true"
				>
					<SkyIcon :name="heldApp.icon" :size="32" />
					<span>{{ label(heldApp) }}</span>
				</div>
			</div>
			<div class="moves">
				<button
					type="button"
					data-order="earlier"
					:disabled="position <= 0"
					@click="put(selected!.id, position - 1)"
				>
					← {{ t("appOrder.earlier") }}
				</button>
				<button
					type="button"
					data-order="later"
					:disabled="!selected || position === apps.length - 1"
					@click="put(selected!.id, position + 1)"
				>
					{{ t("appOrder.later") }} →
				</button>
				<button
					type="button"
					data-order="default"
					:disabled="!draft.length"
					@click="draft = []"
				>
					{{ t("appOrder.useDefault") }}
				</button>
			</div>
		</div>
		<p v-if="changed" class="banner" data-order-unsaved>
			{{ t("appOrder.unsaved") }}
		</p>
		<button
			type="button"
			class="primary"
			:disabled="save.busy.value || !changed"
			@click="saveOrder"
		>
			{{ t("appOrder.save") }}
		</button>
		<p v-if="save.error.value" class="error" role="alert">
			{{ save.error.value }}
		</p>
		<p v-if="save.result.value" class="ok" role="status">
			{{ save.result.value }}
		</p>
	</template>
</template>

<style scoped>
.order {
	position: relative;
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(8rem, 1fr));
	gap: 0.75rem;
	max-inline-size: 48rem;
	margin-block-end: 1rem;
}
.tile {
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: 0.25rem;
	box-sizing: border-box;
	min-block-size: 6rem;
	margin: 0;
	padding: 0.5rem;
	border: 1px solid var(--sky-button-border);
	border-radius: 8px;
	background: var(--sky-button-bg);
	overflow-wrap: anywhere;
	cursor: grab;
	touch-action: none;
	user-select: none;
}
/* On a phone a swipe scrolls the page; tiles are chosen and moved with the buttons. */
@media (pointer: coarse) {
	.tile {
		touch-action: auto;
	}
}
.tile--not-set-up {
	border-style: dashed;
	color: var(--sky-text-muted);
}
.tile--selected {
	outline: 3px solid var(--sky-accent);
}
.tile--placeholder {
	border: 2px dashed var(--sky-accent);
	background: color-mix(in srgb, var(--sky-accent) 16%, transparent);
}
.tile--placeholder > * {
	visibility: hidden;
}
/* Under the pointer. tileDrag.ts sets its transform, in physical px from this corner. */
.ghost {
	position: absolute;
	inset: 0 auto auto 0;
	z-index: 1;
	border-color: var(--sky-accent);
	box-shadow: var(--sky-elevation-2);
	pointer-events: none;
	will-change: transform;
}
.moves {
	display: flex;
	flex-wrap: wrap;
}
</style>
