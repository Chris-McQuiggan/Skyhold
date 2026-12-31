<script setup lang="ts">
/**
 * Adding, changing or cancelling an alarm or a reminder (design 8.6): what it says, when, in which rooms
 * and for whom. A request for later is changed here too, and set by voice alone. The time is typed without a colon, "730" for 7:30. One that repeats asks whether only
 * the next time is meant, or every time, unless it is the days that change. It closes once the provider
 * has taken the change, and says why when it does not.
 */
import {
	REMINDERS_LIMITS,
	type ComingReminder,
	type NewReminderKind,
	type RemindersState,
	type Weekday,
} from "@skyhold/sdk";
import {
	SkyButton,
	SkyChip,
	SkyChips,
	SkyChoice,
	SkyScrollArea,
} from "@skyhold/ui-kit";
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useInvoke } from "../../bridge/useCore";
import { useSettings } from "../../settings";
import { formatPlainTime, useNow } from "../../time";
import { firstDayOfWeek } from "../calendar/model";
import TextField from "../TextField.vue";
import {
	changesDays,
	daysFrom,
	draftOf,
	fieldsOf,
	MAX_TIME_DIGITS,
	newDraft,
	parseTime,
	problemOf,
	weekdayName,
	weekdays,
	type Draft,
} from "./model";
import { useReminderWords } from "./useReminderWords";

const props = defineProps<{
	state: RemindersState;
	/** The one to change, or the kind of a new one. */
	of: ComingReminder | NewReminderKind;
	today: Temporal.PlainDate;
}>();
/** `saved` says which was changed; a new one has no id so far. */
const emit = defineEmits<{ close: []; saved: [id?: string] }>();
const { t, te } = useI18n();
const invoke = useInvoke();
const settings = useSettings();
const now = useNow();
const words = useReminderWords();

const old = typeof props.of === "string" ? undefined : props.of;
const draft = ref<Draft>(
	typeof props.of === "string"
		? newDraft(props.of, props.state, now.value.epochMilliseconds)
		: draftOf(props.of, props.state),
) as { value: Draft };
const alarm = computed(() => draft.value.kind === "alarm");
/** What its words are for, by kind. */
const WORDS = { alarm: "name", reminder: "what", request: "task" } as const;
const label = computed(() => t(`widgets.reminder.${WORDS[draft.value.kind]}`));
const title = computed(() =>
	old
		? words.title(old)
		: t(`widgets.reminder.${alarm.value ? "newAlarm" : "newReminder"}`),
);

// When.
const fresh = ref(true);
const time = computed(() => parseTime(draft.value.time));
const shownTime = computed(() =>
	time.value && (fresh.value || draft.value.time.length > 2)
		? formatPlainTime(time.value, settings.value.locale)
		: draft.value.time || "–",
);
function digit(d: string) {
	// The first digit begins a new time, as nobody deletes the old one first.
	const next = fresh.value ? d : draft.value.time + d;
	fresh.value = false;
	if (next.length <= MAX_TIME_DIGITS) draft.value.time = next;
}
function clear() {
	draft.value.time = "";
	fresh.value = false;
}
const weeks = ref(
	Math.max(0, Math.floor(props.today.until(draft.value.date).days / 7)),
);
const dates = computed(() =>
	daysFrom(props.today, weeks.value).map((date) => ({
		id: date.toString(),
		date,
		label:
			props.today.until(date).days < 2
				? words.day(date, props.today)
				: date.toLocaleString(settings.value.locale, {
						weekday: "short",
						day: "numeric",
						month: "short",
					}),
	})),
);
const date = computed({
	get: () => draft.value.date.toString(),
	set: (id) => (draft.value.date = Temporal.PlainDate.from(id)),
});
const repeat = computed({
	get: () => draft.value.repeat as string,
	set: (id) => (draft.value.repeat = id as Draft["repeat"]),
});
const repeats = computed(() => [
	{ id: "once", label: t("widgets.reminder.once") },
	{ id: "weekly", label: t("widgets.reminder.weekly") },
	...(old?.repeats && !old.days?.length
		? [{ id: "other", label: t("widgets.reminder.asBefore") }]
		: []),
]);
const locale = computed(() => settings.value.locale);
const week = computed(() => weekdays(firstDayOfWeek(locale.value)));
const setDay = (day: Weekday, on: boolean) =>
	(draft.value.days = week.value.filter((one) =>
		one === day ? on : draft.value.days.includes(one),
	));

// Where, and for whom.
const rooms = computed(() =>
	props.state.rooms.filter(
		(room) =>
			!alarm.value || room.alarms || draft.value.rooms.includes(room.id),
	),
);
const setRoom = (id: string, on: boolean) =>
	(draft.value.rooms = on
		? [...draft.value.rooms, id]
		: draft.value.rooms.filter((one) => one !== id));
