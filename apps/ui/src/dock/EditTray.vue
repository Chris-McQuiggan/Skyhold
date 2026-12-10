<script setup lang="ts">
/**
 * The dock's top row in edit mode: the elements that can be added, to drag onto the screen or to
 * tap, then Undo, Reset to default and Done. While an element of the layout is being dragged the
 * row is where dropping it removes it.
 */
import type { CurrentLayout, WidgetType } from "@skyhold/core";
import { SkyButton, SkyIcon } from "@skyhold/ui-kit";
import {
	computed,
	nextTick,
	onBeforeUnmount,
	onMounted,
	ref,
	watch,
} from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../bridge/useCore";
import { useEditLayout, type Held } from "../layout/editLayout";

defineProps<{ canUndo: boolean }>();
const { t } = useI18n();
const invoke = useInvoke();
const edit = useEditLayout();
const types = useCoreState<Record<string, WidgetType>>("widgets.types", {});
const current = useCoreState<CurrentLayout | null>("layout.current", null);

const shown = computed(
	() =>
		new Set(
			(current.value?.bands ?? []).flatMap((b) =>
				b.slots.map((s) => s.element),
			),
		),
);
const choices = computed(() =>
	Object.values(types.value).filter(
		(w) => w.element && (w.element.multiple || !shown.value.has(w.type)),
	),
);
const held = (type: string): Held => ({ type, from: null, widgetId: null });
const isHeld = (type: string) =>
	edit.state.held?.type === type && !edit.state.held.from;
const removing = computed(() => edit.state.dragging && !!edit.state.held?.from);

// More than fits: an arrow turns to the next ones, then back to the first.
const strip = ref<HTMLElement | null>(null);
const overflows = ref(false);
const measure = () => {
	const el = strip.value;
	overflows.value = !!el && el.scrollWidth > el.clientWidth + 1;
};
let observer: ResizeObserver | undefined;
onMounted(() => {
	if (typeof ResizeObserver !== "undefined" && strip.value) {
		observer = new ResizeObserver(measure);
		observer.observe(strip.value);
	}
	measure();
});
onBeforeUnmount(() => observer?.disconnect());
watch(choices, () => void nextTick(measure));
function more() {
	const el = strip.value;
	if (!el) return;
	const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
	el.scrollTo({
		left: atEnd ? 0 : el.scrollLeft + el.clientWidth * 0.8,
		behavior: "smooth",
	});
}

// Reset to default asks first, in the dock itself (no dialog over the layout being edited).
const confirmingReset = ref(false);
async function reset() {
	confirmingReset.value = false;
	await invoke("layout.reset", {});
}
</script>

<template>
	<template v-if="confirmingReset">
		<div class="tray__prompt" role="status">
			{{ t("layout.edit.resetPrompt") }}
		</div>
		<SkyButton :label="t('common.cancel')" @click="confirmingReset = false" />
		<SkyButton
			variant="primary"
			icon="retry"
			:label="t('layout.edit.reset')"
			@click="reset"
		/>
	</template>
	<div
		v-else-if="removing"
		class="tray__remove"
		:class="{ 'tray__remove--over': edit.state.overDock }"
		data-dock="remove-element"
	>
		<SkyIcon name="trash" :size="40" />{{ t("layout.edit.remove") }}
	</div>
	<!-- Kept while something is dragged out of it, so the drag is never cut off. -->
	<template v-if="!confirmingReset">
		<div
			v-show="!removing"
			ref="strip"
			class="tray"
			role="group"
			:aria-label="t('layout.edit.add')"
			data-drag-scroll
			data-dock="add-element"
		>
			<button
				v-for="w in choices"
				:key="w.type"
				type="button"
				class="tray__chip"
				:class="{ 'tray__chip--held': isHeld(w.type) }"
				:aria-pressed="isHeld(w.type)"
				:data-element="w.type"
				@pointerdown="edit.press(held(w.type), $event, strip)"
				@keydown.enter.prevent="edit.tap(held(w.type))"
			>
				<SkyIcon :name="w.icon" :size="32" />
				<span>{{ t(w.labelKey) }}</span>
			</button>
			<p v-if="choices.length === 0" class="tray__empty">
				{{ t("layout.edit.nothingToAdd") }}
			</p>
		</div>
		<template v-if="!removing">
			<SkyButton
				v-if="overflows"
				icon="chevronEnd"
				icon-only
				:label="t('layout.edit.more')"
				@click="more"
			/>
			<SkyButton
				v-if="canUndo"
				icon="undo"
				icon-only
				:label="t('layout.edit.undo')"
				data-dock="undo"
				@click="invoke('layout.undo', {})"
			/>
			<SkyButton
				icon="retry"
				icon-only
				:label="t('layout.edit.reset')"
				data-dock="reset"
				@click="(edit.cancel(), (confirmingReset = true))"
			/>
			<SkyButton
				variant="primary"
				icon="check"
				:label="t('common.done')"
				@click="invoke('layout.edit', { active: false })"
			/>
		</template>
	</template>
</template>

<style scoped>
.tray {
	display: flex;
	flex: 1;
	gap: var(--sky-hit-gap);
	min-inline-size: 0;
	overflow-x: auto;
	scrollbar-width: none;
	/* Sideways scrolls the strip; any other way lifts the element out of it. */
	touch-action: pan-x;
}
.tray__chip {
	display: flex;
	flex: none;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: 4px;
	min-inline-size: 112px;
	padding-inline: var(--sky-space-1);
	border: 2px dashed color-mix(in srgb, var(--sky-dock-text) 45%, transparent);
	border-radius: var(--sky-radius-m);
	background: var(--sky-dock-item);
	color: var(--sky-dock-text);
	font: inherit;
	font-size: var(--sky-text-small);
	font-weight: var(--sky-weight-medium);
	cursor: grab;
	touch-action: pan-x;
	user-select: none;
}
.tray__chip--held {
	border: 2px solid var(--sky-accent);
	background: var(--sky-accent);
	color: var(--sky-accent-text);
}
.tray__empty {
	align-self: center;
	margin: 0;
	font-size: var(--sky-text-small);
}
.tray__prompt {
	display: flex;
	flex: 1;
	align-items: center;
	padding-inline: var(--sky-space-3);
	border-radius: var(--sky-radius-m);
	background: var(--sky-surface);
	color: var(--sky-text);
	font-size: var(--sky-text-small);
	font-weight: var(--sky-weight-bold);
}
.tray__remove {
	display: flex;
	flex: 1;
	align-items: center;
	justify-content: center;
	gap: var(--sky-space-2);
	border: 3px dashed currentColor;
	border-radius: var(--sky-radius-m);
	color: var(--sky-dock-text);
	font-size: var(--sky-text-body);
	font-weight: var(--sky-weight-bold);
}
.tray__remove--over {
	border-style: solid;
	background: var(--sky-danger);
	color: var(--sky-danger-text);
}
</style>
