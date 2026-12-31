<script setup lang="ts">
/**
 * Weather element (design 8.1): current conditions, today's high and low, the next hours.
 * As it gets shorter the next hours give way first, then the temperature shrinks, then the high
 * and low and the condition give way, so what remains is never cut off and nothing grows as
 * the element shrinks. A short element with width to spare keeps the next hours, beside the
 * current conditions. The hours show as many as fit the width.
 *
 * With a daily forecast there is a second page, the coming days, as many as fit: swipe sideways
 * (the pages go round, with no ends) or press the dots. It goes back to the page chosen in the
 * element's settings (ADR-025) when it has not been touched for a while. Pages are numbered
 * without wrapping (`position`), as in the Lists carousel, so every turn moves the same way.
 */
import { SkyIcon } from "@skyhold/ui-kit";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { formatAge, useCapability, WEATHER_ICON } from "../capabilities";
import { useSettings } from "../settings";
import { formatTime, useNow } from "../time";
import ElementPlaceholder from "./ElementPlaceholder.vue";
import { useWidget } from "./context";
import { useSwipe } from "./useSwipe";

const { t, n } = useI18n();
const { options } = useWidget();
const settings = useSettings();
const now = useNow();
const current = useCapability("weather.current");
const forecast = useCapability("weather.forecast");
/** The most hours shown; a narrower element shows those that fit. */
const MAX_HOURS = 12;
const percent = (p: number) => n(p / 100, { style: "percent" });
const deg = (c: number) => `${n(Math.round(c))}°`;
/** The start of the minute: the hours are worked out again each minute, not every second. */
const minuteMs = computed(
	() => Math.floor(now.value.epochMilliseconds / 60_000) * 60_000,
);
const hours = computed(() =>
	(forecast.data.value?.hourly ?? [])
		.filter(
			(h) => Temporal.Instant.from(h.time).epochMilliseconds > minuteMs.value,
		)
		.slice(0, MAX_HOURS)
		.map((h) => ({
			...h,
			label: formatTime(
				Temporal.Instant.from(h.time),
				settings.value.locale,
				settings.value.timeZone,
			),
		})),
);
/** The longest hour label, which sets how many hours fit. */
const labelChars = computed(() =>
	Math.max(5, ...hours.value.map((h) => h.label.length)),
);

// ---- The next days ---------------------------------------------------------------------------
/** The most days shown; a smaller element shows those that fit. */
const MAX_DAYS = 14;
/** The local day a forecast entry is for; providers give an instant, or only a date. */
function dayOf(time: string, timeZone: string): Temporal.PlainDate | null {
	try {
		return Temporal.Instant.from(time)
			.toZonedDateTimeISO(timeZone)
			.toPlainDate();
	} catch {
		try {
			return Temporal.PlainDate.from(time);
		} catch {
			return null;
		}
	}
}
// A string, so the days are worked out again when the date changes rather than every second.
const today = computed(() =>
	now.value
		.toZonedDateTimeISO(settings.value.timeZone)
		.toPlainDate()
		.toString(),
);
const days = computed(() =>
	(forecast.data.value?.daily ?? [])
		.flatMap((entry) => {
			const date = dayOf(entry.time, settings.value.timeZone);
			return date && Temporal.PlainDate.compare(date, today.value) >= 0
				? [{ ...entry, date }]
				: [];
		})
		.slice(0, MAX_DAYS)
		.map((d) => ({
			...d,
			label:
				d.date.toString() === today.value
					? t("data.today")
					: d.date.toLocaleString(settings.value.locale, { weekday: "short" }),
		})),
);

/** Today's high and low: the provider's own, or those of the day that the forecast has for today. */
const range = computed(() => {
	const { high, low } = current.data.value ?? {};
	if (high !== undefined && low !== undefined) return { high, low };
	const day = days.value.find((d) => d.date.toString() === today.value);
	return day?.low === undefined
		? null
		: { high: day.temperature, low: day.low };
});

// ---- Turning pages ---------------------------------------------------------------------------
/** Back to the default page after this long without a touch. */
const RETURN_MS = 3 * 60_000;
const hasDays = computed(() => days.value.length > 0);
/** The default page: 0 is the weather now, 1 the coming days. */
const home = computed(() => (options.value.defaultPage === "days" ? 1 : 0));
/** The element's settings may keep it to its default page. */
const turns = computed(
	() => hasDays.value && options.value.turnPages !== false,
);
const position = ref<number>(home.value);
const pageAt = (at: number): 0 | 1 =>
	hasDays.value && Math.abs(at % 2) === 1 ? 1 : 0;
