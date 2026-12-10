<script setup lang="ts">
/**
 * Live departures: each board and its next trains. Times come from instants, so countdowns stay
 * right between updates. Delays and cancellations are in words (ADR-034).
 */
import type { Departure, DepartureBoard } from "@skyhold/sdk";
import { useI18n } from "vue-i18n";
import { formatAge } from "../../capabilities";
import { useSettings } from "../../settings";
import { formatTime, useNow } from "../../time";
import TickerText from "../TickerText.vue";
import { boardSince, dueMinutes, upcoming } from "./departures";
import type { Shown } from "./useCommute";

defineProps<{ items: Array<Shown<DepartureBoard>>; rows: number }>();
const { t } = useI18n();
const settings = useSettings();
const now = useNow();

const clock = (iso: string) =>
	formatTime(
		Temporal.Instant.from(iso),
		settings.value.locale,
		settings.value.timeZone,
	);
const when = (d: Departure) => {
	if (d.scheduledAt) return clock(d.scheduledAt);
	const minutes = dueMinutes(d, now.value.epochMilliseconds);
	return minutes < 1 ? t("data.commute.due") : t("data.minutes", { minutes });
};
const state = (d: Departure) =>
	d.state === "expected" && d.expectedAt
		? t("data.commute.expected", { time: clock(d.expectedAt) })
		: d.state === "on-time" || d.state === "delayed" || d.state === "cancelled"
			? t(`data.commute.states.${d.state}`)
			: "";
const late = (d: Departure) =>
	d.state === "expected" || d.state === "delayed" || d.state === "cancelled";
/**
 * When the board's data is from, when that needs saying. A board tells its own age, because a
 * provider is also degraded while only its other sources fail.
 */
const since = (s: Shown<DepartureBoard>): number | null =>
	boardSince(s, now.value.epochMilliseconds);
const age = (ms: number) =>
	formatAge(ms, now.value.epochMilliseconds, settings.value.locale);
/** The one platform a board is limited to, said once in its heading rather than on each train. */
const only = (s: Shown<DepartureBoard>) =>
	s.item?.platforms?.length === 1 ? s.item.platforms[0] : undefined;
const platform = (s: Shown<DepartureBoard>, d: Departure) =>
	!d.platform
		? t("data.commute.noPlatform")
		: only(s)
			? ""
			: t("data.commute.platform", { platform: d.platform });
const trains = (s: Shown<DepartureBoard>, rows: number) =>
	upcoming(s.item?.departures ?? [], now.value.epochMilliseconds).slice(
		0,
		rows,
	);
</script>

<template>
	<div class="deps">
		<section
			v-for="s in items"
			:key="s.key"
			class="deps__board"
			:data-commute-board="s.key"
		>
			<h3 class="deps__name">
				<TickerText class="deps__title" :text="s.item?.name ?? s.id" />
				<span v-if="only(s)" class="deps__only">{{
					t("data.commute.platform", { platform: only(s)! })
				}}</span>
			</h3>
			<p v-if="!s.item" class="deps__note">
				{{ t("data.commute.unavailable") }}
			</p>
			<template v-else>
				<ul v-if="trains(s, rows).length" class="deps__list">
					<li v-for="d in trains(s, rows)" :key="d.id" class="deps__train">
						<strong class="deps__when">{{ when(d) }}</strong>
						<TickerText
							class="deps__to"
							:text="[d.destination, d.via].filter(Boolean).join(' ')"
						/>
						<span
							v-if="state(d)"
							class="deps__state"
							:class="{ 'deps__state--late': late(d) }"
							>{{ state(d) }}</span
						>
						<span v-if="platform(s, d)" class="deps__platform">{{
							platform(s, d)
						}}</span>
					</li>
				</ul>
				<p v-else-if="s.item.problem !== 'no-platforms'" class="deps__note">
					{{
						since(s) !== null || s.item.problem || !s.item.updatedAt
							? t("data.commute.noLive")
							: t("data.commute.noTrains")
					}}
				</p>
				<p v-if="s.item.problem" class="deps__note">
					{{ t(`data.commute.problems.${s.item.problem}`) }}
				</p>
				<p v-if="s.item.withoutPlatform" class="deps__note">
					{{
						t(
							"data.commute.withoutPlatform",
							{ count: s.item.withoutPlatform },
							s.item.withoutPlatform,
						)
					}}
				</p>
				<p v-if="since(s) !== null" class="deps__note">
					{{ t("data.updated", { age: age(since(s)!) }) }}
				</p>
			</template>
		</section>
	</div>
</template>

<style scoped>
/* Boards stand side by side where there is room for more than one. */
.deps {
	columns: 18em;
	column-gap: var(--sky-space-3);
	font-size: var(--sky-text-body);
}
.deps__board {
	break-inside: avoid;
	padding-block-end: var(--sky-space-2);
}
.deps__name {
	display: flex;
	gap: var(--sky-space-1);
	margin: 0;
	font-size: var(--sky-text-small);
	font-weight: var(--sky-weight-bold);
	color: var(--sky-text-muted);
}
.deps__title {
	flex: 1;
}
.deps__only {
	flex: none;
}
/* Times and what they say share a column as wide as the widest, whatever the language. */
.deps__list {
	display: grid;
	grid-template-columns: max-content minmax(0, 1fr);
	column-gap: var(--sky-space-2);
	margin: 0;
	padding: 0;
	list-style: none;
}
.deps__train {
	display: grid;
	grid-column: 1 / -1;
	grid-template-columns: subgrid;
	grid-template-areas:
		"when to"
		"state platform";
	align-items: baseline;
	padding-block: 3px;
}
.deps__when {
	grid-area: when;
	font-variant-numeric: tabular-nums;
}
.deps__to {
	grid-area: to;
}
.deps__state,
.deps__platform,
.deps__note {
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
.deps__state {
	grid-area: state;
	justify-self: start;
}
.deps__platform {
	grid-area: platform;
}
.deps__state--late {
	padding: 0 4px;
	border-radius: var(--sky-radius-s);
	background: var(--sky-warning-bg);
	color: var(--sky-warning-text);
	font-weight: var(--sky-weight-bold);
}
.deps__note {
	margin: 0;
}
</style>
