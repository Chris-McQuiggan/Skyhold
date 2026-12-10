<script setup lang="ts">
/**
 * Settings › Reach zones (design 8, ADR-024): from the mounting height, or two boundaries set by
 * hand on a preview of the panel. Each boundary shows its height above the floor. Up and Down move
 * a boundary; dragging it on the preview is a shortcut. The core checks the result: the shared
 * zone must hold the dock and 320 px, and when a layout fits only with scrolling this offers to
 * turn it on.
 */
import {
	DEFAULT_MOUNTING,
	heightAboveFloorCm,
	RECOMMENDED_ADULT_MIN_PX,
	RECOMMENDED_STRETCH_MIN_PX,
	type Mounting,
	type ZoneSpans,
} from "@skyhold/core";
import { SkyButton, SkyChoice } from "@skyhold/ui-kit";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../bridge/useCore";
import { capturePointer } from "../layout/pointer";
import { useSettings } from "../settings";

const STEP_PX = 10;
const PREVIEW_PX = 320;

const { t } = useI18n();
const invoke = useInvoke();
const settings = useSettings();
const zones = useCoreState<ZoneSpans | null>("layout.zones", null);
const mounting = useCoreState<Mounting>("layout.mounting", DEFAULT_MOUNTING);
const canvasPx = computed(() => mounting.value.canvasHeightPx);

/** The boundaries being edited: the top of the adult zone and the top of the shared zone. */
const draft = ref({ stretchBottomPx: 480, adultBottomPx: 1350 });
const error = ref<{ code: string; message: string } | null>(null);
function syncDraft() {
	if (!zones.value) return;
	draft.value = {
		stretchBottomPx: zones.value.stretch.bottomPx,
		adultBottomPx: zones.value.adult.bottomPx,
	};
}
// Compared by value: the core republishes equal zones on every layout change (a timer starting,
// media playing), which must not undo boundaries being edited.
watch(
	[
		() => settings.value.reachZones.mode,
		() => zones.value?.stretch.bottomPx,
		() => zones.value?.adult.bottomPx,
	],
	syncDraft,
	{ immediate: true },
);

const mode = computed({
	get: () => settings.value.reachZones.mode,
	set: (m: string) => {
		error.value = null;
		if (m === "mounting")
			void invoke("settings.update", { reachZones: { mode: "mounting" } });
		else void apply();
	},
});
const custom = computed(() => settings.value.reachZones.mode === "custom");
const changed = computed(
	() =>
		!!zones.value &&
		(draft.value.stretchBottomPx !== zones.value.stretch.bottomPx ||
			draft.value.adultBottomPx !== zones.value.adult.bottomPx),
);

type Boundary = "stretchBottomPx" | "adultBottomPx";
function clampDraft(which: Boundary, px: number) {
	const rounded = Math.round(px / STEP_PX) * STEP_PX;
	const next = { ...draft.value, [which]: rounded };
	next.stretchBottomPx = Math.max(
		0,
		Math.min(next.stretchBottomPx, next.adultBottomPx),
	);
	next.adultBottomPx = Math.min(
		canvasPx.value,
		Math.max(next.adultBottomPx, next.stretchBottomPx),
	);
	draft.value = next;
	error.value = null;
}
const nudge = (which: Boundary, direction: 1 | -1) =>
	clampDraft(which, draft.value[which] + direction * STEP_PX);

const label = (px: number) =>
	t("settings.reachZones.height", {
		px,
		cm: heightAboveFloorCm(mounting.value, px),
	});
const notes = computed(() => {
	const out: string[] = [];
	if (draft.value.stretchBottomPx < RECOMMENDED_STRETCH_MIN_PX)
		out.push(
			t("settings.reachZones.belowRecommended", {
				zone: t("layout.zone.stretch"),
				px: RECOMMENDED_STRETCH_MIN_PX,
			}),
		);
	if (
		draft.value.adultBottomPx - draft.value.stretchBottomPx <
		RECOMMENDED_ADULT_MIN_PX
	)
		out.push(
			t("settings.reachZones.belowRecommended", {
				zone: t("layout.zone.adult"),
				px: RECOMMENDED_ADULT_MIN_PX,
			}),
		);
	return out;
});

async function apply(fitFirst = false) {
	const boundaries = { ...draft.value };
	if (fitFirst) await invoke("layout.fit-zones", boundaries);
	const result = await invoke("settings.update", {
		reachZones: {
			mode: "custom",
			...boundaries,
			canvasHeightPx: mounting.value.canvasHeightPx,
		},
	});
	if (result.status === "ok" || result.status === "pending") {
		error.value = null;
		return;
	}
	error.value = {
		code: result.status === "failed" ? result.code : result.reason,
		message: result.message,
	};
}

