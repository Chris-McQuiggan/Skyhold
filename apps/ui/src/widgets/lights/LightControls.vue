<script setup lang="ts">
/** The sliders a light, or a room's lights together, support. */
import { SkySlider } from "@skyhold/ui-kit";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { cssColor, type Adjustable, type Change } from "./adjust";

const props = defineProps<{
	state: Adjustable;
	disabled?: boolean;
	/** Warmth and colour as well as brightness. */
	colors?: boolean;
}>();
const emit = defineEmits<{ change: [change: Change] }>();
const { t, locale } = useI18n();

const percent = (v: number) =>
	new Intl.NumberFormat(locale.value, { style: "percent" }).format(v / 100);
const number = (v: number) => new Intl.NumberFormat(locale.value).format(v);
/** Where the warmth slider rests while the light shows no white temperature. */
const middle = computed(() => {
	const k = props.state.temperature;
	return k ? Math.round((k.min + k.max) / 2) : 0;
});
const kelvin = (v: number) =>
	props.state.temperature?.value == null && v === middle.value
		? "–"
		: t("widgets.light.kelvin", { value: number(v) });
const degrees = (v: number) => t("widgets.light.hue", { value: number(v) });

const hue = computed(() => Math.round(props.state.shade?.hue ?? 0));
const saturation = computed(() =>
	Math.round(props.state.shade?.saturation ?? 0),
);
const HUES = [0, 60, 120, 180, 240, 300, 360].map((h) => cssColor(h, 100));
const WARM_TO_COOL = ["#ffa95c", "#ffe3c4", "#ffffff", "#cfe2ff"];
const strength = computed(() => ["#ffffff", cssColor(hue.value, 100)]);
</script>

<template>
	<div class="controls">
		<SkySlider
			v-if="state.dimmable"
			:label="t('widgets.light.brightness')"
			:value="state.brightness"
			:format="percent"
			:color="state.tint ?? undefined"
			:disabled="disabled"
			@change="emit('change', { brightness: $event })"
		/>
		<template v-if="colors">
			<SkySlider
				v-if="state.temperature"
				:label="t('widgets.light.warmth')"
				:value="state.temperature.value ?? middle"
				:min="state.temperature.min"
				:max="state.temperature.max"
				:format="kelvin"
				:stops="WARM_TO_COOL"
				:disabled="disabled"
				@change="emit('change', { temperature: $event })"
			/>
			<template v-if="state.color">
				<!-- A hue on a white light would show nothing, so it starts at full strength. -->
				<SkySlider
					:label="t('widgets.light.color')"
					:value="hue"
					:max="360"
					:format="degrees"
					:stops="HUES"
					:disabled="disabled"
					@change="
						emit('change', {
							hue: $event,
							saturation: saturation < 20 ? 100 : saturation,
						})
					"
				/>
				<SkySlider
					:label="t('widgets.light.intensity')"
					:value="saturation"
					:format="percent"
					:stops="strength"
					:disabled="disabled"
					@change="emit('change', { hue, saturation: $event })"
				/>
			</template>
		</template>
	</div>
</template>

<style scoped>
.controls {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
}
</style>
