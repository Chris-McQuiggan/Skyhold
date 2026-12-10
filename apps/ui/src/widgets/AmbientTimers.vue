<script setup lang="ts">
/**
 * Timers in the ambient view (design 8.1). Finished timers first, then the rest soonest to
 * finish first. As many as fit (at most two) are rows with their own buttons, filling up as time
 * passes (TimerRow.vue); every other timer is a compact chip that opens its controls
 * (timersLayout.ts). A finished timer shows "Done" in its own place, pulsing, with Stop and
 * +1 min, so other timers stay visible. Stop all done ends every finished timer at once.
 */
import { SkyButton, SkyIcon } from "@skyhold/ui-kit";
import type { Timer } from "@skyhold/core";
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useDragScroll } from "../layout/dragScroll";
import { useTimerUi } from "../overlay/timerUi";
import { useSettings } from "../settings";
import { useNow } from "../time";
import { useTimerActions } from "../timerActions";
import { formatRemaining, remaining, useTimers } from "../timers";
import { useCoreState, useInvoke } from "../bridge/useCore";
import { fitStarters, fitTimers } from "./timersLayout";
import TimerRow from "./TimerRow.vue";
import {
	formatDuration,
	timerName,
	timerStarters,
	type Starter,
} from "./timerStarters";

const { t } = useI18n();
const settings = useSettings();
const now = useNow();
const timerUi = useTimerUi();
const actions = useTimerActions();
const { ordered } = useTimers();
const stripEl = ref<HTMLElement | null>(null);
const strip = useDragScroll(stripEl);
const startersEl = ref<HTMLElement | null>(null);
const startersStrip = useDragScroll(startersEl);
const hostEl = ref<HTMLElement | null>(null);
const size = ref({ width: 0, height: 0 });
watch(
	hostEl,
	(el, _old, onCleanup) => {
		if (!el) return;
		const measure = () => {
			size.value = { width: el.clientWidth, height: el.clientHeight };
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		onCleanup(() => observer.disconnect());
	},
	{ flush: "post" },
);
const invoke = useInvoke();
const recent = useCoreState<Starter[]>("timers.recent", []);
// With no timers, the element offers one-tap starts: recent timers first, then presets.
const starters = computed(() =>
	timerStarters(recent.value, settings.value.timerPresetsMin),
);
const startNow = (s: Starter) =>
	invoke("timer.start", {
		durationMs: s.durationMs,
		...(s.label ? { label: s.label } : {}),
	});
const doneCount = computed(
	() => ordered.value.filter((x) => x.state === "finished").length,
);
const fit = computed(() =>
	fitTimers(
		size.value.width,
		size.value.height,
		ordered.value.length,
		doneCount.value,
	),
);
const prominent = computed(() => ordered.value.slice(0, fit.value.prominent));
const others = computed(() => ordered.value.slice(fit.value.prominent));
const idleFit = computed(() =>
	fitStarters(size.value.width, size.value.height, starters.value.length + 1),
);
watch(others, () => nextTick(strip.update));
watch([starters, idleFit], () => nextTick(startersStrip.update));
const plusCount = (n: number) =>
	new Intl.NumberFormat(settings.value.locale, {
		signDisplay: "always",
	}).format(n);
const nameOf = (timer: Timer) => timerName(timer, settings.value.locale);
const left = (timer: Timer) =>
	formatRemaining(
		remaining(timer, now.value.epochMilliseconds),
		settings.value.locale,
	);
</script>

<template>
	<div ref="hostEl" class="timers-host">
		<div
			v-if="ordered.length === 0"
			class="timers timers--idle"
			:class="{ 'timers--strip': idleFit.stripRows > 0 }"
		>
			<span v-if="idleFit.title" class="idle__title">{{
				t("timers.startOne")
			}}</span>
			<div
				class="idle__body"
				:style="{ '--rows': Math.max(1, idleFit.stripRows) }"
			>
				<div
					ref="startersEl"
					class="idle__starters"
					:class="{
						'fade--before': startersStrip.moreBefore.value,
						'fade--after': startersStrip.moreAfter.value,
					}"
				>
					<button
						v-for="s in starters"
						:key="`${s.label ?? ''}|${s.durationMs}`"
						type="button"
						class="starter"
						data-starter
						@click.stop="startNow(s)"
					>
						<span v-if="s.label" class="starter__label">{{ s.label }}</span>
						<span class="starter__duration">{{
							formatDuration(s.durationMs, settings.locale)
						}}</span>
					</button>
				</div>
				<button
					type="button"
					class="starter starter--custom"
					@click.stop="timerUi.start({ custom: true })"
				>
					{{ t("timers.customShort") }}
				</button>
			</div>
		</div>
		<div v-else class="timers">
			<div
				class="timers__main"
				:class="{ 'timers__main--columns': fit.columns === 2 }"
			>
				<TimerRow
					v-for="timer in prominent"
					:key="timer.id"
					:timer="timer"
					:crowded="fit.rest === 'more'"
					@manage="timerUi.manage(timer.id)"
				>
					<button
						v-if="fit.rest === 'more'"
						type="button"
						class="chip"
						:class="{
							'chip--done': others.some((x) => x.state === 'finished'),
						}"
						data-timers-more
						:aria-label="t('timers.more', { count: others.length })"
						@click.stop="timerUi.list()"
					>
						{{ plusCount(others.length) }}
					</button>
				</TimerRow>
			</div>
			<div v-if="fit.rest === 'strip'" class="timers__footer">
				<SkyButton
					v-if="doneCount > 1"
					class="action action--stop-all"
					icon="stop"
					:label="t('timers.stopAllDoneCount', { count: doneCount })"
					@click.stop="actions.stopAllDone(ordered)"
				/>
				<div
					v-if="others.length"
					ref="stripEl"
					class="timers__others"
					:class="{
						'fade--before': strip.moreBefore.value,
						'fade--after': strip.moreAfter.value,
					}"
					role="list"
				>
					<button
						v-for="timer in others"
						:key="timer.id"
						type="button"
						role="listitem"
						class="chip"
						:class="{
							'chip--paused': timer.state === 'paused',
							'chip--done': timer.state === 'finished',
						}"
						:data-timer-id="timer.id"
						@click.stop="timerUi.manage(timer.id)"
					>
						<SkyIcon
							v-if="timer.state === 'paused'"
							name="pause"
							:size="20"
							role="img"
							:aria-label="t('timers.paused')"
						/>
						<span class="chip__label">{{ nameOf(timer) }}</span>
						<span class="chip__time">{{
							timer.state === "finished" ? t("timers.done") : left(timer)
						}}</span>
					</button>
				</div>
			</div>
		</div>
	</div>