const page = computed(() => pageAt(position.value));
const pages = computed(() =>
	(turns.value ? [-1, 0, 1] : [0]).map((by) => ({
		at: position.value + by,
		by,
		kind: pageAt(position.value + by),
	})),
);
let returnTimer: ReturnType<typeof setTimeout> | undefined;
function touched() {
	clearTimeout(returnTimer);
	if (page.value !== home.value) returnTimer = setTimeout(flip, RETURN_MS);
}
function turn(by: 1 | -1) {
	position.value += by;
	touched();
}
const flip = () => turn(page.value === 0 ? 1 : -1);
/** When the page shown was last updated, if that is too long ago. */
const age = computed(() => {
	const source = page.value === 0 ? current : forecast;
	return source.stale.value ? (source.updatedAt.value ?? null) : null;
});
// A new default, days coming or going, or turning allowed or not, starts again from the default page.
watch([home, hasDays, turns], () => {
	clearTimeout(returnTimer);
	position.value = home.value;
});
onBeforeUnmount(() => clearTimeout(returnTimer));

const viewport = ref<HTMLElement | null>(null);
const { dragPx, dragging, down, move, end, click } = useSwipe(viewport, {
	enabled: () => turns.value,
	turn: (by) => {
		if (turns.value) turn(by);
	},
	touched,
});
</script>

<template>
	<ElementPlaceholder v-if="!current.data.value" />
	<div v-else class="weather">
		<div
			ref="viewport"
			class="weather__viewport"
			:class="{ 'weather__viewport--moving': !dragging }"
			:style="{ '--drag': `${dragPx}px` }"
			@pointerdown="down"
			@pointermove="move"
			@pointerup="end"
			@pointercancel="end($event, true)"
			@click.capture="click"
		>
			<div
				v-for="p in pages"
				:key="p.at"
				class="weather__page"
				:class="{
					'weather__page--stale':
						p.kind === 0 ? current.stale.value : forecast.stale.value,
				}"
				:style="{ '--by': p.by }"
				:inert="p.by !== 0"
				:aria-hidden="p.by !== 0 ? 'true' : undefined"
				:data-weather-page="p.kind === 0 ? 'now' : 'days'"
			>
				<div v-if="p.kind === 0" class="weather__body">
					<div class="weather__summary">
						<div class="weather__now">
							<SkyIcon
								:name="WEATHER_ICON[current.data.value.condition] ?? 'cloud'"
								:size="72"
							/>
							<span class="weather__temp">{{
								deg(current.data.value.temperature)
							}}</span>
						</div>
						<div class="weather__condition">
							{{ t(`data.conditions.${current.data.value.condition}`) }}
						</div>
						<div v-if="range" class="weather__range">
							{{
								t("data.highLow", {
									high: n(Math.round(range.high)),
									low: n(Math.round(range.low)),
								})
							}}
						</div>
					</div>
					<div
						v-if="hours.length"
						class="weather__hours"
						:style="{ '--chars': labelChars }"
					>
						<div v-for="h in hours" :key="h.time" class="weather__hour">
							<span>{{ h.label }}</span>
							<SkyIcon
								:name="WEATHER_ICON[h.condition] ?? 'cloud'"
								:size="28"
							/>
							<strong>{{ deg(h.temperature) }}</strong>
						</div>
					</div>
				</div>
				<ul v-else class="weather__days">
					<li v-for="d in days" :key="d.date.toString()" class="weather__day">
						<div class="weather__day-parts">
							<span>{{ d.label }}</span>
							<span
								class="weather__day-icon"
								role="img"
								:aria-label="t(`data.conditions.${d.condition}`)"
							>
								<SkyIcon
									:name="WEATHER_ICON[d.condition] ?? 'cloud'"
									:size="64"
								/>
							</span>
							<span class="weather__day-temps">
								<strong>{{ deg(d.temperature) }}</strong>
								<span v-if="d.low !== undefined">{{ deg(d.low) }}</span>
							</span>
							<span
								v-if="d.precipitationProbability !== undefined"
								class="weather__day-rain"
								role="img"
								:aria-label="
									t('data.chanceOfRain', {
										chance: percent(d.precipitationProbability),
									})
								"
								>{{ percent(d.precipitationProbability) }}</span
							>
						</div>
					</li>
				</ul>
			</div>
		</div>
		<!-- A swipe is only a shortcut for this (design 8: no hidden gestures). -->
		<!-- The age of stale data sits in this row, beside the dots, so it takes no room from the page. -->
		<div v-if="turns || age" class="weather__nav">
			<button
				v-if="turns"
				type="button"
				class="weather__flip"
				:aria-label="t(page === 0 ? 'data.showDays' : 'data.showNow')"
				data-weather-flip
				@click="flip"
			>
				<span
					v-for="i in [0, 1]"
					:key="i"
					class="weather__dot"
					:class="{ 'weather__dot--on': i === page }"
				/>
			</button>
			<span v-if="age" class="weather__age" data-weather-age>{{
				t("data.updated", {
					age: formatAge(age, now.epochMilliseconds, settings.locale),
				})
			}}</span>
		</div>
	</div>
