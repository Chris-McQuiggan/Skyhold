<script setup lang="ts">
/**
 * The panel's height above the floor (design 8, ADR-024), in Settings › Display and setup. The
 * reach zones follow it. When they were set by hand, or the layouts do not fit the computed ones,
 * the person chooses; keeping today's zones always works, so the real height can be recorded.
 */
import {
	DEFAULT_MOUNTING,
	effectiveZones,
	MOUNTING_LIMITS,
	SHARED_MIN_ABOVE_DOCK_PX,
	type Mounting,
	type RecordedMounting,
	type ZoneSpans,
} from "@skyhold/core";
import { SkyButton } from "@skyhold/ui-kit";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../bridge/useCore";
import { useSettings } from "../settings";

type Field = keyof RecordedMounting;
const FIELDS: Field[] = ["topEdgeCm", "activeHeightCm"];
const LABEL = { topEdgeCm: "topEdge", activeHeightCm: "activeHeight" } as const;

const { t } = useI18n();
const invoke = useInvoke();
const settings = useSettings();
const mounting = useCoreState<Mounting>("layout.mounting", DEFAULT_MOUNTING);
const zones = useCoreState<ZoneSpans | null>("layout.zones", null);
const dockPx = useCoreState<number>("layout.dockPx", 184);
const draft = ref<RecordedMounting>({ topEdgeCm: 0, activeHeightCm: 0 });
const ask = ref<"custom" | "noFit" | null>(null);
const canScroll = ref(false);
const outcome = ref<"saved" | "failed" | null>(null);

watch(
	() => [mounting.value.topEdgeCm, mounting.value.activeHeightCm],
	([topEdgeCm, activeHeightCm]) =>
		(draft.value = { topEdgeCm: topEdgeCm!, activeHeightCm: activeHeightCm! }),
	{ immediate: true },
);
const changed = computed(
	() =>
		settings.value.mounting === null ||
		FIELDS.some((f) => draft.value[f] !== mounting.value[f]),
);

function nudge(field: Field, by: number) {
	const { min, max } = MOUNTING_LIMITS[field];
	draft.value = {
		...draft.value,
		[field]: Math.min(max, Math.max(min, draft.value[field] + by)),
	};
	ask.value = null;
	outcome.value = null;
}

async function update(reach: object | null): Promise<string> {
	const result = await invoke("settings.update", {
		mounting: { ...draft.value },
		...(reach ? { reachZones: reach } : {}),
	});
	if (result.status === "ok") {
		ask.value = null;
		outcome.value = "saved";
		return "ok";
	}
	return result.status === "failed" ? result.code : "failed";
}

async function save(): Promise<void> {
	outcome.value = null;
	// ADR-024: zones set by hand are kept or worked out again, as the person chooses.
	if (settings.value.reachZones.mode === "custom") ask.value = "custom";
	else await recompute();
}
async function recompute() {
	const code = await update({ mode: "mounting" });
	if (code === "ok") return;
	if (code === "needs-scrolling" || code === "layout-does-not-fit") {
		canScroll.value = code === "needs-scrolling";
		ask.value = "noFit";
	} else outcome.value = "failed";
}
async function keep() {
	if (!zones.value) return;
	const code = await update({
		mode: "custom",
		stretchBottomPx: zones.value.stretch.bottomPx,
		adultBottomPx: zones.value.adult.bottomPx,
		canvasHeightPx: mounting.value.canvasHeightPx,
	});
	if (code !== "ok") outcome.value = "failed";
}
async function scroll() {
	const next = effectiveZones(
		{ ...mounting.value, ...draft.value },
		{ mode: "mounting" },
		dockPx.value + SHARED_MIN_ABOVE_DOCK_PX,
	);
	await invoke("layout.fit-zones", {
		stretchBottomPx: next.stretch.bottomPx,
		adultBottomPx: next.adult.bottomPx,
	});
	await recompute();
}

/** For setup's Next: save what was changed, and whether it may go on. */
defineExpose({
	settle: async (): Promise<boolean> => {
		if (ask.value) return false;
		if (!changed.value) return true;
		await save();
		return ask.value === null && outcome.value !== "failed";
	},
});
</script>

<template>
	<div class="mounting" data-settings="mounting">
		<span class="mounting__note">{{ t("setup.mounting.title") }}</span>
		<div v-for="f in FIELDS" :key="f" class="mounting__field">
			<span class="mounting__label">{{ t(`setup.mounting.${LABEL[f]}`) }}</span>
			<div
				class="mounting__row"
				role="group"
				:aria-label="t(`setup.mounting.${LABEL[f]}`)"
			>
				<SkyButton
					v-for="n in [10, 1]"
					:key="`-${n}`"
					:label="`−${n}`"
					:aria-label="t('setup.mounting.less', { n })"
					@click="nudge(f, -n)"
				/>
				<strong class="mounting__value" :data-mounting="f">{{
					t("setup.mounting.cm", { n: draft[f] })
				}}</strong>
				<SkyButton
					v-for="n in [1, 10]"
					:key="`+${n}`"
					:label="`+${n}`"
					:aria-label="t('setup.mounting.more', { n })"
					@click="nudge(f, n)"
				/>
			</div>
		</div>
		<template v-if="ask">
			<p class="mounting__ask" role="alert">
				{{ t(`setup.mounting.${ask}`) }}
			</p>
			<div class="mounting__row">
				<SkyButton :label="t('setup.mounting.keep')" @click="keep" />
				<SkyButton
					v-if="ask === 'custom'"
					:label="t('setup.mounting.recompute')"
					@click="recompute"
				/>
				<SkyButton
					v-else-if="canScroll"
					:label="t('setup.mounting.scroll')"
					@click="scroll"
				/>
			</div>
		</template>
		<div v-else class="mounting__row">
			<SkyButton
				variant="primary"
				:label="t('setup.mounting.save')"
				:disabled="!changed"
				data-mounting-save
				@click="save"
			/>
			<span v-if="outcome" class="mounting__note" role="status">{{
				t(outcome === "saved" ? "setup.mounting.saved" : "setup.failed")
			}}</span>
		</div>
	</div>
</template>

<style scoped>
.mounting,
.mounting__field {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
}
.mounting__note {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
.mounting__row {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--sky-hit-gap);
}
.mounting__value {
	min-inline-size: 5em;
	text-align: center;
	font-variant-numeric: tabular-nums;
}
.mounting__ask {
	margin: 0;
	padding: var(--sky-space-1) var(--sky-space-2);
	border-radius: var(--sky-radius-m);
	background: var(--sky-warning-bg);
	color: var(--sky-warning-text);
}
</style>
