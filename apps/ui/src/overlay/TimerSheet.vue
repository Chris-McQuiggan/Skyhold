<script setup lang="ts">
/**
 * Timers (design 4.5), in the shared zone directly above the dock.
 * - Start: preset chips start a timer in one tap, so starting takes two taps from the dock.
 *   Custom opens a number pad that reads like a microwave: "130" is 1 minute 30 seconds.
 * - List (from +n): every timer as a row like the timers element's, with its own buttons.
 * - Manage (a timer chosen in the dock): pause or resume, add a minute, or cancel it.
 */
import type { Timer } from "@skyhold/core";
import { SkyButton, SkyScrollArea } from "@skyhold/ui-kit";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../bridge/useCore";
import { useSettings } from "../settings";
import { useNow } from "../time";
import { useTimerActions } from "../timerActions";
import { formatRemaining, remaining, useTimers } from "../timers";
import TimerRow from "../widgets/TimerRow.vue";
import { timerName } from "../widgets/timerStarters";
import { formatEntry, MAX_DIGITS, parseEntry } from "./timerEntry";

const props = defineProps<{
	open: boolean;
	bottomPx: number;
	timerId?: string | null;
	/** Show every timer, soonest to finish first, each with its own buttons; tapping one opens all its controls. */
	list?: boolean;
	/** Open straight on the number pad. */
	startOnPad?: boolean;
}>();
const emit = defineEmits<{ close: []; manage: [timerId: string] }>();
const { t, n } = useI18n();
const invoke = useInvoke();
const settings = useSettings();
const now = useNow();
const items = useCoreState<Record<string, Timer>>("timers.items", {});
const custom = ref<string | null>(null);
const actions = useTimerActions();
const { ordered: active } = useTimers();
const managed = computed(() =>
	props.timerId ? (items.value[props.timerId] ?? null) : null,
);
const entryMs = computed(() => parseEntry(custom.value ?? "").ms);

watch(
	() => props.open,
	(open) => (custom.value = open && props.startOnPad ? "" : null),
	{ immediate: true },
);
// A timer that is dismissed or cancelled elsewhere closes its panel.
watch(managed, (timer) => {
	if (props.open && props.timerId && !timer) emit("close");
});

async function start(durationMs: number) {
	if (durationMs < 1000) return;
	emit("close");
	await invoke("timer.start", { durationMs });
}
function digit(d: string) {
	const next = `${custom.value ?? ""}${d}`.replace(/^0+/, "");
	if (next.length <= MAX_DIGITS) custom.value = next;
}
async function stop(timer: Timer) {
	emit("close");
	await actions.stop(timer);
}
</script>

