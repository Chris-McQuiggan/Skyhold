<script setup lang="ts">
/**
 * When the panel dims and turns off (`displayPower` in config.jsonc). A field at its default is
 * left out of the file, and so is the section while it is empty.
 */
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { ActivitySource } from "@skyhold/core";
import type { DisplayPowerSection } from "@skyhold/shell/admin-contract";

const power = defineModel<DisplayPowerSection | undefined>();
const { t } = useI18n();

/** One field of the section. */
function powerField<K extends keyof DisplayPowerSection>(key: K) {
	return computed<DisplayPowerSection[K]>({
		get: () => power.value?.[key],
		set: (value) => {
			const next: DisplayPowerSection = { ...power.value, [key]: value };
			if (value === undefined) delete next[key];
			power.value = Object.keys(next).length ? next : undefined;
		},
	});
}
type Mode = "default" | "after" | "never";
/** A minutes field as a choice of the default, a number of minutes, or never. */
function minutesMode(
	field: ReturnType<typeof powerField<"offAfterMinutes">>,
	start: number,
) {
	return computed<Mode>({
		get: () =>
			field.value === undefined
				? "default"
				: field.value === false
					? "never"
					: "after",
		set: (mode) => {
			field.value =
				mode === "default"
					? undefined
					: mode === "never"
						? false
						: typeof field.value === "number"
							? field.value
							: start;
		},
	});
}
const offAfter = powerField("offAfterMinutes");
const offMode = minutesMode(offAfter, 5);
const dimAfter = powerField("dimAfterMinutes");
const dimMode = minutesMode(dimAfter, 4);
const dimBrightness = powerField("dimBrightness");
const wakeGuard = powerField("wakeGuardSeconds");
/** The core's default (`DEFAULT_IDLE_POLICY.wakeGuardMs`), left out of the file. */
const WAKE_GUARD_DEFAULT = 2.5;
const activity = powerField("activity");
const ALL_SOURCES: ActivitySource[] = ["presence", "touch"];
function counts(source: ActivitySource) {
	return computed({
		get: () => (activity.value ?? ALL_SOURCES).includes(source),
		set: (on: boolean) => {
			const now = new Set(activity.value ?? ALL_SOURCES);
			if (on) now.add(source);
			else now.delete(source);
			const list = ALL_SOURCES.filter((s) => now.has(s));
			// Both is the default, so it is left out of the file.
			activity.value = list.length === ALL_SOURCES.length ? undefined : list;
		},
	});
}
const presenceCounts = counts("presence");
const touchCounts = counts("touch");
</script>

<template>
	<p class="muted">{{ t("config.powerIntro") }}</p>
	<label>
		<span>{{ t("config.powerOff") }}</span>
		<select v-model="offMode">
			<option value="default">{{ t("config.powerOffDefault") }}</option>
			<option value="after">{{ t("config.powerAfter") }}</option>
			<option value="never">{{ t("config.powerNever") }}</option>
		</select>
	</label>
	<label v-if="offMode === 'after'">
		<span>{{ t("config.powerMinutes") }}</span>
		<input v-model.number="offAfter" type="number" min="1" max="1440" />
	</label>
	<fieldset>
		<legend>{{ t("config.powerActivity") }}</legend>
		<label
			><input v-model="presenceCounts" type="checkbox" />
			{{ t("config.powerPresence") }}</label
		>
		<label
			><input v-model="touchCounts" type="checkbox" />
			{{ t("config.powerTouch") }}</label
		>
	</fieldset>
	<p v-if="!touchCounts" class="muted">
		{{ t("config.powerPresenceOnly") }}
	</p>
	<label>
		<span>{{ t("config.powerDim") }}</span>
		<select v-model="dimMode">
			<option value="default">{{ t("config.powerDimDefault") }}</option>
			<option value="after">{{ t("config.powerAfter") }}</option>
			<option value="never">{{ t("config.powerNever") }}</option>
		</select>
	</label>
	<label v-if="dimMode === 'after'">
		<span>{{ t("config.powerMinutes") }}</span>
		<input v-model.number="dimAfter" type="number" min="1" max="1440" />
	</label>
	<label v-if="dimMode !== 'never'">
		<span>{{ t("config.powerDimBrightness") }}</span>
		<input
			:value="dimBrightness ?? 30"
			type="number"
			min="1"
			max="99"
			@change="
				dimBrightness =
					($event.target as HTMLInputElement).valueAsNumber === 30
						? undefined
						: ($event.target as HTMLInputElement).valueAsNumber
			"
		/>
	</label>
	<label>
		<span>{{ t("config.powerWakeGuard") }}</span>
		<input
			:value="wakeGuard ?? WAKE_GUARD_DEFAULT"
			type="number"
			min="0"
			max="10"
			step="0.5"
			@change="
				wakeGuard =
					($event.target as HTMLInputElement).valueAsNumber ===
					WAKE_GUARD_DEFAULT
						? undefined
						: ($event.target as HTMLInputElement).valueAsNumber
			"
		/>
	</label>
	<p class="muted">{{ t("config.powerWakeGuardHelp") }}</p>
</template>
