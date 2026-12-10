<script setup lang="ts">
/**
 * The AGPL notice on every page, sign-in included: the code's repository and the running version.
 * The link is `repository.url` in the root package.json, so a fork that changes that field points
 * its users at its own source, as AGPL section 13 requires of a modified version used remotely.
 */
import { useI18n } from "vue-i18n";
import { repository, version } from "../../../package.json";

const { t } = useI18n();
</script>

<template>
	<footer class="source-notice muted" data-source-notice>
		<a :href="repository.url" target="_blank" rel="noopener">{{
			t("source.link")
		}}</a>
		·
		{{ t("source.notice", { version }) }}
	</footer>
</template>
