<script setup lang="ts">
/**
 * Updates (R6, ADR-026): Skyhold's own, whose only path is the helper's, and the operating
 * system's, which Debian installs by itself and this page only reports, with Reboot when needed.
 */
import OsUpdates from "./OsUpdates.vue";
import UpdateSource from "./UpdateSource.vue";
import { onMounted } from "vue";
import { useI18n } from "vue-i18n";
import { op } from "../api";
import { formatTime, saysText } from "../i18n";
import { useAction, useOp } from "../use";

const { t } = useI18n();
const { data, error, load } = useOp("updates.status");
const action = useAction();
onMounted(load);
async function check() {
	const r = await action.run(() => op("updates.check"));
	if (r) data.value = r;
}
const install = () =>
	action.run(
		() => op("updates.install"),
		() => t("updates.installing"),
	);
const rollback = () =>
	action.run(
		() => op("updates.rollback"),
		() => t("updates.rollingBack"),
	);
</script>

<template>
	<h1>{{ t("nav.updates") }}</h1>
	<p v-if="error" class="error">{{ error }}</p>
	<div v-if="data" class="card">
		<p>{{ t("updates.installed", { version: data.installed }) }}</p>
		<p>{{ t("updates.checked", { at: formatTime(data.checkedAt) }) }}</p>
		<p v-if="data.available" class="ok">
			{{ t("updates.available", { version: data.version ?? "" }) }}
		</p>
		<p v-else-if="data.checkedAt">{{ t("updates.upToDate") }}</p>
		<button type="button" :disabled="action.busy.value" @click="check">
			{{ t("updates.check") }}
		</button>
		<button
			type="button"
			class="primary"
			:disabled="!data.available || !data.canInstall || action.busy.value"
			@click="install"
		>
			{{ t("updates.install") }}
		</button>
		<button
			v-if="data.canRollback"
			type="button"
			:disabled="action.busy.value"
			@click="rollback"
		>
			{{ t("updates.rollback") }}
		</button>
		<p v-if="data.available && !data.canInstall" class="muted">
			{{ t("updates.noHelper") }}
		</p>
		<p class="muted" data-update-from>
			{{ t("updates.from", { repository: data.repository }) }}
		</p>
		<p v-if="data.problem" class="error">
			{{ saysText(data.problemSays, data.problem) }}
		</p>
	</div>
	<UpdateSource
		v-if="data"
		:default-repository="data.defaultRepository"
		@changed="load"
	/>
	<OsUpdates />
	<p v-if="action.error.value" class="error" role="alert">
		{{ action.error.value }}
	</p>
	<p v-if="action.result.value" class="ok" role="status">
		{{ action.result.value }}
	</p>
</template>
