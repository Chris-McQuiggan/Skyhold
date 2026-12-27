<script setup lang="ts">
/**
 * The notification center (design 4.4, ADR-038), opened from Apps beside Wi-Fi. It lists the
 * notifications showing now, which can be dismissed here, and every one that has ended, newest
 * first, until it is archived. Opening it, and anything that ends while it is open, marks the
 * unattended ones as seen, which clears the badge on Apps and on the center's button.
 */
import {
	isTimerAlarm,
	type ActiveNotification,
	type NotificationHistory,
	type NotificationRecord,
	type Urgency,
} from "@skyhold/core";
import { SkyButton, SkyDialog, SkyIcon } from "@skyhold/ui-kit";
import { computed, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../bridge/useCore";
import { useSettings } from "../settings";
import { formatShortDate, formatTime, useNow } from "../time";

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const invoke = useInvoke();
const settings = useSettings();
const now = useNow();
const active = useCoreState<ActiveNotification[]>("notifications.active", []);
const history = useCoreState<NotificationHistory>("notifications.history", {
	items: [],
	unseen: 0,
});

// Info toasts raised from the screen confirm what someone just did, and a finished timer shows
// where the timers are until it is stopped; neither is listed.
const showing = computed(() =>
	active.value.filter(
		(n) => !(n.urgency === "info" && n.channel === "ui") && !isTimerAlarm(n),
	),
);
const empty = computed(
	() => !showing.value.length && !history.value.items.length,
);

watch(
	() => [props.open, history.value.unseen] as const,
	([open, unseen]) => open && unseen > 0 && void invoke("notify.seen", {}),
	{ immediate: true },
);

const ICON: Record<Urgency, string> = {
	info: "info",
	notice: "bell",
	alarm: "alert",
	interrupt: "bell",
};
type Entry = Pick<NotificationRecord, "title" | "key" | "source">;
/** The panel words its own notifications from their key, as the cards do. */
function titleOf(n: Entry): string {
	if (n.key === "core:lag" && n.source === "core:watchdog")
		return t("notifications.coreSlow");
	return n.title;
}
/** Today's as a time; earlier ones with their day. */
function when(ms: number): string {
	const instant = Temporal.Instant.fromEpochMilliseconds(ms);
	const { locale, timeZone } = settings.value;
	const time = formatTime(instant, locale, timeZone);
	const day = (i: Temporal.Instant) =>
		i.toZonedDateTimeISO(timeZone).toPlainDate();
	return Temporal.PlainDate.compare(day(instant), day(now.value)) === 0
		? time
		: t("notifications.center.dayTime", {
				day: formatShortDate(instant, locale, timeZone),
				time,
			});
}
function status(r: NotificationRecord): string {
	if (r.unattended)
		return r.downgradedAt !== undefined
			? t("notifications.center.unanswered")
			: t("notifications.center.timedOut");
	return r.ended === "acted"
		? t("notifications.center.done")
		: t("notifications.center.dismissed");
}

const dismiss = (n: ActiveNotification) =>
	invoke("notify.dismiss", { id: n.id });
const archive = (r: NotificationRecord) =>
	invoke("notify.archive", { id: r.id });
const archiveAll = () => invoke("notify.archive", {});
</script>

<template>
	<SkyDialog
		:open="open"
		:title="t('notifications.center.title')"
		@close="emit('close')"
	>
		<p v-if="empty" class="center__empty">
			{{ t("notifications.center.none") }}
		</p>
		<section v-if="showing.length" class="center__group">
			<h3>{{ t("notifications.center.now") }}</h3>
			<ul class="center__list">
				<li
					v-for="n in showing"
					:key="n.id"
					class="center__item"
					data-center="active"
				>
					<SkyIcon :name="ICON[n.urgency]" :size="28" />
					<div class="center__text">
						<strong>{{ titleOf(n) }}</strong>
						<span v-if="n.body">{{ n.body }}</span>
						<time>{{ when(n.raisedAt) }}</time>
					</div>
					<SkyButton :label="t('notifications.dismiss')" @click="dismiss(n)" />
				</li>
			</ul>
		</section>
		<section v-if="history.items.length" class="center__group">
			<h3>{{ t("notifications.center.earlier") }}</h3>
			<ul class="center__list">
				<li
					v-for="r in history.items"
					:key="r.id"
					class="center__item"
					:class="{ 'center__item--unattended': r.unattended }"
					data-center="ended"
				>
					<SkyIcon :name="ICON[r.urgency]" :size="28" />
					<div class="center__text">
						<strong>{{ titleOf(r) }}</strong>
						<span v-if="r.body">{{ r.body }}</span>
						<span class="center__meta">
							<time>{{ when(r.raisedAt) }}</time> · {{ status(r) }}
						</span>
					</div>
					<SkyButton
						icon="archive"
						:label="t('notifications.center.archive')"
						@click="archive(r)"
					/>
				</li>
			</ul>
		</section>
		<template #actions>
			<SkyButton
				v-if="history.items.length"
				:label="t('notifications.center.archiveAll')"
				data-center="archive-all"
				@click="archiveAll"
			/>
			<SkyButton
				variant="primary"
				:label="t('common.close')"
				@click="emit('close')"
			/>
		</template>
	</SkyDialog>
</template>

<style scoped>
.center__empty {
	margin: 0;
	color: var(--sky-text-muted);
}
.center__group h3 {
	margin: 0 0 var(--sky-space-2);
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
.center__group + .center__group {
	margin-block-start: var(--sky-space-3);
}
.center__list {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
	margin: 0;
	padding: 0;
	list-style: none;
}
.center__item {
	display: flex;
	align-items: center;
	gap: var(--sky-space-2);
	padding: var(--sky-space-2);
	border-radius: var(--sky-radius-m);
	background: var(--sky-surface);
}
.center__item--unattended {
	border-inline-start: 4px solid var(--sky-shared);
}
.center__text {
	flex: 1;
	display: flex;
	flex-direction: column;
	min-inline-size: 0;
}
.center__text time,
.center__meta {
	font-variant-numeric: tabular-nums;
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
</style>
