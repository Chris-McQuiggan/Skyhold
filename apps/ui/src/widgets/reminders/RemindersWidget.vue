<script setup lang="ts">
/**
 * Reminders (design 8.6, ADR-051): what the voice assistant keeps for later, the
 * soonest first, by day. A tap opens one to change or cancel it, and two buttons add one. The provider
 * is right: a change shows as pending until its next update. While it is away, what is known stays,
 * with its age, and cannot be changed.
 *
 * As a layout element it is a glance (RemindersGlance).
 */
import type { ComingReminder, NewReminderKind } from "@skyhold/sdk";
import { SkyButton, SkyIcon, SkyScrollArea } from "@skyhold/ui-kit";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { formatAge, useCapability } from "../../capabilities";
import { useSettings } from "../../settings";
import { useNow } from "../../time";
import { useWidget } from "../context";
import ElementPlaceholder from "../ElementPlaceholder.vue";
import { byDay, isHere, zoned } from "./model";
import ReminderForm from "./ReminderForm.vue";
import RemindersGlance from "./RemindersGlance.vue";
import { KIND_ICONS, useReminderWords } from "./useReminderWords";

const { t } = useI18n();
const settings = useSettings();
const now = useNow();
const { instance } = useWidget();
const { data, stale } = useCapability("reminders");
const words = useReminderWords();

const days = computed(() =>
	data.value ? byDay(data.value, now.value.epochMilliseconds) : [],
);
const today = computed(() =>
	zoned(
		now.value.epochMilliseconds,
		data.value?.timeZone ?? settings.value.timeZone,
	).toPlainDate(),
);
const editable = computed(() => !!data.value?.changeable && !stale.value);

/** What the form is on: one that is coming, or a new one. */
const open = ref<ComingReminder | NewReminderKind | null>(null);
/** The one that was changed, until the provider says what came of it. */
const pending = ref<string | null>(null);
watch(data, () => (pending.value = null));
/** A change that makes no difference is followed by nothing. */
const PENDING_MS = 10_000;
let settled: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => clearTimeout(settled));
// Nothing can be saved any more, so nobody is to go on with it.
watch(editable, (can) => !can && (open.value = null));

function saved(id: string | undefined) {
	pending.value = id ?? null;
	open.value = null;
	clearTimeout(settled);
	settled = setTimeout(() => (pending.value = null), PENDING_MS);
}
</script>

<template>
	<ElementPlaceholder v-if="!data" />
	<RemindersGlance
		v-else-if="instance.element"
		:state="data"
		:stale="stale"
		:today="today"
		:days="days"
	/>
	<ReminderForm
		v-else-if="open"
		:state="data"
		:of="open"
		:today="today"
		@close="open = null"
		@saved="saved"
	/>
	<div v-else class="reminders">
		<header class="reminders__head">
			<h2 class="reminders__title">{{ t("widgets.reminders") }}</h2>
			<template v-if="editable">
				<SkyButton
					icon="alarm"
					:label="t('widgets.reminder.alarm')"
					data-reminders-add="alarm"
					@click="open = 'alarm'"
				/>
				<SkyButton
					icon="plus"
					:label="t('widgets.reminder.reminder')"
					data-reminders-add="reminder"
					@click="open = 'reminder'"
				/>
			</template>
		</header>
		<p v-if="stale" class="reminders__notice">
			{{
				t("widgets.reminder.lastKnown", {
					age: formatAge(
						Date.parse(data.updatedAt),
						now.epochMilliseconds,
						settings.locale,
					),
				})
			}}
		</p>
		<p v-else-if="!data.changeable" class="reminders__notice">
			{{ t("widgets.reminder.readOnly") }}
		</p>
		<SkyScrollArea class="reminders__body">
			<p v-if="!days.length" class="reminders__empty">
				{{ t("widgets.reminder.none") }}
			</p>
			<section v-for="one in days" :key="one.date.toString()">
				<h3 class="reminders__day">{{ words.day(one.date, today) }}</h3>
				<ul class="reminders__list">
					<li v-for="item in one.items" :key="item.id">
						<component
							:is="editable ? 'button' : 'div'"
							:type="editable ? 'button' : undefined"
							class="reminders__item"
							:class="{ 'reminders__item--pending': pending === item.id }"
							:disabled="editable ? pending === item.id : undefined"
							:data-reminder="item.id"
							@click="editable && (open = item)"
						>
							<span class="reminders__time">{{ words.time(item, data) }}</span>
							<span class="reminders__icon"
								><SkyIcon
									v-if="KIND_ICONS[item.kind]"
									:name="KIND_ICONS[item.kind]!"
									:size="32"
									role="img"
									:aria-label="t(`widgets.reminder.${item.kind}`)"
							/></span>
							<span class="reminders__text">
								<span>{{ words.title(item) }}</span>
								<small class="reminders__details"
									><SkyIcon
										v-if="isHere(data, item)"
										name="pin"
										:size="22"
										role="img"
										:aria-label="t('widgets.reminder.here')"
									/><span>{{
										words.details(item, data).join(" · ")
									}}</span></small
								>
							</span>
						</component>
					</li>
				</ul>
			</section>
		</SkyScrollArea>
	</div>
</template>

<style scoped>
.reminders {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
	block-size: 100%;
	min-block-size: 0;
	box-sizing: border-box;
}
.reminders__head {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--sky-hit-gap);
}
.reminders__title {
	flex: 1;
	margin: 0;
	font-size: var(--sky-text-heading);
}
.reminders__notice {
	margin: 0;
	padding: var(--sky-space-1) var(--sky-space-2);
	border-radius: var(--sky-radius-s);
	background: var(--sky-warning-bg);
	color: var(--sky-warning-text);
	font-size: var(--sky-text-body);
}
.reminders__body {
	flex: 1;
}
.reminders__empty {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-body);
}
.reminders__day {
	margin-block: var(--sky-space-2) 0;
	font-size: var(--sky-text-body);
	color: var(--sky-text-muted);
}
.reminders__list {
	margin: 0;
	padding: 0;
	list-style: none;
}
.reminders__item {
	display: flex;
	align-items: center;
	gap: var(--sky-space-2);
	box-sizing: border-box;
	inline-size: 100%;
	min-block-size: var(--sky-hit-min);
	padding: var(--sky-space-1) 0;
	border: 0;
	border-block-end: 1px solid var(--sky-border);
	background: none;
	color: inherit;
	font: inherit;
	font-size: var(--sky-text-body);
	text-align: start;
}
button.reminders__item {
	cursor: pointer;
	touch-action: manipulation;
}
.reminders__item:focus-visible {
	outline: 4px solid var(--sky-focus);
	outline-offset: -4px;
}
.reminders__item--pending {
	opacity: 0.55;
}
.reminders__time {
	flex: none;
	min-inline-size: 4ch;
	font-size: var(--sky-text-large);
	font-variant-numeric: tabular-nums;
}
.reminders__icon {
	flex: none;
	inline-size: 32px;
	color: var(--sky-text-muted);
}
.reminders__text {
	display: flex;
	flex-direction: column;
	min-inline-size: 0;
	overflow-wrap: anywhere;
}
.reminders__details {
	display: flex;
	align-items: center;
	gap: 6px;
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
.reminders__details .sky-icon {
	flex: none;
	color: var(--sky-accent);
}
</style>
