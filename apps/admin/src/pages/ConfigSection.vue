<script setup lang="ts">
/**
 * One section of the Configuration page: it folds away, and says when it has changes that are
 * not saved yet, folded or not.
 */
import { useI18n } from "vue-i18n";

defineProps<{ title: string; changed?: boolean; open?: boolean }>();
const { t } = useI18n();
</script>

<template>
	<details class="card section" :class="{ changed }" :open="open">
		<summary>
			<h2>{{ title }}</h2>
			<span v-if="changed" class="unsaved">{{ t("config.unsaved") }}</span>
		</summary>
		<slot />
	</details>
</template>
