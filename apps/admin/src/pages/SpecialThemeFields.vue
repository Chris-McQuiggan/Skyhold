<script setup lang="ts">
/**
 * The panel's special theme (design 8 theming): a one-off look over a range of days, looks every
 * year around an occasion, and what the panel shows today as the form stands.
 */
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import {
	activeSpecialTheme,
	SPECIAL_THEMES as LOOKS,
	type SpecialTheme,
	type SpecialThemeId,
	YEARLY_DAYS_MAX,
	YEARLY_THEMES_MAX,
	type YearlySpecialTheme,
	yearlyWindow,
} from "@skyhold/core/special-themes";
import { timeZone } from "../i18n";

/** The one-off look: null for none. */
const look = defineModel<SpecialTheme | null | undefined>("look");
/** The looks every year; absent on a hub without them. */
const yearly = defineModel<YearlySpecialTheme[] | undefined>("yearly");
const { t, locale } = useI18n();

const lookId = computed<SpecialThemeId | "">({
	get: () => look.value?.theme ?? "",
	set: (theme) => {
		look.value = theme ? { ...(look.value ?? {}), theme } : null;
	},
});
/** One day of the range; a cleared date input leaves that end open. */
function lookDay(end: "from" | "to") {
	return computed({
		get: () => look.value?.[end] ?? "",
		set: (day: string) => {
			if (!look.value) return;
			const { [end]: _old, ...rest } = look.value;
			look.value = day ? { ...rest, [end]: day } : rest;
		},
	});
}
/**
 * Decorations show unless turned off. The choice is stored either way, so turning them back on
 * is a change to save (the form's comparison takes false and absent as the same).
 */
const lookDecorations = computed({
	get: () => look.value?.decorations !== false,
	set: (on: boolean) => {
		if (!look.value) return;
		look.value = { ...look.value, decorations: on };
	},
});
/** Whether the one-off shows over a yearly theme on the same days; stored only when ticked. */
const lookOverride = computed({
	get: () => look.value?.override === true,
	set: (on: boolean) => {
		if (!look.value) return;
		const { override: _old, ...rest } = look.value;
		look.value = on ? { ...rest, override: true } : rest;
	},
});
const lookFrom = lookDay("from");
const lookTo = lookDay("to");
/** Today in the hub's time zone, as `YYYY-MM-DD` (en-CA's way of writing dates). */
const hubToday = () =>
	new Intl.DateTimeFormat("en-CA", {
		...(timeZone.value ? { timeZone: timeZone.value } : {}),
	}).format(Date.now());
/** A range that ends before it starts, which the hub refuses. */
const lookBackwards = computed(() => {
	const s = look.value;
	return !!(s?.from && s.to && s.from > s.to);
});
/** Dates as the admin reads them; a range as one ("1–31 Dec 2026"). */
const dateFormat = computed(
	() =>
		new Intl.DateTimeFormat(locale.value, {
			day: "numeric",
			month: "short",
			year: "numeric",
			timeZone: "UTC",
		}),
);
const utc = (iso: string) => {
	const [y, m, d] = iso.split("-").map(Number);
	return Date.UTC(y!, m! - 1, d!);
};
/**
 * What the panel shows today, as the form stands. Empty where the browser has no Temporal
 * (ADR-007), which the rest of the form does without.
 */
const currentLook = computed(() => {
	if (typeof Temporal === "undefined") return "";
	const today = hubToday();
	const shown = activeSpecialTheme(
		{ specialTheme: look.value, specialThemeYearly: yearly.value },
		today,
	);
	if (!shown) return t("config.specialTheme.current.none");
	const name = t(`config.specialTheme.looks.${shown.theme}`);
	if (shown.yearlyIndex === null) {
		const to = look.value?.to;
		return to
			? t("config.specialTheme.current.onceUntil", {
					look: name,
					to: dateFormat.value.format(utc(to)),
				})
			: t("config.specialTheme.current.once", { look: name });
	}
	const rule = yearly.value![shown.yearlyIndex]!;
	return t("config.specialTheme.current.yearly", {
		look: name,
		to: dateFormat.value.format(utc(yearlyWindow(rule, today).to)),
	});
});

type OccasionKind = "christmas" | "easter" | "date";
/** Where a new or re-pointed yearly theme starts: Advent to New Year's Eve, Palm Sunday to the Sunday after. */
const OCCASION_DAYS: Record<OccasionKind, [before: number, after: number]> = {
	christmas: [24, 6],
	easter: [7, 7],
	date: [0, 0],
};
const occasionKind = (r: YearlySpecialTheme): OccasionKind =>
	r.on === "christmas" || r.on === "easter" ? r.on : "date";
