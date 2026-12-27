<script setup lang="ts">
/**
 * A time in config.jsonc that is its default (left out of the file), a number with its unit
 * (written as `"30s"`, `"10m"` or `"2h"`), or never (false).
 */
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { TimeoutSetting } from "@skyhold/shell/admin-contract";

const props = defineProps<{
	label: string;
	/** The default, as config.jsonc writes it; false when that is never. */
	fallback: TimeoutSetting;
	/** What the default is called when it is never. */
	fallbackLabel?: string;
	afterLabel: string;
	/** What false is called; not offered when it is the default. */
	neverLabel?: string;
	/** Where a set time starts when the default is never. */
	start?: string;
}>();
const model = defineModel<TimeoutSetting | undefined>();
const { t } = useI18n();

type Mode = "default" | "after" | "never";
type Unit = "s" | "m" | "h";
const UNITS: Unit[] = ["s", "m", "h"];

/** `"10m"` as its number and unit; null for a value that is not a time. */
function split(
	value: TimeoutSetting | undefined,
): { amount: number; unit: Unit } | null {
	const m = /^(\d+)([smh])$/.exec(typeof value === "string" ? value : "");
	return m ? { amount: Number(m[1]), unit: m[2] as Unit } : null;
}

const defaultText = computed(() => {
	const d = split(props.fallback);
	return t("config.notifications.default", {
		time: d
			? t(`config.notifications.units.${d.unit}`, d.amount)
			: (props.fallbackLabel ?? ""),
	});
});
const mode = computed<Mode>({
	get: () => {
		if (model.value === undefined) return "default";
		if (model.value === false)
			return props.fallback === false ? "default" : "never";
		return "after";
	},
	set: (m) => {
		if (m === "default") model.value = undefined;
		else if (m === "never") model.value = false;
		else if (typeof model.value !== "string")
			model.value = props.fallback || props.start || "10m";
	},
});
/** The number of a set time; a cleared box keeps the last valid one. */
const amount = computed<number | "">({
	get: () => split(model.value)?.amount ?? "",
	set: (value) => {
		if (typeof value !== "number" || Number.isNaN(value)) return;
		model.value = `${value}${split(model.value)?.unit ?? "m"}`;
	},
});
const unit = computed<Unit>({
	get: () => split(model.value)?.unit ?? "m",
	set: (u) => {
		model.value = `${split(model.value)?.amount ?? 1}${u}`;
	},
});
</script>

<template>
	<div>
		<label>
			<span>{{ label }}</span>
			<select v-model="mode">
				<option value="default">{{ defaultText }}</option>
				<option value="after">{{ afterLabel }}</option>
				<option v-if="fallback !== false" value="never">
					{{ neverLabel }}
				</option>
			</select>
		</label>
		<div v-if="mode === 'after'" class="duration">
			<label>
				<span>{{ t("config.notifications.amount") }}</span>
				<input
					v-model.number="amount"
					type="number"
					min="1"
					step="1"
					data-amount
				/>
			</label>
			<label>
				<span>{{ t("config.notifications.unit") }}</span>
				<select v-model="unit" data-unit>
					<option v-for="u in UNITS" :key="u" :value="u">
						{{ t(`config.notifications.unitNames.${u}`) }}
					</option>
				</select>
			</label>
		</div>
	</div>
</template>

<style scoped>
.duration {
	display: flex;
	gap: 0.75rem;
	flex-wrap: wrap;
}
</style>
