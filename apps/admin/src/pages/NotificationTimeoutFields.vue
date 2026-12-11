<script setup lang="ts">
/**
 * How long notifications show before they time out into the panel's notification center
 * (`notifications.timeouts` in config.jsonc, ADR-038). Each severity is its default (left out of
 * the file), a number with its unit (seconds, minutes or hours, written as `"30s"`, `"10m"` or
 * `"2h"`), or never (false). The section is left out while it is empty. Any order is allowed: the
 * administrator decides.
 */
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type {
	NotificationsSection,
	TimeoutSetting,
} from "@skyhold/shell/admin-contract";

const section = defineModel<NotificationsSection | undefined>();
const { t } = useI18n();

type Urgency = "info" | "notice" | "alarm" | "interrupt";
type Mode = "default" | "after" | "never";
type Unit = "s" | "m" | "h";
const UNITS: Unit[] = ["s", "m", "h"];

/** `"10m"` as its number and unit. */
function split(value: string): { amount: number; unit: Unit } | null {
	const m = /^(\d+)([smh])$/.exec(value);
	return m ? { amount: Number(m[1]), unit: m[2] as Unit } : null;
}

/** One urgency's timeout: undefined is the default, false is never. */
function field(urgency: Urgency) {
	return computed<TimeoutSetting | undefined>({
		get: () => section.value?.timeouts?.[urgency],
		set: (value) => {
			const next = { ...section.value?.timeouts };
			if (value === undefined) delete next[urgency];
			else next[urgency] = value;
			const rest = { ...section.value };
			delete rest.timeouts;
			const updated: NotificationsSection = Object.keys(next).length
				? { ...rest, timeouts: next }
				: rest;
			section.value = Object.keys(updated).length ? updated : undefined;
		},
	});
}
/** The field as a choice of the default, a set time, or never. */
function mode(model: ReturnType<typeof field>, start: string) {
	return computed<Mode>({
		get: () =>
			model.value === undefined
				? "default"
				: model.value === false
					? "never"
					: "after",
		set: (m) => {
			model.value =
				m === "default"
					? undefined
					: m === "never"
						? false
						: typeof model.value === "string"
							? model.value
							: start;
		},
	});
}
/** The number of a set time; a cleared box keeps the last valid one. */
function amount(model: ReturnType<typeof field>) {
	return computed<number | "">({
		get: () =>
			typeof model.value === "string" ? (split(model.value)?.amount ?? "") : "",
		set: (value) => {
			if (typeof value !== "number" || Number.isNaN(value)) return;
			const unit =
				typeof model.value === "string" ? split(model.value)?.unit : undefined;
			model.value = `${value}${unit ?? "m"}`;
		},
	});
}
/** The unit of a set time. */
function unit(model: ReturnType<typeof field>) {
	return computed<Unit>({
		get: () =>
			(typeof model.value === "string" ? split(model.value)?.unit : null) ??
			"m",
		set: (u) => {
			const n =
				typeof model.value === "string" ? split(model.value)?.amount : null;
			model.value = `${n ?? 1}${u}`;
		},
	});
}

/** The defaults (ADR-038), as config.jsonc writes them. */
const DEFAULTS: Record<Urgency, string> = {
	info: "5s",
	notice: "5m",
	alarm: "10m",
	interrupt: "10m",
};
const rows = (Object.keys(DEFAULTS) as Urgency[]).map((urgency) => {
	const model = field(urgency);
	const fallback = split(DEFAULTS[urgency])!;
	return {
		urgency,
		fallback,
		mode: mode(model, DEFAULTS[urgency]),
		amount: amount(model),
		unit: unit(model),
	};
});
</script>

<template>
	<p class="muted">{{ t("config.notifications.intro") }}</p>
	<div v-for="row in rows" :key="row.urgency" :data-timeout="row.urgency">
		<label>
			<span>{{ t(`config.notifications.${row.urgency}`) }}</span>
			<select v-model="row.mode.value">
				<option value="default">
					{{
						t("config.notifications.default", {
							time: t(
								`config.notifications.units.${row.fallback.unit}`,
								row.fallback.amount,
							),
						})
					}}
				</option>
				<option value="after">{{ t("config.notifications.after") }}</option>
				<option value="never">{{ t("config.notifications.never") }}</option>
			</select>
		</label>
		<div v-if="row.mode.value === 'after'" class="timeout">
			<label>
				<span>{{ t("config.notifications.amount") }}</span>
				<input
					v-model.number="row.amount.value"
					type="number"
					min="1"
					step="1"
					data-amount
				/>
			</label>
			<label>
				<span>{{ t("config.notifications.unit") }}</span>
				<select v-model="row.unit.value" data-unit>
					<option v-for="u in UNITS" :key="u" :value="u">
						{{ t(`config.notifications.unitNames.${u}`) }}
					</option>
				</select>
			</label>
		</div>
	</div>
	<p class="muted">{{ t("config.notifications.order") }}</p>
</template>

<style scoped>
.timeout {
	display: flex;
	gap: 0.75rem;
	flex-wrap: wrap;
}
</style>
