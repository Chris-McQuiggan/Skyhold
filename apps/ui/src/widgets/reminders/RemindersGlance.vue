<script setup lang="ts">
/**
 * The Reminders element (design 8.6): the next of what is set, as many as fit whole. A tap on it
 * opens the app.
 */
import type { RemindersState } from "@skyhold/sdk";
import { SkyIcon } from "@skyhold/ui-kit";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { formatAge } from "../../capabilities";
import { useSettings } from "../../settings";
import { useNow } from "../../time";
import type { ReminderDay } from "./model";
import { KIND_ICONS, useReminderWords } from "./useReminderWords";

const props = defineProps<{
	state: RemindersState;
	stale: boolean;
	today: Temporal.PlainDate;
	days: ReminderDay[];
}>();
const { t } = useI18n();
const settings = useSettings();
const now = useNow();
const words = useReminderWords();

/** More than the largest element holds. */
const MOST = 20;
const next = computed(() =>
	props.days
		.flatMap(({ date, items }) => items.map((item) => ({ date, item })))
		.slice(0, MOST),
);
</script>

<template>
	<section class="glance" :aria-label="t('widgets.reminders')">
		<h2 class="glance__title">{{ t("widgets.reminders") }}</h2>
		<p v-if="stale" class="glance__stale">
			{{
				t("widgets.list.staleShort", {
					age: formatAge(
						Date.parse(state.updatedAt),
						now.epochMilliseconds,
						settings.locale,
					),
				})
			}}
		</p>
		<p v-if="!next.length" class="glance__empty">
			{{ t("widgets.reminder.none") }}
		</p>
		<ul v-else class="glance__list">
			<li
				v-for="{ date, item } in next"
				:key="item.id"
				class="glance__item"
				data-glance-reminder
			>
				<span class="glance__time">{{ words.time(item, state) }}</span>
				<SkyIcon
					v-if="KIND_ICONS[item.kind]"
					class="glance__icon"
					:name="KIND_ICONS[item.kind]!"
					:size="28"
					role="img"
					:aria-label="t(`widgets.reminder.${item.kind}`)"
				/>
				<span class="glance__text">{{ words.title(item) }}</span>
				<span v-if="!date.equals(today)" class="glance__day">{{
					words.day(date, today)
				}}</span>
			</li>
		</ul>
	</section>
</template>

<style scoped>
.glance {
	container: reminders-glance / inline-size;
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
	block-size: 100%;
	box-sizing: border-box;
	padding: var(--sky-space-2) var(--sky-space-3);
	overflow: hidden;
	border-radius: var(--sky-radius-l);
	background: var(--sky-surface);
	color: var(--sky-text);
}
.glance__title {
	margin: 0;
	font-size: var(--sky-text-body);
	color: var(--sky-text-muted);
}
.glance__stale,
.glance__empty {
	margin: 0;
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
.glance__empty {
	font-size: var(--sky-text-body);
}
/* One that does not fit whole goes to a second column, which is cut off. */
.glance__list {
	flex: 1;
	display: flex;
	flex-flow: column wrap;
	min-block-size: 0;
	margin: 0;
	padding: 0;
	overflow: hidden;
	list-style: none;
}
.glance__item {
	display: flex;
	align-items: center;
	gap: var(--sky-space-1);
	box-sizing: border-box;
	inline-size: 100%;
	min-block-size: 56px;
	font-size: var(--sky-text-body);
}
.glance__icon {
	flex: none;
	color: var(--sky-text-muted);
}
.glance__time {
	flex: none;
	font-weight: var(--sky-weight-bold);
	font-variant-numeric: tabular-nums;
}
.glance__text {
	flex: 1;
	min-inline-size: 0;
	overflow: hidden;
	white-space: nowrap;
	text-overflow: ellipsis;
}
.glance__day {
	flex: 0 1 auto;
	min-inline-size: 0;
	overflow: hidden;
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
	white-space: nowrap;
	text-overflow: ellipsis;
}
/* In a narrow place what it says goes below its time and day, so that more of it can be read. */
@container reminders-glance (max-inline-size: 440px) {
	.glance__item {
		flex-wrap: wrap;
		align-content: center;
		row-gap: 0;
		min-block-size: 76px;
	}
	.glance__day {
		margin-inline-start: auto;
	}
	.glance__text {
		order: 1;
		flex: 0 0 100%;
	}
}
</style>
