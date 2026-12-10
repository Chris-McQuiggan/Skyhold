<script setup lang="ts">
/**
 * An instance's memory figures (ADR-035): its own, set here, or its plugin's, shown as the
 * placeholders.
 */
import { useI18n } from "vue-i18n";
import type { PluginEntry } from "@skyhold/shell/admin-contract";

defineProps<{
	instanceId: string;
	/** The figures that apply unless set here, as the hub works them out. */
	declared: { limitMb?: number; warnMb?: number };
}>();
const memory = defineModel<PluginEntry["memory"]>();
const { t } = useI18n();

/** A figure typed in; empty is the plugin's. */
function setMemory(key: "limitMb" | "warnMb", raw: string) {
	const next = { ...memory.value };
	const n = Number(raw);
	if (raw.trim() === "" || !Number.isFinite(n)) delete next[key];
	else next[key] = Math.round(n);
	memory.value = Object.keys(next).length ? next : undefined;
}
</script>

<template>
	<details class="fold" data-part="memory">
		<summary>{{ t("config.memory.title") }}</summary>
		<div data-memory>
			<div v-for="key in ['limitMb', 'warnMb'] as const" :key="key">
				<label :for="`memory-${instanceId}-${key}`">{{
					t(`config.memory.${key}`)
				}}</label>
				<input
					:id="`memory-${instanceId}-${key}`"
					type="number"
					inputmode="numeric"
					min="16"
					step="1"
					:value="memory?.[key] ?? ''"
					:placeholder="String(declared[key] ?? '')"
					:aria-describedby="`memory-${instanceId}-hint`"
					:data-memory-field="key"
					@change="setMemory(key, ($event.target as HTMLInputElement).value)"
				/>
			</div>
			<p :id="`memory-${instanceId}-hint`" class="muted">
				{{ t("config.memory.hint") }}
			</p>
		</div>
	</details>
</template>
