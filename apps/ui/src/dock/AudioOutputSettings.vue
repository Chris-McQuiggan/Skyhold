<script setup lang="ts">
/**
 * Settings › General › Sound output (design 7.2, ADR-036): every level that affects a sound in
 * one list, Master first, then Media, Alarms and Notifications, and which output is playing. Where the
 * hub is a voice satellite (ADR-048), its voice and its microphone are here too. Every volume but
 * Media needs the settings PIN when one is set; the microphone does not. A
 * level asked for stays shown while its change waits, for example for the PIN, and goes back only
 * if the change is refused. The admin remote chooses the output and tunes the media sound
 * (design 4.5).
 */
import {
	DEFAULT_CATEGORY_VOLUMES,
	SOUND_CATEGORIES,
	type AudioOutputState,
	type SoundCategory,
} from "@skyhold/core";
import { SkySlider, SkyToggle } from "@skyhold/ui-kit";
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../bridge/useCore";
import { useSatellite } from "../widgets/assistant/useAssistant";

/** The volumes to show; the setup wizard asks for Master and Alarms only (ADR-036). */
const props = defineProps<{ only?: Array<"master" | SoundCategory> }>();
const shows = (v: "master" | SoundCategory) =>
	!props.only || props.only.includes(v);
const { satellite, setMicrophone } = useSatellite();
const categories = computed(() =>
	SOUND_CATEGORIES.filter(shows).filter(
		(c) => c !== "assistant" || satellite.value,
	),
);
const { t } = useI18n();
const invoke = useInvoke();
const audio = useCoreState<AudioOutputState>("settings.audio", {
	sinks: [],
	chosen: null,
	volume: null,
	missing: false,
	failed: false,
	volumeFailed: false,
	volumes: DEFAULT_CATEGORY_VOLUMES,
});
const volumeRefused = ref(false);
/** Levels asked for whose change has not finished, with the request that asked. */
const pending = ref<Partial<Record<"master" | SoundCategory, number>>>({});
let requests = 0;
const latest: Partial<Record<"master" | SoundCategory, number>> = {};
const current = computed(() => audio.value.sinks.find((s) => s.isDefault));
onMounted(() => void invoke("audio.refresh", {}));

async function setVolume(category: "master" | SoundCategory, level: number) {
	const request = ++requests;
	latest[category] = request;
	pending.value = { ...pending.value, [category]: level };
	try {
		const result = await invoke("audio.volume", { level, category });
		volumeRefused.value = result.status !== "ok";
	} finally {
		if (latest[category] === request) {
			const { [category]: _done, ...rest } = pending.value;
			pending.value = rest;
		}
	}
}
</script>

<template>
	<div class="output" data-settings="audio-output">
		<span class="output__note">{{ t("settings.audioOutput.title") }}</span>
		<SkySlider
			v-if="audio.volume !== null && shows('master')"
			:value="pending.master ?? audio.volume"
			:label="t('settings.audioOutput.volume')"
			:format="(value) => t('settings.audioOutput.percent', { value })"
			data-volume="master"
			@change="(level) => setVolume('master', level)"
		/>
		<SkySlider
			v-for="category in categories"
			:key="category"
			:value="pending[category] ?? audio.volumes?.[category] ?? 100"
			:label="t(`settings.audioOutput.${category}`)"
			:format="(value) => t('settings.audioOutput.percent', { value })"
			:data-volume="category"
			@change="(level) => setVolume(category, level)"
		/>
		<small v-if="!only" class="output__note">{{
			t("settings.audioOutput.categoriesHint")
		}}</small>
		<SkyToggle
			v-if="satellite && !only"
			:model-value="satellite.microphone"
			:label="t('settings.audioOutput.microphone')"
			data-satellite-microphone
			@update:model-value="setMicrophone"
		/>
		<small v-if="volumeRefused" class="output__note" role="alert">{{
			t("settings.audioOutput.volumeRefused")
		}}</small>
		<small v-if="audio.volumeFailed" class="output__note" role="status">{{
			t("settings.audioOutput.volumeFailed")
		}}</small>
		<small v-if="audio.failed" class="output__note">{{
			t("settings.audioOutput.failed")
		}}</small>
		<small v-else-if="audio.missing" class="output__note">{{
			t("settings.audioOutput.missing")
		}}</small>
		<small v-else-if="current" class="output__note">{{
			t("settings.audioOutput.current", { name: current.name })
		}}</small>
	</div>
</template>

<style scoped>
.output {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
}
.output__note {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
</style>