<template>
	<div
		v-if="open"
		class="sheet-scrim"
		data-covers-web
		@click.self="emit('close')"
	>
		<section
			class="sheet"
			role="dialog"
			:aria-label="
				managed
					? timerName(managed, settings.locale)
					: list
						? t('timers.all')
						: t('timers.quickStart')
			"
			:style="{ insetBlockEnd: `${bottomPx}px` }"
		>
			<template v-if="list && !managed">
				<h2 class="sheet__title">{{ t("timers.all") }}</h2>
				<p v-if="active.length === 0" class="sheet__none">
					{{ t("timers.none") }}
				</p>
				<SkyScrollArea v-else class="sheet__scroll">
					<ul class="sheet__list">
						<li v-for="timer in active" :key="timer.id">
							<TimerRow
								class="sheet__item"
								:timer="timer"
								@manage="emit('manage', timer.id)"
							/>
						</li>
					</ul>
				</SkyScrollArea>
			</template>
			<template v-else-if="managed">
				<h2 class="sheet__title">
					{{ timerName(managed, settings.locale) }}
				</h2>
				<output class="sheet__value">{{
					managed.state === "finished"
						? t("timers.done")
						: formatRemaining(
								remaining(managed, now.epochMilliseconds),
								settings.locale,
							)
				}}</output>
				<div class="sheet__row">
					<SkyButton
						class="sheet__solid-icon"
						size="large"
						:icon="managed.state === 'paused' ? 'play' : 'pause'"
						:label="
							managed.state === 'paused'
								? t('timers.resume')
								: t('timers.pause')
						"
						:disabled="managed.state === 'finished'"
						@click="
							invoke(
								managed.state === 'paused' ? 'timer.resume' : 'timer.pause',
								{ timerId: managed.id },
							)
						"
					/>
					<SkyButton
						v-if="actions.snoozes(managed)"
						size="large"
						:label="t('timers.snooze')"
						data-timer-snooze
						@click="actions.snooze(managed)"
					/>
					<SkyButton
						v-else
						size="large"
						:label="t('timers.plusMinute')"
						@click="actions.plusOne(managed)"
					/>
					<SkyButton
						class="sheet__solid-icon"
						size="large"
						variant="danger"
						:icon="managed.state === 'finished' ? 'stop' : 'close'"
						:label="
							managed.state === 'finished'
								? t('timers.stop')
								: t('timers.cancelTimer')
						"
						@click="stop(managed)"
					/>
				</div>
			</template>
			<template v-else>
				<h2 class="sheet__title">{{ t("timers.quickStart") }}</h2>
				<div v-if="custom === null" class="sheet__chips">
					<SkyButton
						v-for="minutes in settings.timerPresetsMin"
						:key="minutes"
						size="large"
						variant="shared"
						:label="t('timers.preset', { minutes: n(minutes) })"
						@click="start(minutes * 60_000)"
					/>
					<SkyButton
						size="large"
						:label="t('timers.custom')"
						@click="custom = ''"
					/>
				</div>
				<div v-else class="sheet__pad">
					<output class="sheet__value" :aria-label="t('timers.entry')">{{
						formatEntry(custom)
					}}</output>
					<div class="sheet__keys">
						<SkyButton
							v-for="d in ['1', '2', '3', '4', '5', '6', '7', '8', '9']"
							:key="d"
							size="large"
							:label="d"
							@click="digit(d)"
						/>
						<SkyButton
							size="large"
							:label="t('timers.clear')"
							@click="custom = ''"
						/>
						<SkyButton size="large" label="0" @click="digit('0')" />
						<SkyButton
							size="large"
							variant="shared"
							:label="t('timers.start')"
							:disabled="entryMs < 1000 || entryMs > 86_400_000"
							@click="start(entryMs)"
						/>
					</div>
				</div>
			</template>
			<SkyButton
				class="sheet__cancel"
				:class="{ 'sheet__cancel--flat': list && !managed }"
				:label="t('timers.close')"
				@click="emit('close')"
			/>
		</section>
	</div>
</template>

<style scoped>
.sheet-scrim {
	position: absolute;
	inset: 0;
	z-index: 38;
	background: var(--sky-scrim);
}
.sheet {
	position: absolute;
	inset-inline: var(--sky-space-3);
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
	margin-block-end: var(--sky-space-2);
	padding: var(--sky-space-3);
	border-radius: var(--sky-radius-l);
	background: var(--sky-surface);
	color: var(--sky-text);
	box-shadow: var(--sky-elevation-2);
}
.sheet__title {
	margin: 0;
	font-size: var(--sky-text-large);
}
.sheet__chips,
.sheet__keys,
.sheet__row {
	display: grid;
	grid-template-columns: repeat(3, 1fr);
	gap: var(--sky-hit-gap);
}
.sheet__value {
	font-size: var(--sky-text-title);
	font-weight: var(--sky-weight-bold);
	font-variant-numeric: tabular-nums;
	color: var(--sky-shared);
}
/* Media symbols read as outlines of nothing in particular unless filled. */
.sheet__solid-icon :deep(path) {
	fill: currentColor;
}
.sheet__scroll {
	max-block-size: 900px;
}
.sheet__list {
	display: flex;
	flex-direction: column;
	gap: var(--sky-hit-gap);
	margin: 0;
	padding: 0;
	list-style: none;
}
.sheet__item {
	block-size: 80px;
}
.sheet__none {
	margin: 0;
	font-size: var(--sky-text-body);
	color: var(--sky-text-muted);
}
.sheet__cancel {
	align-self: flex-end;
}
/* Matches the rows' flat buttons. */
.sheet .sheet__cancel--flat {
	border: 2px solid transparent;
	border-radius: 16px;
	background: color-mix(in srgb, var(--sky-text) 10%, transparent);
	box-shadow: none;
}
.sheet .sheet__cancel--flat:active {
	transform: scale(0.95);
	box-shadow: none;
}
:root[data-contrast="high"] .sheet .sheet__cancel--flat {
	border-color: currentColor;
}
</style>
