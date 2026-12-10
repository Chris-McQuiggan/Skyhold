<script setup lang="ts">
/** An instance's level adjustment for the sound it plays on the hub (ADR-036). */
import { useI18n } from "vue-i18n";
import type { ConfigView } from "@skyhold/shell/admin-contract";

defineProps<{
	instanceId: string;
	/** Why the hub cannot apply the level to this instance's sound. */
	problem?: ConfigView["soundControl"][string];
}>();
/** In percent; absent is 100, no change. */
const level = defineModel<number>();
const { t } = useI18n();

/** A level typed in; empty or 100 is none. */
function setLevel(raw: string) {
	const n = Math.round(Number(raw));
	level.value =
		raw.trim() === "" || !Number.isFinite(n) || n === 100
			? undefined
			: Math.min(200, Math.max(25, n));
}
</script>

<template>
	<details class="fold" data-part="level">
		<summary>{{ t("config.level.title") }}</summary>
		<div data-level>
			<label :for="`level-${instanceId}`">{{ t("config.level.label") }}</label>
			<input
				:id="`level-${instanceId}`"
				type="number"
				inputmode="numeric"
				min="25"
				max="200"
				step="5"
				:value="level ?? 100"
				:aria-describedby="`level-${instanceId}-hint`"
				data-level-field
				@change="setLevel(($event.target as HTMLInputElement).value)"
			/>
			<p :id="`level-${instanceId}-hint`" class="muted">
				{{ t("config.level.hint") }}
			</p>
			<p v-if="problem" class="error" role="status" data-level-problem>
				{{ t(`config.level.${problem}`) }}
			</p>
		</div>
	</details>
</template>
