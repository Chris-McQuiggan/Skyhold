<script setup lang="ts">
/** What the hub is doing about an update: a spinner and words, and how far a download is. */
import type { UpdatesStatus } from "@skyhold/shell/admin-contract";
import { SkyProgress, SkySpinner } from "@skyhold/ui-kit";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { formatBytes } from "../i18n";

const props = defineProps<{
	phase: UpdatesStatus["phase"] | "restarting" | "starting";
	received?: number | undefined;
	size?: number | undefined;
}>();
const { t } = useI18n();
const share = computed(() =>
	props.phase === "downloading" && props.size
		? Math.min(1, (props.received ?? 0) / props.size)
		: null,
);
</script>

<template>
	<div v-if="phase" class="activity" data-update-activity :data-phase="phase">
		<p class="activity__line" role="status">
			<SkySpinner :size="18" />
			<span>{{ t(`updates.phase.${phase}`) }}</span>
		</p>
		<template v-if="share !== null">
			<SkyProgress :value="share" :label="t('updates.phase.downloading')" />
			<p class="muted">
				{{
					t("updates.progress", {
						received: formatBytes(received ?? 0),
						size: formatBytes(size),
						percent: Math.floor(share * 100),
					})
				}}
			</p>
		</template>
	</div>
</template>

<style scoped>
.activity__line {
	display: flex;
	align-items: center;
	gap: 0.5rem;
}
</style>
