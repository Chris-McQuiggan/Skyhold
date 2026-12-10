<script setup lang="ts">
/** Compact status strip of the working layout (design 8.2): time, date and, later, weather. */
import { useSettings } from "../settings";
import { formatShortDate, formatTime, useNow } from "../time";

const now = useNow();
const settings = useSettings();
</script>

<template>
	<div class="status">
		<span class="status__time">
			{{ formatTime(now, settings.locale, settings.timeZone) }} ·
			{{ formatShortDate(now, settings.locale, settings.timeZone) }}
		</span>
	</div>
</template>

<style scoped>
.status {
	display: flex;
	align-items: center;
	block-size: 100%;
	padding-inline: var(--sky-space-1);
	font-size: var(--sky-text-large);
	color: var(--sky-text);
}
.status__time {
	font-weight: var(--sky-weight-bold);
	font-variant-numeric: tabular-nums;
}
</style>
