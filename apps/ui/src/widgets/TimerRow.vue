<script setup lang="ts">
/**
 * One timer with its own buttons, its background filling up as time passes: used by the ambient
 * timers element and the list of all timers. It adapts to the size it is given, which must be
 * at least 72 px high. Tapping the timer itself asks for all its controls (`manage`).
 */
import type { Timer } from "@skyhold/core";
import { SkyButton, SkyProgress } from "@skyhold/ui-kit";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { useSettings } from "../settings";
import { useNow } from "../time";
import { useTimerActions } from "../timerActions";
import { formatRemaining, progress, remaining } from "../timers";
import { timerName } from "./timerStarters";

const props = defineProps<{
	timer: Timer;
	/** The slot adds a button to the row, so a narrow one gives up +1 min. */
	crowded?: boolean;
}>();
const emit = defineEmits<{ manage: [] }>();
const { t } = useI18n();
const settings = useSettings();
const now = useNow();
const actions = useTimerActions();
const name = computed(() => timerName(props.timer, settings.value.locale));
const left = computed(() =>
	formatRemaining(
		remaining(props.timer, now.value.epochMilliseconds),
		settings.value.locale,
	),
);
function ago(endsAt: number | undefined): string {
	const minutes = Math.floor(
		(now.value.epochMilliseconds - (endsAt ?? 0)) / 60_000,
	);
	if (minutes < 1) return t("timers.finishedNow");
	return t("timers.finishedAgo", {
		ago: new Intl.RelativeTimeFormat(settings.value.locale, {
			numeric: "auto",
		}).format(-minutes, "minute"),
	});
}
</script>

<template>
	<div
		class="timer"
		:class="{
			'timer--paused': timer.state === 'paused',
			'timer--done': timer.state === 'finished',
			'timer--more': crowded,
		}"
		:data-timer-id="timer.id"
		:role="timer.state === 'finished' ? 'alert' : undefined"
	>
		<SkyProgress
			v-if="timer.state !== 'finished'"
			class="timer__fill"
			:value="progress(timer, now.epochMilliseconds)"
			:label="name"
		/>
		<div class="timer__row">
			<button type="button" class="timer__text" @click.stop="emit('manage')">
				<span class="timer__label">{{ name }}</span>
				<span class="timer__line">
					<template v-if="timer.state === 'finished'">
						<span class="timer__time">{{ t("timers.done") }}</span>
						<span class="timer__ago">{{ ago(timer.endsAt) }}</span>
					</template>
					<span v-else class="timer__time">{{ left }}</span>
				</span>
			</button>
			<template v-if="timer.state === 'finished'">
				<SkyButton
					class="action action--solid"
					:label="t('timers.stop')"
					@click.stop="actions.stop(timer)"
				/>
				<SkyButton
					v-if="actions.snoozes(timer)"
					class="action action--plus"
					:label="t('timers.snooze')"
					data-timer-snooze
					@click.stop="actions.snooze(timer)"
				/>
				<SkyButton
					v-else
					class="action action--plus"
					:label="t('timers.plusOne')"
					@click.stop="actions.plusOne(timer)"
				/>
			</template>
			<template v-else>
				<SkyButton
					class="action action--toggle"
					:icon="timer.state === 'paused' ? 'play' : 'pause'"
					icon-only
					:label="
						timer.state === 'paused' ? t('timers.resume') : t('timers.pause')
					"
					@click.stop="actions.togglePause(timer)"
				/>
				<SkyButton
					class="action action--cancel"
					icon="close"
					icon-only
					:label="t('timers.cancelTimer')"
					@click.stop="actions.stop(timer)"
				/>
			</template>
			<slot />
		</div>
	</div>
</template>