const NOBODY = "-";
const people = computed(() => [
	...new Set([...props.state.people, ...(old?.person ? [old.person] : [])]),
]);
const person = computed({
	get: () => draft.value.person ?? NOBODY,
	set: (name) => (draft.value.person = name === NOBODY ? undefined : name),
});

// Saving.
const problem = computed(() =>
	problemOf(draft.value, props.state.timeZone, now.value.epochMilliseconds),
);
const asking = ref<"change" | "cancel" | null>(null);
const busy = ref(false);
const failure = ref<string | null>(null);

async function send(commandId: string, args: object) {
	busy.value = true;
	failure.value = null;
	const result = await invoke(commandId, args);
	busy.value = false;
	if (result.status === "ok") return emit("saved", old?.id);
	const code = result.status === "failed" ? result.code : "";
	const key = `widgets.reminder.failed.${code}`;
	failure.value = te(key) ? t(key) : t("widgets.reminder.failed.unavailable");
	asking.value = null;
}
function change(every?: boolean) {
	const fields = fieldsOf(draft.value, old);
	return old
		? send("reminders.change", {
				reminder: old.id,
				...(old.repeats ? { every } : {}),
				...fields,
			})
		: send("reminders.add", { kind: draft.value.kind, ...fields });
}
const cancel = (every?: boolean) =>
	send("reminders.cancel", {
		reminder: old!.id,
		...(old!.repeats ? { every } : {}),
	});
function save() {
	if (problem.value || busy.value) return;
	if (!old?.repeats) return void change();
	if (changesDays(draft.value, old)) return void change(true);
	asking.value = "change";
}
const askCancel = () =>
	old!.repeats ? (asking.value = "cancel") : void cancel();
const answer = (every: boolean) =>
	asking.value === "cancel" ? cancel(every) : change(every);
</script>

<template>
	<div class="form">
		<h2 class="form__title">{{ title }}</h2>
		<SkyScrollArea class="form__body">
			<div v-if="asking" class="form__ask" role="group">
				<p>
					{{
						t(
							asking === "cancel"
								? "widgets.reminder.whichCancel"
								: "widgets.reminder.whichChange",
						)
					}}
				</p>
				<SkyButton
					size="large"
					:label="t('widgets.reminder.onlyNext')"
					:disabled="busy"
					data-reminder-scope="next"
					@click="answer(false)"
				/>
				<SkyButton
					size="large"
					:label="t('widgets.reminder.everyTime')"
					:disabled="busy"
					data-reminder-scope="every"
					@click="answer(true)"
				/>
			</div>
			<div v-else class="form__fields">
				<div class="form__field form__field--wide">
					<h3>{{ label }}</h3>
					<TextField
						v-model="draft.text"
						:maxlength="REMINDERS_LIMITS.text"
						:label="label"
						:placeholder="t(`widgets.reminder.${WORDS[draft.kind]}Example`)"
						:enter-label="t('common.done')"
					/>
				</div>
				<div class="form__field">
					<h3>{{ t("widgets.reminder.time") }}</h3>
					<output class="form__time" :class="{ 'form__time--wrong': !time }">{{
						shownTime
					}}</output>
					<div class="form__pad">
						<SkyButton
							v-for="d in ['1', '2', '3', '4', '5', '6', '7', '8', '9']"
							:key="d"
							:label="d"
							@click="digit(d)"
						/>
						<SkyButton :label="t('timers.clear')" @click="clear" />
						<SkyButton label="0" @click="digit('0')" />
					</div>
				</div>
				<div class="form__field">
					<h3>{{ t("widgets.reminder.when") }}</h3>
					<SkyChoice
						v-model="repeat"
						:options="repeats"
						:label="t('widgets.reminder.when')"
					/>
					<SkyChips
						v-if="repeat === 'weekly'"
						:label="t('widgets.reminder.weekly')"
					>
						<SkyChip
							v-for="day in week"
							:key="day"
							:label="weekdayName(day, locale, 'short')"
							:model-value="draft.days.includes(day)"
							:data-weekday="day"
							@update:model-value="setDay(day, $event)"
						/>
					</SkyChips>
					<template v-else-if="repeat === 'once'">
						<SkyChoice
							v-model="date"
							:options="dates"
							:label="t('widgets.reminder.day')"
						/>
						<div class="form__weeks">
							<SkyButton
								variant="quiet"
								icon="chevronStart"
								icon-only
								round
								:label="t('widgets.reminder.earlier')"
								:disabled="weeks === 0"
								@click="weeks--"
							/>
							<SkyButton
								variant="quiet"
								icon="chevronEnd"
								icon-only
								round
								:label="t('widgets.reminder.later')"
								:disabled="weeks >= 51"
								@click="weeks++"
							/>
						</div>
					</template>
				</div>
				<div class="form__field form__field--wide">
					<h3>{{ t("widgets.reminder.where") }}</h3>
					<SkyChips :label="t('widgets.reminder.where')">
						<SkyChip
							:label="t('widgets.reminder.wholeHome')"
							icon="home"
							:model-value="draft.rooms.length === 0"
							data-room="all"
							@update:model-value="draft.rooms = []"
						/>
						<SkyChip
							v-for="room in rooms"
							:key="room.id"
							:label="room.name"
							:model-value="draft.rooms.includes(room.id)"
							:data-room="room.id"
							@update:model-value="setRoom(room.id, $event)"
						/>
					</SkyChips>
				</div>
				<div
					v-if="draft.kind === 'reminder' && people.length"
					class="form__field form__field--wide"
				>
					<h3>{{ t("widgets.reminder.whom") }}</h3>
					<SkyChoice
						v-model="person"
						:options="[
							{ id: NOBODY, label: t('widgets.reminder.nobody') },
							...people.map((name) => ({ id: name, label: name })),
						]"
						:label="t('widgets.reminder.whom')"
					/>
				</div>
			</div>
		</SkyScrollArea>
		<p v-if="failure" class="form__failure" role="alert">{{ failure }}</p>
		<p v-else-if="problem === 'past'" class="form__hint">
			{{ t("widgets.reminder.failed.past") }}
		</p>
		<footer class="form__actions">
			<SkyButton
				v-if="old && !asking"
				class="form__cancel"
				variant="danger"
				icon="trash"
				:label="t('widgets.reminder.remove')"
				:disabled="busy"
				data-reminder-remove
				@click="askCancel"
			/>
			<SkyButton
				:label="t('common.back')"
				@click="asking ? (asking = null) : emit('close')"
			/>
			<SkyButton
				v-if="!asking"
				variant="primary"
				icon="check"
				:label="t('widgets.reminder.save')"
				:disabled="busy || problem !== null"
				data-reminder-save
				@click="save"
			/>
		</footer>
	</div>
