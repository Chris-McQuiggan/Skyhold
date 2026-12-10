<script setup lang="ts">
/**
 * Running and finished timers in the dock (design 4.3): the two soonest, then one "+n" chip that
 * lists them all, and Stop all done when more than one has finished. Shown in the dock's second
 * row when the layout does not show timers within reach, including while editing, where the
 * layout shows placeholders instead of live timers (ADR-024).
 */
import type { Timer } from "@skyhold/core";
import { SkyIcon, SkyProgress } from "@skyhold/ui-kit";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { useSettings } from "../settings";
import { useNow } from "../time";
import { useTimerActions } from "../timerActions";
import { formatRemaining, progress, remaining } from "../timers";

const props = defineProps<{ timers: Timer[] }>();
const emit = defineEmits<{ manageTimer: [timerId: string]; timerList: [] }>();
const { t } = useI18n();
const settings = useSettings();
const now = useNow();
const actions = useTimerActions();
const dockTimers = computed(() => props.timers.slice(0, 2));
const moreTimers = computed(() =>
	Math.max(0, props.timers.length - dockTimers.value.length),
);
const doneTimers = computed(
	() => props.timers.filter((x) => x.state === "finished").length,
);
</script>

<template>
	<button
		v-for="timer in dockTimers"
		:key="timer.id"
		type="button"
		class="dock__timer"
		:class="{
			'dock__timer--paused': timer.state === 'paused',
			'dock__timer--done': timer.state === 'finished',
		}"
		:data-timer-id="timer.id"
		@click="emit('manageTimer', timer.id)"
	>
		<SkyProgress
			v-if="timer.state !== 'finished'"
			class="dock__timer-fill"
			:value="progress(timer, now.epochMilliseconds)"
			:label="timer.label ?? t('timers.untitled')"
		/>
		<SkyIcon
			v-if="timer.state === 'paused'"
			name="pause"
			:size="24"
			role="img"
			:aria-label="t('timers.paused')"
		/>
		<span>{{ timer.label ?? t("timers.untitled") }}</span>
		<span class="dock__timer-time">{{
			timer.state === "finished"
				? t("timers.done")
				: formatRemaining(
						remaining(timer, now.epochMilliseconds),
						settings.locale,
					)
		}}</span>
	</button>
	<button
		v-if="moreTimers"
		type="button"
		class="dock__timer dock__timer--more"
		data-dock="timer-list"
		@click="emit('timerList')"
	>
		{{ t("timers.more", { count: moreTimers }) }}
	</button>
	<button
		v-if="doneTimers > 1"
		type="button"
		class="dock__timer dock__timer--stop-all"
		data-dock="stop-all-done"
		@click="actions.stopAllDone(timers)"
	>
		<SkyIcon name="stop" :size="24" />
		{{ t("timers.stopAllDone") }}
	</button>
</template>

<style scoped>
.dock__timer {
	position: relative;
	isolation: isolate;
	display: flex;
	align-items: center;
	justify-content: center;
	gap: var(--sky-space-2);
	padding-inline: var(--sky-space-3);
	border: 0;
	border-radius: var(--sky-radius-m);
	background: var(--sky-dock-item);
	color: var(--sky-shared);
	font: inherit;
	font-size: var(--sky-text-body);
	font-weight: var(--sky-weight-bold);
	cursor: pointer;
}
/* The dock is dark in every theme; the light theme's orange is too dark to read on it. */
:root:not([data-theme="dark"])
	.dock__timer:not(
		.dock__timer--done,
		.dock__timer--more,
		.dock__timer--stop-all
	) {
	color: color-mix(in srgb, var(--sky-shared) 45%, white);
}
/* The button fills up as time passes, behind its text, like the timers element's rows. */
.dock__timer .dock__timer-fill {
	position: absolute;
	inset: 0;
	z-index: -1;
	block-size: 100%;
	border-radius: inherit;
	background: none;
	color: color-mix(in srgb, var(--sky-shared) 22%, transparent);
}
.dock__timer--done {
	background: var(--sky-shared);
	color: var(--sky-shared-text);
	animation: pulse var(--sky-pulse-period) ease-in-out infinite alternate;
}
.dock__timer--stop-all {
	background: var(--sky-danger);
	color: var(--sky-danger-text);
}
.dock__timer--stop-all :deep(path) {
	fill: currentColor;
}
@keyframes pulse {
	from {
		filter: brightness(1);
	}
	to {
		filter: brightness(1.2);
	}
}
:root[data-motion="reduced"] .dock__timer--done {
	animation: none;
	outline: 4px solid var(--sky-dock-text);
	outline-offset: -4px;
}
.dock__timer--more {
	color: var(--sky-dock-text);
}
.dock__timer--paused {
	opacity: 0.6;
}
.dock__timer-time {
	font-variant-numeric: tabular-nums;
}
</style>