function setOccasion(r: YearlySpecialTheme, kind: OccasionKind) {
	r.on = kind === "date" ? "01-01" : kind;
	[r.before, r.after] = OCCASION_DAYS[kind];
}
const pad = (n: number) => String(n).padStart(2, "0");
const monthOf = (r: YearlySpecialTheme) => Number(r.on.slice(0, 2));
const dayOf = (r: YearlySpecialTheme) => Number(r.on.slice(3, 5));
function setMonthDay(r: YearlySpecialTheme, month: number, day: number) {
	const d = Math.min(31, Math.max(1, Math.round(day) || 1));
	r.on = `${pad(month)}-${pad(d)}`;
}
/** Days before or after, kept whole and within what the hub takes. */
function setDays(r: YearlySpecialTheme, end: "before" | "after", n: number) {
	r[end] = Math.min(YEARLY_DAYS_MAX, Math.max(0, Math.round(n) || 0));
}
const monthNames = computed(() =>
	Array.from({ length: 12 }, (_, i) =>
		new Intl.DateTimeFormat(locale.value, {
			month: "long",
			timeZone: "UTC",
		}).format(Date.UTC(2000, i, 1)),
	),
);
function addYearly() {
	yearly.value = [
		...(yearly.value ?? []),
		{
			theme: "christmas",
			on: "christmas",
			before: 24,
			after: 6,
			decorations: true,
		},
	];
}
function removeYearly(i: number) {
	if (!yearly.value) return;
	yearly.value = yearly.value.filter((_, j) => j !== i);
}
/** A yearly theme's days: now, or its next ones. Empty where the browser has no Temporal. */
function yearlyDates(r: YearlySpecialTheme): string {
	if (typeof Temporal === "undefined") return "";
	const w = yearlyWindow(r, hubToday());
	return dateFormat.value.formatRange(utc(w.from), utc(w.to));
}
</script>