</template>

<style scoped>
/* Sizes that decide what fits are repeated in timersLayout.ts: change both together. */
.timers-host {
	block-size: 100%;
	min-block-size: 0;
}
.timers {
	--control: color-mix(in srgb, var(--sky-text) 10%, transparent);
	display: flex;
	flex-direction: column;
	gap: 12px;
	block-size: 100%;
	box-sizing: border-box;
	padding: 8px 12px;
	border-radius: var(--sky-radius-l);
	background: var(--sky-surface);
	overflow: hidden;
}
.timers__main {
	flex: 1;
	min-block-size: 0;
	display: flex;
	flex-direction: column;
	justify-content: center;
	gap: 12px;
}
.timers__main--columns {
	flex-direction: row;
	align-items: center;
}
.timers__main--columns .timer {
	block-size: 100%;
}
/* Flat, tinted controls: no border or hard edge, and a press that gives slightly. */
.timers .action,
.chip,
.starter {
	border: 2px solid transparent;
	border-radius: 16px;
	background: var(--control);
	background-clip: border-box;
	box-shadow: none;
	color: inherit;
	touch-action: manipulation;
	transition:
		transform var(--sky-motion-fast) var(--sky-ease),
		background-color var(--sky-motion-fast) var(--sky-ease);
}
.timers .action {
	flex: none;
	padding-inline: var(--sky-space-2);
	font-size: var(--sky-text-small);
	font-weight: var(--sky-weight-bold);
}
.timers .action.sky-button--icon-only {
	padding-inline: 0;
}
.timers .action:active,
.chip:active,
.starter:active {
	transform: scale(0.95);
	box-shadow: none;
}
.chip:focus-visible,
.starter:focus-visible {
	outline: 4px solid var(--sky-focus);
	outline-offset: -4px;
}
.timers .action--stop-all {
	flex: 0 1 auto;
	min-inline-size: var(--sky-hit-min);
	background: var(--sky-danger);
	color: var(--sky-danger-text);
	line-height: 1.1;
	overflow: hidden;
}
.action--stop-all :deep(path) {
	fill: currentColor;
}
.timers__footer {
	flex: none;
	display: flex;
	align-items: center;
	gap: var(--sky-hit-gap);
	min-inline-size: 0;
}
/* The rest; swipe sideways when there are many. */
.timers__others {
	flex: 1 1 120px;
	min-inline-size: 120px;
	display: flex;
	gap: 12px;
	overflow-x: auto;
	scrollbar-width: none;
	touch-action: pan-x;
	cursor: grab;
}
/* A short fade at an edge with more beyond it, so most of the last chip stays readable. */
.fade--after {
	mask-image: linear-gradient(to right, #000 calc(100% - 40px), transparent);
}
.fade--before {
	mask-image: linear-gradient(to left, #000 calc(100% - 40px), transparent);
}
.fade--before.fade--after {
	mask-image: linear-gradient(
		to right,
		transparent,
		#000 40px,
		#000 calc(100% - 40px),
		transparent
	);
}
.chip {
	flex: none;
	display: flex;
	align-items: center;
	gap: var(--sky-space-1);
	box-sizing: border-box;
	min-block-size: var(--sky-hit-min);
	min-inline-size: var(--sky-hit-min);
	padding-inline: var(--sky-space-2);
	color: var(--sky-text);
	font: inherit;
	font-size: var(--sky-text-small);
	white-space: nowrap;
	cursor: pointer;
}
.chip--paused {
	opacity: 0.7;
}
.chip--done {
	background: var(--sky-shared);
	color: var(--sky-shared-text);
	animation: pulse var(--sky-pulse-period) ease-in-out infinite alternate;
}
.chip__label {
	max-inline-size: 10ch;
	overflow: hidden;
	white-space: nowrap;
	text-overflow: ellipsis;
}
.chip__time {
	font-weight: var(--sky-weight-bold);
	font-variant-numeric: tabular-nums;
	color: var(--sky-shared);
}
.timer--done .chip {
	color: inherit;
}
.chip--done .chip__time {
	color: inherit;
}
/* Idle: calm one-tap starters; no motion, nothing that competes with the clock. */
.timers--idle {
	justify-content: center;
}
.idle__title {
	font-size: var(--sky-text-small);
	font-weight: var(--sky-weight-medium);
	line-height: 24px;
	color: var(--sky-text-muted);
}
.idle__body {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
	gap: 12px;
	min-inline-size: 0;
}
.idle__starters {
	display: contents;
}
/* Too many for the slot: the starters swipe sideways, and Custom… stays in view. */
.timers--strip .idle__body {
	display: flex;
}
.timers--strip .idle__starters {
	flex: 1;
	min-inline-size: 0;
	display: grid;
	grid-template-rows: repeat(var(--rows), auto);
	grid-auto-flow: column;
	grid-auto-columns: max-content;
	gap: 12px;
	overflow-x: auto;
	scrollbar-width: none;
	touch-action: pan-x;
	cursor: grab;
}
.starter {
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	box-sizing: border-box;
	min-inline-size: 0;
	min-block-size: var(--sky-hit-min);
	padding: 4px var(--sky-space-1);
	color: var(--sky-text);
	font: inherit;
	line-height: 1.15;
	cursor: pointer;
}
.starter__label {
	max-inline-size: 100%;
	overflow: hidden;
	white-space: nowrap;
	text-overflow: ellipsis;
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
.timers--strip .starter {
	min-inline-size: 104px;
	padding-inline: var(--sky-space-2);
}
.timers--strip .starter__label {
	max-inline-size: 10ch;
}
.starter__duration {
	font-size: var(--sky-text-body);
	font-weight: var(--sky-weight-bold);
	white-space: nowrap;
	color: var(--sky-shared);
}
.starter--custom {
	flex: none;
	font-size: var(--sky-text-small);
	font-weight: var(--sky-weight-bold);
}
/* High contrast: tints are not enough, so every control gets its outline back. */
:root[data-contrast="high"] .timers .action,
:root[data-contrast="high"] .chip,
:root[data-contrast="high"] .starter {
	border-color: currentColor;
}
@keyframes pulse {
	from {
		filter: brightness(1);
	}
	to {
		filter: brightness(1.2);
	}
}
:root[data-motion="reduced"] .chip--done {
	animation: none;
	outline: 4px solid var(--sky-text);
	outline-offset: -4px;
}
</style>
