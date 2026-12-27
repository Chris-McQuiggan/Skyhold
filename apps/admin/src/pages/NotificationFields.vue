<script setup lang="ts">
/**
 * The `notifications` section of config.jsonc: how long alarms ring and when they ring again,
 * whether the notification center keeps the doorbell (ADR-044), and how long each severity shows
 * before it times out into the center (ADR-038). A setting at its default is left out of the
 * file, and so is the section while it is empty. Any order of timeouts is allowed: the
 * administrator decides.
 */
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { NotificationsSection } from "@skyhold/shell/admin-contract";
import DurationField from "./DurationField.vue";

const section = defineModel<NotificationsSection | undefined>();
const { t } = useI18n();

/** One setting of a group of the section; undefined is its default. */
function field<
	G extends keyof NotificationsSection,
	K extends keyof NonNullable<NotificationsSection[G]>,
>(group: G, key: K) {
	type Value = NonNullable<NotificationsSection[G]>[K];
	return computed<Value | undefined>({
		get: () => (section.value?.[group] as Record<K, Value> | undefined)?.[key],
		set: (value) => {
			const values: Partial<Record<K, Value>> = { ...section.value?.[group] };
			if (value === undefined) delete values[key];
			else values[key] = value;
			const next: NotificationsSection = { ...section.value };
			if (Object.keys(values).length)
				next[group] = values as NotificationsSection[G];
			else delete next[group];
			section.value = Object.keys(next).length ? next : undefined;
		},
	});
}

/** The defaults (ADR-038, ADR-044), as config.jsonc writes them. */
const TIMEOUTS = {
	info: "5s",
	notice: "5m",
	alarm: "10m",
	interrupt: "10m",
} as const;
const RING_AGAIN = "5m";

const rows = (Object.keys(TIMEOUTS) as Array<keyof typeof TIMEOUTS>).map(
	(urgency) => ({
		urgency,
		fallback: TIMEOUTS[urgency],
		value: field("timeouts", urgency),
	}),
);
const ringFor = field("alarms", "ringFor");
const ringAgainAfter = field("alarms", "ringAgainAfter");
const interrupts = field("center", "interrupts");
const keepInterrupts = computed({
	get: () => interrupts.value ?? true,
	set: (keep) => {
		interrupts.value = keep ? undefined : false;
	},
});
</script>

<template>
	<h3>{{ t("config.notifications.alarms.title") }}</h3>
	<p class="muted">{{ t("config.notifications.alarms.intro") }}</p>
	<DurationField
		v-model="ringFor"
		data-alarm="ring-for"
		:label="t('config.notifications.alarms.ringFor')"
		:fallback="false"
		:fallback-label="t('config.notifications.alarms.untilDismissed')"
		:after-label="t('config.notifications.alarms.forTime')"
		start="10m"
	/>
	<!-- Only an alarm that goes quiet can ring again. -->
	<DurationField
		v-if="typeof ringFor === 'string'"
		v-model="ringAgainAfter"
		data-alarm="ring-again"
		:label="t('config.notifications.alarms.ringAgain')"
		:fallback="RING_AGAIN"
		:after-label="t('config.notifications.after')"
		:never-label="t('config.notifications.alarms.notAgain')"
	/>

	<h3>{{ t("config.notifications.center.title") }}</h3>
	<label class="check">
		<input v-model="keepInterrupts" type="checkbox" data-keep-interrupts />
		<span>{{ t("config.notifications.center.interrupts") }}</span>
	</label>
	<p class="muted">{{ t("config.notifications.center.hint") }}</p>

	<h3>{{ t("config.notifications.timeouts") }}</h3>
	<p class="muted">{{ t("config.notifications.intro") }}</p>
	<DurationField
		v-for="row in rows"
		:key="row.urgency"
		v-model="row.value.value"
		:data-timeout="row.urgency"
		:label="t(`config.notifications.${row.urgency}`)"
		:fallback="row.fallback"
		:after-label="t('config.notifications.after')"
		:never-label="t('config.notifications.never')"
	/>
	<p class="muted">{{ t("config.notifications.order") }}</p>
</template>
