<script setup lang="ts">
/**
 * Settings › General: where notification cards and the doorbell open (`noticeTopPct`). By
 * default just above the dock, in the shared zone, so everyone can reach Dismiss (design 4.4).
 * Higher places may be out of a child's reach, which can be the point; the hint says so. Cards
 * never cover the dock or leave the screen: when they would, they move up.
 */
import { SkySlider, SkyToggle } from "@skyhold/ui-kit";
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useInvoke } from "../bridge/useCore";
import { useSettings } from "../settings";

const { t } = useI18n();
const invoke = useInvoke();
const settings = useSettings();
const failed = ref(false);
const pct = computed(() => settings.value.noticeTopPct ?? null);
const save = async (value: number | null) => {
	const r = await invoke("settings.update", { noticeTopPct: value });
	failed.value = r.status !== "ok";
};
const aboveDock = computed({
	get: () => pct.value === null,
	set: (on: boolean) => void save(on ? null : 50),
});
</script>

<template>
	<div class="place" data-settings="notice-place">
		<span class="place__title">{{ t("settings.noticePlace.title") }}</span>
		<SkyToggle
			v-model="aboveDock"
			:label="t('settings.noticePlace.aboveDock')"
		/>
		<template v-if="pct !== null">
			<SkySlider
				:value="pct"
				:min="0"
				:max="100"
				:step="5"
				:label="t('settings.noticePlace.height')"
				:format="(value) => t('settings.noticePlace.fromTop', { value })"
				@change="(value) => void save(value)"
			/>
			<small class="place__warn" role="note">{{
				t("settings.noticePlace.reach")
			}}</small>
		</template>
		<small v-if="failed" role="alert">{{ t("setup.failed") }}</small>
	</div>
</template>

<style scoped>
.place {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
}
.place__title {
	font-weight: var(--sky-weight-medium);
}
.place__warn {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
</style>