<style scoped>
/* A row grows into spare height, and its time grows with it (container queries below). */
.timer {
	--tint: color-mix(in srgb, var(--sky-shared) 22%, transparent);
	--control: color-mix(in srgb, var(--sky-text) 10%, transparent);
	container: timer / size;
	box-sizing: border-box;
	position: relative;
	flex: 1 1 72px;
	min-inline-size: 0;
	min-block-size: 72px;
	max-block-size: 160px;
	border-radius: var(--sky-radius-m);
	background: var(--sky-surface-muted);
	color: var(--sky-shared);
	overflow: hidden;
}
/* The row itself is the progress bar, so progress takes no height. */
.timer .timer__fill {
	position: absolute;
	inset: 0;
	block-size: 100%;
	border-radius: 0;
	background: none;
	color: var(--tint);
}
.timer__row {
	position: relative;
	display: flex;
	align-items: center;
	gap: var(--sky-hit-gap);
	block-size: 100%;
	box-sizing: border-box;
	padding: 4px;
	padding-inline-end: 12px;
}
/* Done: pulses at most once a second (design 4.4); steady with reduced motion. */
.timer--done {
	--control: color-mix(in srgb, var(--sky-shared-text) 14%, transparent);
	background: var(--sky-shared);
	color: var(--sky-shared-text);
	animation: pulse var(--sky-pulse-period) ease-in-out infinite alternate;
}
.timer__text {
	flex: 1;
	align-self: stretch;
	min-inline-size: 0;
	display: flex;
	flex-direction: column;
	justify-content: center;
	gap: 2px;
	padding: 0;
	padding-inline-start: 12px;
	border: 0;
	background: none;
	color: inherit;
	font: inherit;
	text-align: start;
	cursor: pointer;
}
.timer__label {
	font-size: var(--sky-text-small);
	font-weight: var(--sky-weight-medium);
	line-height: 1.2;
	color: var(--sky-text);
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}
.timer--done .timer__label {
	color: inherit;
}
.timer__line {
	display: flex;
	align-items: baseline;
	gap: var(--sky-space-1);
	min-inline-size: 0;
}
.timer__time {
	flex: none;
	font-size: var(--sky-text-large);
	font-weight: var(--sky-weight-bold);
	line-height: 1.1;
	font-variant-numeric: tabular-nums;
}
.timer__ago {
	min-inline-size: 0;
	font-size: var(--sky-text-small);
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}
.timer--paused .timer__time {
	opacity: 0.6;
}
.timer--paused .timer__fill {
	opacity: 0.5;
}
@container timer (min-height: 100px) {
	.timer__time {
		font-size: var(--sky-text-heading);
	}
}
@container timer (min-height: 136px) and (min-width: 460px) {
	.timer__time {
		font-size: var(--sky-text-title);
	}
	.timer__label {
		font-size: var(--sky-text-body);
	}
}
/* With height for three lines, how long ago goes under Done. */
@container timer (min-height: 112px) {
	.timer__line {
		flex-wrap: wrap;
		row-gap: 0;
	}
}
/* Flat, tinted controls: no border or hard edge, and a press that gives slightly. */
.timer .action {
	flex: none;
	padding-inline: var(--sky-space-2);
	border: 2px solid transparent;
	border-radius: 16px;
	background: var(--control);
	box-shadow: none;
	color: inherit;
	font-size: var(--sky-text-small);
	font-weight: var(--sky-weight-bold);
}
.timer .action.sky-button--icon-only {
	padding-inline: 0;
}
.timer .action:active {
	transform: scale(0.95);
	box-shadow: none;
}
.timer__text:focus-visible {
	outline: 4px solid var(--sky-focus);
	outline-offset: -4px;
}
.timer .action--toggle {
	background: var(--sky-shared);
	color: var(--sky-shared-text);
}
.action--toggle :deep(path) {
	fill: currentColor;
}
.timer .action--cancel {
	color: var(--sky-text);
}
.timer .action--solid {
	background: var(--sky-shared-text);
	color: var(--sky-shared);
}
/* Stop and +1 min are wide, so Done gives way before they do. */
@container timer (max-width: 459px) {
	.timer--done .timer__time {
		font-size: var(--sky-text-large);
	}
}
/* Too narrow for both buttons: tapping the timer itself still offers Cancel. */
@container timer (max-width: 379px) {
	.timer__row {
		gap: 12px;
	}
	.timer--done .timer__time {
		font-size: var(--sky-text-body);
	}
	.timer .action:not(.sky-button--icon-only) {
		padding-inline: 12px;
	}
	.timer .action--cancel,
	.timer--more .action--plus {
		display: none;
	}
	.timer .timer__ago {
		display: none;
	}
}

:root[data-contrast="high"] .timer .action {
	border-color: currentColor;
}
:root[data-contrast="high"] .timer {
	border: 2px solid var(--sky-border);
}
/* The outline is drawn inside the row, so it does not take the buttons' height. */
:root[data-contrast="high"] .timer__row {
	padding: 2px;
	padding-inline-end: 10px;
}
@keyframes pulse {
	from {
		filter: brightness(1);
	}
	to {
		filter: brightness(1.2);
	}
}
:root[data-motion="reduced"] .timer--done {
	animation: none;
	outline: 4px solid var(--sky-text);
	outline-offset: -4px;
}
</style>
