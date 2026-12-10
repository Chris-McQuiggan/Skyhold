<script setup lang="ts">
/** Settings › Media: how far a skip goes in a book or an episode (ADR-030). */
import { SKIP_LENGTHS } from "@skyhold/core";
import { SkyChoice } from "@skyhold/ui-kit";
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useInvoke } from "../bridge/useCore";
import { useSettings } from "../settings";

const { t } = useI18n();
const invoke = useInvoke();
const settings = useSettings();
const failed = ref(false);
const options = computed(() =>
	SKIP_LENGTHS.map((n) => ({
		id: String(n),
		label: t("settings.media.seconds", { n }),
	})),
);
const length = (key: "skipBackSec" | "skipForwardSec") =>
	computed({
		get: () => String(settings.value[key]),
		set: async (v: string) => {
			const r = await invoke("settings.update", { [key]: Number(v) });
			failed.value = r.status !== "ok";
		},
	});
const back = length("skipBackSec");
const forward = length("skipForwardSec");
</script>

<template>
	<div class="media">
		<span class="media__note">{{ t("settings.media.why") }}</span>
		<div data-settings="skip-back">
			<span class="media__note">{{ t("settings.media.back") }}</span>
			<SkyChoice
				v-model="back"
				:label="t('settings.media.back')"
				:options="options"
			/>
		</div>
		<div data-settings="skip-forward">
			<span class="media__note">{{ t("settings.media.forward") }}</span>
			<SkyChoice
				v-model="forward"
				:label="t('settings.media.forward')"
				:options="options"
			/>
		</div>
		<small v-if="failed" role="alert">{{ t("setup.failed") }}</small>
	</div>
</template>

<style scoped>
.media {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
}
.media__note {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
</style>
