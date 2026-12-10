<script setup lang="ts">
/**
 * What a plugin or one of its connections adds, and where its key and URL come from, each under
 * its own heading (from the plugin's manifest; ADR-031).
 */
import { useI18n } from "vue-i18n";

defineProps<{
	purpose?: string | undefined;
	help?: { text: string; url?: string } | undefined;
}>();
const { t } = useI18n();
</script>

<template>
	<dl v-if="purpose || help" class="about" data-about>
		<template v-if="purpose">
			<dt>{{ t("about.purpose") }}</dt>
			<dd data-purpose>{{ purpose }}</dd>
		</template>
		<template v-if="help">
			<dt>{{ t("about.help") }}</dt>
			<dd data-help>
				{{ help.text }}
				<a
					v-if="help.url"
					:href="help.url"
					target="_blank"
					rel="noopener noreferrer"
					>{{ t("about.more") }}</a
				>
			</dd>
		</template>
	</dl>
</template>

<style scoped>
.about {
	margin-block: 0.25rem 0.75rem;
}
.about dt {
	font-weight: 600;
	margin-block-start: 0.4rem;
}
.about dd {
	margin-inline-start: 0;
}
</style>