</template>

<style scoped>
.weather {
	display: flex;
	flex-direction: column;
	block-size: 100%;
	color: var(--sky-text);
	overflow: hidden;
}
.weather__viewport {
	--dir: 1;
	position: relative;
	flex: 1;
	min-block-size: 0;
	overflow: hidden;
	user-select: none;
}
:global([dir="rtl"] .weather__viewport) {
	--dir: -1;
}
/* Sideways turns the page, up and down scrolls the frame. */
.weather__viewport,
.weather__viewport :deep(*) {
	touch-action: pan-y;
}
.weather__page {
	/* The parts that show depend on the page's height (below). */
	container-type: size;
	/* The temperature's size; the icon follows it. */
	--weather-temp: 112px;
	position: absolute;
	inset: 0;
	padding-inline: var(--sky-space-2);
	box-sizing: border-box;
	text-align: end;
	overflow: hidden;
	transform: translateX(calc(var(--by) * var(--dir) * 100% + var(--drag, 0px)));
}
.weather__viewport--moving .weather__page {
	transition: transform var(--sky-motion-medium) var(--sky-ease);
}
/*
 * Dots in the middle of a thin row; what can be pressed reaches up over the page, which has no
 * controls. In a narrow widget the age moves the dots aside.
 */
.weather__nav {
	container-type: inline-size;
	position: relative;
	display: grid;
	flex: none;
	grid-template: 100% / minmax(0, 1fr) minmax(var(--sky-hit-min), 128px) minmax(
			max-content,
			1fr
		);
	align-items: end;
	block-size: 20px;
}
.weather__nav .weather__age {
	grid-area: 1 / 3;
	box-sizing: border-box;
	max-inline-size: calc(100cqi - var(--sky-hit-min));
	padding-inline: var(--sky-space-2);
	overflow-x: clip;
	line-height: 1;
	text-align: end;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.weather__flip {
	display: flex;
	grid-area: 1 / 2;
	align-items: flex-end;
	justify-content: center;
	gap: 12px;
	block-size: var(--sky-hit-min);
	padding: 0 0 3px;
	border: 0;
	background: none;
	touch-action: manipulation;
	cursor: pointer;
}
.weather__dot {
	box-sizing: border-box;
	inline-size: 14px;
	block-size: 14px;
	border: 2px solid var(--sky-text-muted);
	border-radius: 999px;
}
.weather__dot--on {
	inline-size: 32px;
	border-color: var(--sky-accent);
	background: var(--sky-accent);
}
/*
 * As many days as fit, in as many rows as fit; the rest fall into rows of no height and are cut.
 * Five always fit across, in narrower columns when they must.
 */
.weather__days {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(min(70px, 19.9%), 1fr));
	grid-template-rows: repeat(auto-fit, minmax(min(140px, 100%), 1fr));
	grid-auto-rows: 0;
	block-size: 100%;
	margin: 0;
	padding: 0;
	overflow: hidden;
	list-style: none;
}
/* The parts that show depend on the day's own cell. */
.weather__day {
	container: weather-day / size;
	min-inline-size: 0;
	min-block-size: 0;
	overflow-y: clip;
}
.weather__day-parts {
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	block-size: 100%;
	font-size: var(--sky-text-small);
	line-height: 1.2;
	white-space: nowrap;
	color: var(--sky-text-muted);
}
.weather__day-icon {
	display: flex;
}
/* The icon takes the height the text leaves. */
.weather__day :deep(svg) {
	inline-size: clamp(24px, min(100cqb - 114px, 70cqi), 96px);
	block-size: auto;
	color: var(--sky-accent);
}
.weather__day-temps {
	display: flex;
	align-items: baseline;
	justify-content: center;
	column-gap: var(--sky-space-1);
}
.weather__day-temps strong {
	color: var(--sky-text);
	font-size: var(--sky-text-large);
}
.weather__body {
	display: flex;
	flex-direction: column;
	/* Safe: anything taller than the element is cut at the bottom, never the temperature. */
	justify-content: safe center;
	gap: var(--sky-space-1);
	block-size: 100%;
}
.weather__summary {
	display: flex;
	flex: none;
	flex-direction: column;
	align-items: flex-end;
	gap: var(--sky-space-1);
}
.weather__page--stale {
	opacity: 0.7;
}
.weather__now {
	display: flex;
	align-items: center;
	gap: var(--sky-space-2);
	color: var(--sky-accent);
}
.weather__temp {
	font-size: var(--weather-temp);
	font-weight: var(--sky-weight-bold);
	line-height: 1;
	color: var(--sky-text);
}
.weather__condition {
	font-size: var(--sky-text-large);
}
.weather__range,
.weather__age {
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
.weather__hours {
	/* One row of as many hours as fit; the rest fall into rows of no height and are cut. */
	display: grid;
	flex: none;
	grid-template-columns: repeat(
		auto-fit,
		minmax(calc(var(--chars, 5) * 0.65 * var(--sky-text-small)), 1fr)
	);
	grid-template-rows: auto;
	grid-auto-rows: 0;
	column-gap: var(--sky-space-2);
	margin-block-start: var(--sky-space-1);
	overflow: hidden;
}
.weather__hour {
	display: flex;
	flex-direction: column;
	align-items: center;
	min-block-size: 0;
	font-size: var(--sky-text-small);
	white-space: nowrap;
	color: var(--sky-text-muted);
}
.weather__hour strong {
	color: var(--sky-text);
	font-size: var(--sky-text-body);
}
.weather__now :deep(svg) {
	inline-size: calc(var(--weather-temp) * 0.64);
	block-size: auto;
}
/* A narrow day puts its low under its high. */
@container weather-day (max-inline-size: 120px) {
	.weather__day-temps {
		flex-direction: column;
		align-items: center;
	}
	.weather__day-temps strong {
		font-size: var(--sky-text-body);
	}
}
/* Too short, or too narrow, for the chance of rain. */
@container weather-day ((max-block-size: 136px) or (max-inline-size: 60px)) {
	.weather__day-rain {
		display: none;
	}
	.weather__day :deep(svg) {
		inline-size: clamp(24px, min(100cqb - 90px, 70cqi), 96px);
	}
}
@container weather-day (max-block-size: 104px) {
	.weather__day-icon {
		display: none;
	}
}
@container weather-day (max-block-size: 80px) {
	.weather__day-temps > span {
		display: none;
	}
}
/* Room for one line only: the day and its high. */
@container (max-block-size: 60px) {
	.weather__days {
		grid-template-columns: repeat(auto-fit, minmax(min(130px, 100%), 1fr));
	}
}
@container weather-day (max-block-size: 60px) {
	.weather__day-parts {
		flex-direction: row;
		gap: var(--sky-space-1);
	}
}
/*
 * Each height is where the parts still shown stop fitting (the temperature line, the condition
 * at the large size, the high and low and the next hours, with their gaps). After a part goes,
 * the temperature shrinks with the height, never above its size at the step before.
 */
@container (max-block-size: 290px) {
	.weather__hours {
		display: none;
	}
	.weather__now {
		--weather-temp: clamp(56px, calc(100cqb - 84px), 112px);
	}
}
@container (max-block-size: 140px) {
	.weather__range {
		display: none;
	}
	.weather__now {
		--weather-temp: clamp(40px, calc(100cqb - 52px), 56px);
	}
}
@container (max-block-size: 100px) {
	.weather__condition {
		display: none;
	}
	.weather__now {
		--weather-temp: clamp(32px, calc(100cqb - 8px), 40px);
	}
}
/* Too short for the hours below, but wide enough for them beside the current conditions. */
@container (max-block-size: 290px) and (min-block-size: 110px) and (min-inline-size: 480px) {
	.weather__body {
		flex-direction: row-reverse;
		align-items: center;
		justify-content: flex-start;
		gap: var(--sky-space-4);
	}
	.weather__hours {
		display: grid;
		flex: 1;
		min-inline-size: 0;
		margin-block-start: 0;
	}
}
</style>