// ---- Dragging a boundary on the preview (a shortcut for Up and Down) ----------------------
const preview = ref<HTMLElement | null>(null);
let dragging: Boundary | null = null;
const toPreview = (px: number) => (px / canvasPx.value) * PREVIEW_PX;
function startDrag(event: PointerEvent, which: Boundary) {
	capturePointer(event.currentTarget as Element, event.pointerId);
	dragging = which;
}
function onDrag(event: PointerEvent) {
	const box = preview.value?.getBoundingClientRect();
	if (!dragging || !box || box.height === 0) return;
	clampDraft(
		dragging,
		((event.clientY - box.top) / box.height) * canvasPx.value,
	);
}
</script>

<template>
	<div class="zones">
		<span class="zones__caption">{{ t("settings.reachZones.title") }}</span>
		<SkyChoice
			v-model="mode"
			:label="t('settings.reachZones.title')"
			:options="
				(['mounting', 'custom'] as const).map((id) => ({
					id,
					label: t(`settings.reachZones.modes.${id}`),
				}))
			"
		/>
		<div v-if="custom" class="zones__editor">
			<div
				ref="preview"
				class="zones__preview"
				:style="{ blockSize: `${PREVIEW_PX}px` }"
				aria-hidden="true"
			>
				<div
					class="zones__area zones__area--stretch"
					:style="{ blockSize: `${toPreview(draft.stretchBottomPx)}px` }"
				/>
				<div
					class="zones__area zones__area--adult"
					:style="{
						blockSize: `${toPreview(draft.adultBottomPx - draft.stretchBottomPx)}px`,
					}"
				/>
				<div class="zones__area zones__area--shared" />
				<div
					v-for="which in ['stretchBottomPx', 'adultBottomPx'] as const"
					:key="which"
					class="zones__grip"
					:style="{ insetBlockStart: `${toPreview(draft[which])}px` }"
					@pointerdown="startDrag($event, which)"
					@pointermove="onDrag"
					@pointerup="dragging = null"
					@pointercancel="dragging = null"
				/>
			</div>
			<div class="zones__controls">
				<div
					v-for="which in ['stretchBottomPx', 'adultBottomPx'] as const"
					:key="which"
					class="zones__boundary"
				>
					<span class="zones__name">{{
						t(
							which === "stretchBottomPx"
								? "settings.reachZones.boundaryStretch"
								: "settings.reachZones.boundaryAdult",
						)
					}}</span>
					<span class="zones__value">{{ label(draft[which]) }}</span>
					<div class="zones__buttons">
						<SkyButton
							icon="chevronUp"
							:label="t('settings.reachZones.up')"
							@click="nudge(which, -1)"
						/>
						<SkyButton
							icon="chevronDown"
							:label="t('settings.reachZones.down')"
							@click="nudge(which, 1)"
						/>
					</div>
				</div>
				<p v-for="note in notes" :key="note" class="zones__note">{{ note }}</p>
				<p v-if="error" class="zones__error" role="alert">
					{{ error.message }}
				</p>
				<div class="zones__buttons">
					<SkyButton
						v-if="error?.code === 'needs-scrolling'"
						:label="t('settings.reachZones.turnOnScrolling')"
						@click="apply(true)"
					/>
					<SkyButton
						v-else
						variant="primary"
						:disabled="!changed"
						:label="t('settings.reachZones.apply')"
						@click="apply()"
					/>
				</div>
			</div>
		</div>
	</div>
</template>

<style scoped>
.zones {
	display: flex;
	flex-direction: column;
	gap: 6px;
}
.zones__caption {
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
.zones__editor {
	display: flex;
	gap: var(--sky-space-3);
	align-items: flex-start;
}
.zones__preview {
	position: relative;
	flex: none;
	display: flex;
	flex-direction: column;
	inline-size: 180px;
	border: 2px solid var(--sky-border);
	border-radius: var(--sky-radius-s);
	overflow: visible;
	touch-action: none;
}
.zones__area {
	flex: none;
}
.zones__area--stretch {
	background: var(--sky-surface-muted);
}
.zones__area--adult {
	background: var(--sky-surface);
}
.zones__area--shared {
	flex: 1;
	background: var(--sky-surface-muted);
}
.zones__grip {
	position: absolute;
	inset-inline: -12px;
	block-size: var(--sky-hit-min);
	transform: translateY(-50%);
	background: linear-gradient(
		transparent calc(50% - 3px),
		var(--sky-accent) calc(50% - 3px),
		var(--sky-accent) calc(50% + 3px),
		transparent calc(50% + 3px)
	);
	cursor: ns-resize;
}
.zones__controls {
	flex: 1;
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
}
.zones__boundary {
	display: flex;
	flex-direction: column;
	gap: 4px;
}
.zones__name {
	font-weight: var(--sky-weight-medium);
}
.zones__value,
.zones__note {
	margin: 0;
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
.zones__buttons {
	display: flex;
	flex-wrap: wrap;
	gap: var(--sky-hit-gap);
}
.zones__error {
	margin: 0;
	padding: var(--sky-space-1) var(--sky-space-2);
	border-radius: var(--sky-radius-m);
	background: var(--sky-warning-bg);
	color: var(--sky-warning-text);
}
</style>
