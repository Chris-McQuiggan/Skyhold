<script setup lang="ts">
/** The age of a page's oldest last-known data (design 9); nothing while its sources work. */
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { formatAge } from "../../capabilities";
import { useSettings } from "../../settings";
import { useNow } from "../../time";

const props = defineProps<{
	items: ReadonlyArray<{ staleSince: number | null }>;
}>();
const { t } = useI18n();
const settings = useSettings();
const now = useNow();
const since = computed(() => {
	const ages = props.items
		.map((i) => i.staleSince)
		.filter((a): a is number => a !== null);
	const oldest = ages.length ? Math.min(...ages) : null;
	// A provider that still publishes while one of its sources fails is not last-known data.
	return oldest !== null && now.value.epochMilliseconds - oldest >= 60_000
		? oldest
		: null;
});
</script>

<template>
	<span v-if="since !== null" class="age" data-commute-age>{{
		t("data.updated", {
			age: formatAge(since, now.epochMilliseconds, settings.locale),
		})
	}}</span>
</template>

<style scoped>
.age {
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
</style>
