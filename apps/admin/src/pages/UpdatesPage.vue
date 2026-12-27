<script setup lang="ts">
/**
 * Updates (R6, ADR-026, ADR-045): Skyhold's own, whose only path is the helper's, and the operating
 * system's, which Debian installs by itself and this page only reports, with Reboot when needed.
 *
 * Installing downloads, checks, installs and restarts. The page follows each step, and reloads
 * when the hub is back.
 */
import OsUpdates from "./OsUpdates.vue";
import UpdateActivity from "./UpdateActivity.vue";
import UpdateSource from "./UpdateSource.vue";
import { computed, onMounted } from "vue";
import { useI18n } from "vue-i18n";
import { op } from "../api";
import { formatBytes, formatTime, saysText } from "../i18n";
import { isAway, useRestart } from "../restart";
import { useAction, useOp } from "../use";

const { t } = useI18n();
const { data, error, load } = useOp("updates.status");
const action = useAction();
const checking = useAction();
const restart = useRestart();
const working = computed(
	() =>
		action.busy.value ||
		checking.busy.value ||
		restart.following.value ||
		!!data.value?.busy,
);
const phase = computed(() => {
	if (restart.away.value) return "restarting";
	if (data.value?.phase) return data.value.phase;
	if (checking.busy.value) return "checking";
	return restart.following.value ? "starting" : undefined;
});

/** Show each step until another version answers. */
function follow() {
	const before = data.value?.installed;
	restart.follow(async () => {
		const now = await op("updates.status");
		data.value = now;
		if (now.installed !== before) return "restarted";
		return now.busy ? "busy" : "waiting";
	});
}
onMounted(async () => {
	await load();
	// Opened, or reloaded, while an install is under way.
	if (data.value?.busy) follow();
});

async function check() {
	const r = await checking.run(() => op("updates.check"));
	if (r) data.value = r;
}
async function change(name: "updates.install" | "updates.rollback") {
	await action.run(async () => {
		try {
			// Runs until the hub restarts, which may end the connection before it answers.
			const done = op(name);
			follow();
			await done;
		} catch (e) {
			if (!isAway(e)) throw e;
		}
	});
	if (action.error.value) {
		restart.stop();
		await load();
	}
}
async function skip(version: string, on: boolean) {
	const r = await action.run(() => op("updates.skip", { version, skip: on }));
	if (r) data.value = r;
}
</script>

<template>
	<h1>{{ t("nav.updates") }}</h1>
	<p v-if="error" class="error">{{ error }}</p>
	<div v-if="data" class="card">
		<p>{{ t("updates.installed", { version: data.installed }) }}</p>
		<p>{{ t("updates.checked", { at: formatTime(data.checkedAt) }) }}</p>
		<template v-if="data.available">
			<p class="ok">
				{{ t("updates.available", { version: data.version ?? "" }) }}
			</p>
			<p v-if="data.downloaded" class="muted">{{ t("updates.downloaded") }}</p>
			<p v-else-if="data.sizeBytes" class="muted" data-update-size>
				{{ t("updates.size", { size: formatBytes(data.sizeBytes) }) }}
			</p>
			<p v-if="data.skipped" class="muted">{{ t("updates.skipped") }}</p>
			<details v-if="data.notes">
				<summary>{{ t("updates.notes") }}</summary>
				<p class="notes">{{ data.notes }}</p>
			</details>
		</template>
		<p v-else-if="data.checkedAt">{{ t("updates.upToDate") }}</p>
		<UpdateActivity
			:phase="phase"
			:received="data.receivedBytes"
			:size="data.sizeBytes"
		/>
		<button type="button" :disabled="working" @click="check">
			{{ t("updates.check") }}
		</button>
		<button
			type="button"
			class="primary"
			data-install
			:disabled="!data.available || !data.canInstall || working"
			@click="change('updates.install')"
		>
			{{
				data.downloaded ? t("updates.install") : t("updates.downloadAndInstall")
			}}
		</button>
		<button
			v-if="data.available && data.version"
			type="button"
			data-skip
			:disabled="working"
			@click="skip(data.version, !data.skipped)"
		>
			{{ data.skipped ? t("updates.unskip") : t("updates.skip") }}
		</button>
		<button
			v-if="data.canRollback"
			type="button"
			:disabled="working"
			@click="change('updates.rollback')"
		>
			{{ t("updates.rollback") }}
		</button>
		<p
			v-if="data.available && !data.canInstall && !data.problem && !working"
			class="muted"
		>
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
	<p
		v-if="action.error.value || checking.error.value"
		class="error"
		role="alert"
	>
		{{ action.error.value || checking.error.value }}
	</p>
</template>

<style scoped>
.notes {
	white-space: pre-wrap;
	max-block-size: 20rem;
	overflow: auto;
}
</style>
