<script setup lang="ts">
import { computed } from "vue";
import { useSettings } from "../settings";
import { formatLongDate, formatTime, useNow } from "../time";

const now = useNow();
const settings = useSettings();
const time = computed(() =>
	formatTime(now.value, settings.value.locale, settings.value.timeZone),
);
const date = computed(() =>
	formatLongDate(now.value, settings.value.locale, settings.value.timeZone),
);
</script>

<template>
	<div class="clock">
		<time
			class="clock__time"
			:datetime="now.toString()"
			:style="{ '--chars': time.length }"
			>{{ time }}</time
		>
		<div class="clock__date">{{ date }}</div>
	</div>
</template>

<style scoped>
/* The time shrinks to fit a narrow or short slot rather than being cut off. */
.clock {
	display: flex;
	flex-direction: column;
	justify-content: center;
	box-sizing: border-box;
	block-size: 100%;
	padding-inline: var(--sky-space-3);
	overflow: hidden;
	color: var(--sky-text);
	container-type: size;
}
.clock__time {
	font-family: var(--sky-font-display);
	/* About 0.6em a character in the display face, tabular figures. */
	font-size: min(
		var(--sky-text-display),
		calc(92cqi / (var(--chars, 5) * 0.62)),
		60cqb
	);
	white-space: nowrap;
	font-weight: var(--sky-weight-bold);
	line-height: 1;
	font-variant-numeric: tabular-nums;
	letter-spacing: -0.03em;
}
.clock__date {
	margin-block-start: min(var(--sky-space-2), 4cqb);
	font-size: min(var(--sky-text-large), 9cqi, 16cqb);
}
</style>
