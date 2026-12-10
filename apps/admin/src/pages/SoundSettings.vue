<script setup lang="ts">
/**
 * The hub's sound (design 4.5): the most a cast may set, the boost and its limiter, and the
 * output device. The panel keeps only the master volume.
 */
import { computed, onMounted } from "vue";
import { useI18n } from "vue-i18n";
import type { AudioProcessing } from "@skyhold/core";
import { op } from "../api";
import { useAction, useOp } from "../use";

const SOUND_DEFAULTS: AudioProcessing = {
	castMaxVolume: 80,
	gainDb: 9,
	limiter: {
		enabled: true,
		thresholdDb: -3,
		kneeDb: 0,
		ratio: 20,
		attackMs: 3,
		releaseMs: 250,
	},
};
/** Each limiter field's range and step, as the core accepts them. */
const LIMITER_FIELDS = [
	{ key: "thresholdDb", min: -30, max: 0, step: 0.5 },
	{ key: "kneeDb", min: 0, max: 40, step: 1 },
	{ key: "ratio", min: 1, max: 20, step: 0.5 },
	{ key: "attackMs", min: 0, max: 1000, step: 1 },
	{ key: "releaseMs", min: 10, max: 1000, step: 10 },
] as const;

const sound = defineModel<AudioProcessing>("sound", { required: true });
/** How long a remote's audio may wait to resume, in minutes; absent on a hub without it. */
const remoteResumeMin = defineModel<number | undefined>("remoteResumeMin");
const { t } = useI18n();

/** The output device: chosen here and applied at once, not saved with the form. */
const output = useOp("audio.read");
const outputAction = useAction();
onMounted(() => void output.load());
async function chooseOutput(event: Event) {
	const value = (event.target as HTMLSelectElement).value;
	const id = value === "" ? null : value;
	const r = await outputAction.run(
		() => op("audio.select", { id }),
		() => t("config.sound.outputSaved"),
	);
	if (r) output.data.value = r;
	else await output.load();
}
const playingOn = computed(
	() => output.data.value?.sinks?.find((s) => s.isDefault)?.name,
);
function resetSound() {
	sound.value = structuredClone(SOUND_DEFAULTS);
}
</script>

<template>
	<p class="muted">{{ t("config.sound.intro") }}</p>
	<label>
		<span>{{ t("config.sound.castMaxVolume") }}</span>
		<input
			v-model.number="sound.castMaxVolume"
			type="number"
			min="0"
			max="100"
			step="1"
			data-cast-max
		/>
	</label>
	<p class="muted">{{ t("config.sound.castMaxHint") }}</p>
	<template v-if="remoteResumeMin !== undefined">
		<label>
			<span>{{ t("config.sound.remoteResumeMin") }}</span>
			<input
				v-model.number="remoteResumeMin"
				type="number"
				min="15"
				max="120"
				step="5"
				data-remote-resume
			/>
		</label>
		<p class="muted">{{ t("config.sound.remoteResumeHint") }}</p>
	</template>
	<label>
		<span>{{ t("config.sound.gainDb") }}</span>
		<input
			v-model.number="sound.gainDb"
			type="range"
			min="0"
			max="24"
			step="0.5"
		/>
		<output>{{ t("config.sound.db", { value: sound.gainDb }) }}</output>
	</label>
	<label
		><input v-model="sound.limiter.enabled" type="checkbox" />
		{{ t("config.sound.limiter") }}</label
	>
	<p v-if="!sound.limiter.enabled && sound.gainDb > 0" class="error">
		{{ t("config.sound.clipping") }}
	</p>
	<template v-if="sound.limiter.enabled">
		<label v-for="f in LIMITER_FIELDS" :key="f.key">
			<span>{{ t(`config.sound.${f.key}`) }}</span>
			<input
				v-model.number="sound.limiter[f.key]"
				type="number"
				:min="f.min"
				:max="f.max"
				:step="f.step"
			/>
		</label>
		<p class="muted">{{ t("config.sound.limiterHint") }}</p>
	</template>
	<button type="button" @click="resetSound">
		{{ t("config.sound.reset") }}
	</button>
	<p class="muted">{{ t("config.displaySeparate") }}</p>

	<h3>{{ t("config.sound.output") }}</h3>
	<template v-if="output.data.value">
		<label>
			<span>{{ t("config.sound.outputDevice") }}</span>
			<select
				:value="output.data.value.chosen ?? ''"
				:disabled="outputAction.busy.value"
				data-audio-output
				@change="chooseOutput"
			>
				<option value="">{{ t("config.sound.automatic") }}</option>
				<option v-for="s in output.data.value.sinks" :key="s.id" :value="s.id">
					{{ s.name }}
				</option>
			</select>
		</label>
		<p v-if="output.data.value.failed" class="error">
			{{ t("config.sound.outputFailed") }}
		</p>
		<p v-else-if="output.data.value.missing" class="error">
			{{ t("config.sound.outputMissing") }}
		</p>
		<p v-else-if="playingOn" class="muted">
			{{ t("config.sound.playingOn", { name: playingOn }) }}
		</p>
	</template>
	<p v-else-if="output.error.value" class="error">
		{{ output.error.value }}
	</p>
	<p v-if="outputAction.error.value" class="error">
		{{ outputAction.error.value }}
	</p>
	<p v-if="outputAction.result.value" class="ok">
		{{ outputAction.result.value }}
	</p>
	<p class="muted">{{ t("config.sound.outputHint") }}</p>
</template>

<style scoped>
h3 {
	font-size: 1rem;
	margin-block: 0.5rem 0.25rem;
}
</style>