</template>

<style scoped>
.form {
	container: reminder-form / size;
	position: relative;
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
	block-size: 100%;
	min-block-size: 0;
	box-sizing: border-box;
}
.form__title {
	margin: 0;
	overflow: hidden;
	font-size: var(--sky-text-heading);
	white-space: nowrap;
	text-overflow: ellipsis;
}
.form__body {
	flex: 1;
}
.form__fields {
	display: grid;
	gap: var(--sky-space-3);
	padding-block-end: var(--sky-space-1);
}
@container reminder-form (min-inline-size: 760px) {
	.form__fields {
		grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
	}
	.form__field--wide {
		grid-column: 1 / -1;
	}
}
.form__field {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
	min-inline-size: 0;
}
.form__field h3 {
	margin: 0;
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
/* A text field grows along a row, and this is a column. */
.form__field .text-field {
	flex: none;
}
.form__time {
	font-size: var(--sky-text-title);
	font-weight: var(--sky-weight-bold);
	font-variant-numeric: tabular-nums;
	line-height: 1.1;
}
.form__time--wrong {
	color: var(--sky-danger);
}
.form__pad {
	display: grid;
	grid-template-columns: repeat(3, minmax(0, 1fr));
	gap: var(--sky-space-1);
	max-inline-size: 420px;
}
.form__weeks {
	display: flex;
	gap: var(--sky-hit-gap);
}
.form__ask {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--sky-hit-gap);
	font-size: var(--sky-text-body);
}
.form__failure,
.form__hint {
	margin: 0;
	padding: var(--sky-space-1) var(--sky-space-2);
	border-radius: var(--sky-radius-s);
	background: var(--sky-warning-bg);
	color: var(--sky-warning-text);
	font-size: var(--sky-text-body);
}
.form__actions {
	display: flex;
	flex-wrap: wrap;
	justify-content: flex-end;
	gap: var(--sky-hit-gap);
	/* Clear of the frame's own buttons below. */
	padding-block-end: var(--sky-space-2);
}
.form__cancel {
	margin-inline-end: auto;
}
/* A low place, such as the shared zone: the buttons go beside the title and leave the rest to the fields. */
@container reminder-form (min-inline-size: 760px) and (max-block-size: 480px) {
	.form__title {
		max-inline-size: 45%;
		line-height: var(--sky-hit-min);
	}
	.form__actions {
		position: absolute;
		inset-block-start: 0;
		inset-inline-end: 0;
		flex-wrap: nowrap;
		padding-block-end: 0;
	}
}
</style>
