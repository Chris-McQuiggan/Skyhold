<script setup lang="ts">
/**
 * Track progress that can be dragged to a new position (design 4.6). While a finger is on it,
 * the bar follows the finger and the reported position is ignored; letting go seeks once. It
 * is a plain progress bar when the source cannot seek.
 */
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { clock } from "./usePlayers";

const props = defineProps<{
	position: number;
	duration: number;
	seekable: boolean;
	/** Show the times under the bar. */
	times?: boolean;
	compact?: boolean;
}>();
const emit = defineEmits<{ seek: [seconds: number] }>();
const { t } = useI18n();

const dragging = ref<number | null>(null);
const shown = computed(() =>
	Math.min(props.duration, Math.max(0, dragging.value ?? props.position)),
);
const fraction = computed(() =>
	props.duration > 0 ? shown.value / props.duration : 0,
);

let held = false;
// Let go, and moved somewhere else than where it was let go: show that at once.
watch(
	() => props.position,
	(to, from) => {
		if (!held && Math.abs(to - from) > 2) dragging.value = null;
	},
);

function input(event: Event) {
	held = true;
	dragging.value = Number((event.target as HTMLInputElement).value);
}
function change(event: Event) {
	const seconds = Number((event.target as HTMLInputElement).value);
	held = false;
	emit("seek", Math.round(seconds));
	// Keep the dragged position until the provider reports the new one.
	setTimeout(() => (dragging.value = null), 1500);
}
</script>

<template>
	<div class="seek" :class="{ 'seek--compact': compact }" @click.stop>
		<div class="seek__track">
			<span class="seek__fill" :style="{ inlineSize: `${fraction * 100}%` }" />
			<input
				v-if="seekable"
				class="seek__input"
				type="range"
				min="0"
				:max="Math.max(1, Math.floor(duration))"
				step="1"
				:value="Math.floor(shown)"
				:aria-label="t('widgets.media.position')"
				:aria-valuetext="`${clock(shown)} / ${clock(duration)}`"
				@input="input"
				@change="change"
				@pointerdown.stop
			/>
		</div>
		<small v-if="times" class="seek__times">
			<span>{{ clock(shown) }}</span>
			<span>{{ clock(duration) }}</span>
		</small>
	</div>
</template>

<style scoped>
.seek {
	display: flex;
	flex-direction: column;
	gap: 2px;
	min-inline-size: 0;
}
.seek__track {
	position: relative;
	display: flex;
	align-items: center;
	/* A tall touch area around a thin bar. */
	block-size: 40px;
}
.seek--compact .seek__track {
	block-size: 24px;
}
.seek__track::before {
	content: "";
	position: absolute;
	inset-inline: 0;
	block-size: 8px;
	border-radius: 4px;
	background: var(--sky-surface-muted);
	outline: 1px solid var(--sky-border);
}
.seek__fill {
	position: absolute;
	inset-inline-start: 0;
	block-size: 8px;
	border-radius: 4px;
	background: var(--sky-shared);
}
.seek__input {
	position: absolute;
	inset: 0;
	inline-size: 100%;
	margin: 0;
	background: transparent;
	appearance: none;
	cursor: pointer;
	touch-action: none;
}
.seek__input::-webkit-slider-runnable-track {
	block-size: 100%;
	background: transparent;
}
.seek__input::-webkit-slider-thumb {
	appearance: none;
	inline-size: 28px;
	block-size: 28px;
	margin-block-start: calc((40px - 28px) / 2);
	border: 3px solid var(--sky-surface);
	border-radius: 50%;
	background: var(--sky-shared);
}
.seek--compact .seek__input::-webkit-slider-thumb {
	inline-size: 20px;
	block-size: 20px;
	margin-block-start: calc((24px - 20px) / 2);
}
.seek__input:focus-visible {
	outline: 4px solid var(--sky-focus);
	outline-offset: 2px;
}
.seek__times {
	display: flex;
	justify-content: space-between;
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
	font-variant-numeric: tabular-nums;
}
</style>