<template>
	<fieldset data-special-theme>
		<legend>{{ t("config.specialTheme.title") }}</legend>
		<p v-if="currentLook" class="current" data-special-current>
			{{ currentLook }}
		</p>
		<div class="row">
			<label>
				<span>{{ t("config.specialTheme.look") }}</span>
				<select v-model="lookId" data-look-id>
					<option value="">{{ t("config.specialTheme.none") }}</option>
					<option v-for="id in LOOKS" :key="id" :value="id">
						{{ t(`config.specialTheme.looks.${id}`) }}
					</option>
				</select>
			</label>
			<template v-if="lookId">
				<label class="check"
					><input v-model="lookOverride" type="checkbox" data-look-override />
					{{ t("config.specialTheme.override") }}</label
				>
				<label>
					<span>{{ t("config.specialTheme.from") }}</span>
					<input v-model="lookFrom" type="date" data-look-from />
				</label>
				<label>
					<span>{{ t("config.specialTheme.to") }}</span>
					<input v-model="lookTo" type="date" data-look-to />
				</label>
				<label class="check"
					><input
						v-model="lookDecorations"
						type="checkbox"
						data-look-decorations
					/>
					{{ t("config.specialTheme.decorations") }}</label
				>
			</template>
		</div>
		<p v-if="lookBackwards" class="error" data-look-status>
			{{ t("config.specialTheme.backwards") }}
		</p>

		<div v-if="yearly" data-yearly-themes>
			<h3>{{ t("config.specialTheme.yearly.title") }}</h3>
			<p class="muted">{{ t("config.specialTheme.yearly.hint") }}</p>
			<div class="yearly-grid">
				<div v-if="yearly.length" class="yearly-head" aria-hidden="true">
					<span>{{ t("config.specialTheme.look") }}</span>
					<span>{{ t("config.specialTheme.yearly.occasion") }}</span>
					<span>{{ t("config.specialTheme.yearly.before") }}</span>
					<span>{{ t("config.specialTheme.yearly.after") }}</span>
					<span>{{ t("config.specialTheme.decorations") }}</span>
					<span>{{ t("config.specialTheme.yearly.dates") }}</span>
					<span></span>
				</div>
				<div v-for="(r, i) in yearly" :key="i" class="yearly" data-yearly-theme>
					<select
						v-model="r.theme"
						:aria-label="t('config.specialTheme.look')"
						data-yearly-look
					>
						<option v-for="id in LOOKS" :key="id" :value="id">
							{{ t(`config.specialTheme.looks.${id}`) }}
						</option>
					</select>
					<span class="occasion">
						<select
							:value="occasionKind(r)"
							:aria-label="t('config.specialTheme.yearly.occasion')"
							data-yearly-occasion
							@change="
								setOccasion(
									r,
									($event.target as HTMLSelectElement).value as OccasionKind,
								)
							"
						>
							<option
								v-for="kind in ['christmas', 'easter', 'date'] as const"
								:key="kind"
								:value="kind"
							>
								{{ t(`config.specialTheme.yearly.occasions.${kind}`) }}
							</option>
						</select>
						<template v-if="occasionKind(r) === 'date'">
							<input
								type="number"
								min="1"
								max="31"
								:value="dayOf(r)"
								:aria-label="t('config.specialTheme.yearly.day')"
								data-yearly-day
								@change="
									setMonthDay(
										r,
										monthOf(r),
										Number(($event.target as HTMLInputElement).value),
									)
								"
							/>
							<select
								:value="monthOf(r)"
								:aria-label="t('config.specialTheme.yearly.month')"
								data-yearly-month
								@change="
									setMonthDay(
										r,
										Number(($event.target as HTMLSelectElement).value),
										dayOf(r),
									)
								"
							>
								<option v-for="(name, m) in monthNames" :key="m" :value="m + 1">
									{{ name }}
								</option>
							</select>
						</template>
					</span>
					<input
						type="number"
						min="0"
						:max="YEARLY_DAYS_MAX"
						:value="r.before"
						:aria-label="t('config.specialTheme.yearly.before')"
						data-yearly-before
						@change="
							setDays(
								r,
								'before',
								Number(($event.target as HTMLInputElement).value),
							)
						"
					/>
					<input
						type="number"
						min="0"
						:max="YEARLY_DAYS_MAX"
						:value="r.after"
						:aria-label="t('config.specialTheme.yearly.after')"
						data-yearly-after
						@change="
							setDays(
								r,
								'after',
								Number(($event.target as HTMLInputElement).value),
							)
						"
					/>
					<input
						type="checkbox"
						:checked="r.decorations !== false"
						:aria-label="t('config.specialTheme.decorations')"
						data-yearly-decorations
						@change="
							r.decorations = ($event.target as HTMLInputElement).checked
						"
					/>
					<span class="muted" data-yearly-dates>{{ yearlyDates(r) }}</span>
					<button type="button" data-yearly-remove @click="removeYearly(i)">
						{{ t("config.specialTheme.yearly.remove") }}
					</button>
				</div>
			</div>
			<button
				type="button"
				:disabled="yearly.length >= YEARLY_THEMES_MAX"
				data-yearly-add
				@click="addYearly"
			>
				{{ t("config.specialTheme.yearly.add") }}
			</button>
		</div>
	</fieldset>
</template>

<style scoped>
/* The special theme's fields side by side, wrapping on a phone. */
.row {
	display: flex;
	flex-wrap: wrap;
	align-items: end;
	gap: 0 1rem;
}
.row input[type="number"] {
	inline-size: 5rem;
}
/* A checkbox in a row sits level with the inputs beside it. */
.row .check {
	display: flex;
	align-items: center;
	gap: 0.4rem;
	min-block-size: 2.4rem;
}
/*
 * Yearly themes as a table: headings once, one row each. On a phone the headings go and each
 * row wraps, its fields named for screen readers.
 */
.yearly-grid {
	display: grid;
	grid-template-columns: repeat(7, max-content);
	gap: 0.5rem 1rem;
	align-items: center;
	justify-content: start;
	margin-block-end: 0.75rem;
}
.yearly-head,
.yearly {
	display: contents;
}
.yearly-head span {
	font-weight: 600;
}
.yearly-head span,
[data-yearly-dates] {
	white-space: nowrap;
}
.yearly input[type="number"] {
	inline-size: 5rem;
}
.occasion {
	display: flex;
	gap: 0.5rem;
}
.occasion input[type="number"] {
	inline-size: 4rem;
}
@media (max-width: 760px) {
	.yearly-grid {
		display: block;
	}
	.yearly-head {
		display: none;
	}
	.yearly {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		align-items: center;
		padding-block: 0.5rem;
		border-block-end: 1px solid var(--sky-border);
	}
}
.current {
	font-weight: 600;
	margin-block: 0 0.75rem;
}
h3 {
	font-size: 1rem;
	margin-block: 0.5rem 0.25rem;
}
</style>
