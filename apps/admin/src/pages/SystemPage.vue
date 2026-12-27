<script setup lang="ts">
/** System: restart, reboot, diagnostics and storage housekeeping. */
import { onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import type { BackupUpload } from "@skyhold/shell/admin-contract";
import { download, op, uploadBackup } from "../api";
import { formatBytes, formatTime } from "../i18n";
import { useRestart } from "../restart";
import { useAction, useOp } from "../use";
import PasswordInput from "../PasswordInput.vue";

const { t } = useI18n();
const storage = useOp("storage.summary");
const action = useAction();
const backupStatus = useOp("backup.status");
onMounted(() => Promise.all([storage.load(), backupStatus.load()]));

const exportForm = reactive({ passphrase: "", confirm: "" });
const restoreForm = reactive({ passphrase: "", withoutCredentials: false });
const inspected = ref<BackupUpload | null>(null);
const restarting = ref(false);

function saveBackup() {
	if (exportForm.passphrase !== exportForm.confirm) {
		action.error.value = t("system.passphraseMismatch");
		return;
	}
	return action.run(
		() =>
			download("/api/download/backup", { passphrase: exportForm.passphrase }),
		() => t("system.downloaded"),
	);
}
async function chooseFile(event: Event) {
	const file = (event.target as HTMLInputElement).files?.[0];
	inspected.value = null;
	if (!file) return;
	const r = await action.run(() => uploadBackup(file));
	if (r) inspected.value = r;
}
async function restore() {
	const r = await action.run(() =>
		op("backup.restore", {
			uploadId: inspected.value!.uploadId,
			...(restoreForm.withoutCredentials
				? { withoutCredentials: true }
				: restoreForm.passphrase
					? { passphrase: restoreForm.passphrase }
					: {}),
		}),
	);
	if (r) restarting.value = true;
}
async function undo() {
	if (await action.run(() => op("backup.undoRestore"))) restarting.value = true;
}
const restarted = useRestart();
const restart = () =>
	action.run(
		() => op("system.restart").then(restarted.reloadWhenBack),
		() => t("system.restarting"),
	);
const reboot = () =>
	action.run(
		() => op("system.reboot").then(restarted.reloadWhenBack),
		() => t("system.rebooting"),
	);
const diagnostics = () =>
	action.run(
		() => download("/api/download/diagnostics"),
		() => t("system.downloaded"),
	);
async function compact() {
	if (
		await action.run(
			() => op("storage.compactDatabase"),
			() => t("system.compacted"),
		)
	)
		await storage.load();
}
async function prune() {
	const r = await action.run(() =>
		op("storage.pruneConfigHistory", { keep: 1 }),
	);
	if (r) {
		action.result.value = t("system.pruned", { count: r.removed });
		await storage.load();
	}
}
</script>

<template>
	<h1>{{ t("nav.system") }}</h1>
	<p v-if="action.error.value" class="error" role="alert">
		{{ action.error.value }}
	</p>
	<p v-if="action.result.value" class="ok" role="status">
		{{ action.result.value }}
	</p>
	<section class="card">
		<h2>{{ t("system.power") }}</h2>
		<button type="button" :disabled="action.busy.value" @click="restart">
			{{ t("system.restart") }}
		</button>
		<button
			type="button"
			class="danger"
			:disabled="action.busy.value"
			@click="reboot"
		>
			{{ t("system.reboot") }}
		</button>
	</section>
	<p v-if="restarting" class="banner" role="status">
		{{ t("system.restoreRestarting") }}
		<a href="/login">{{ t("login.submit") }}</a>
	</p>
	<section class="card">
		<h2>{{ t("system.backup") }}</h2>
		<p class="muted">{{ t("system.backupHint") }}</p>
		<form @submit.prevent="saveBackup">
			<label>
				<span>{{ t("system.passphrase") }}</span>
				<PasswordInput
					v-model="exportForm.passphrase"
					autocomplete="off"
					minlength="8"
					maxlength="256"
				/>
			</label>
			<label>
				<span>{{ t("system.passphraseAgain") }}</span>
				<PasswordInput v-model="exportForm.confirm" autocomplete="off" />
			</label>
			<button type="submit" :disabled="action.busy.value">
				{{ t("system.downloadBackup") }}
			</button>
		</form>
	</section>
	<section class="card">
		<h2>{{ t("system.restore") }}</h2>
		<p class="muted">{{ t("system.restoreHint") }}</p>
		<label>
			<span>{{ t("system.backupFile") }}</span>
			<input
				type="file"
				accept=".skybackup,application/gzip"
				@change="chooseFile"
			/>
		</label>
		<div v-if="inspected" class="card">
			<p>
				{{
					t("system.backupFrom", {
						host: inspected.summary.hostname,
						instance: inspected.summary.instanceId,
						at: formatTime(inspected.summary.createdAt),
						version: inspected.summary.appVersion,
					})
				}}
			</p>
			<ul>
				<li v-if="inspected.summary.settings">
					{{ t("system.contents.settings") }}
				</li>
				<li v-if="inspected.summary.layouts">
					{{ t("system.contents.layouts") }}
				</li>
				<li>
					{{
						t("system.contents.plugins", {
							count: inspected.summary.pluginInstances,
						})
					}}
				</li>
				<li>
					{{
						inspected.summary.credentialsIncluded
							? t("system.contents.credentials")
							: t("system.contents.noCredentials")
					}}
				</li>
			</ul>
			<template v-if="inspected.summary.credentialsIncluded">
				<label>
					<span>{{ t("system.passphrase") }}</span>
					<PasswordInput
						v-model="restoreForm.passphrase"
						autocomplete="off"
						:disabled="restoreForm.withoutCredentials"
					/>
				</label>
				<label>
					<input v-model="restoreForm.withoutCredentials" type="checkbox" />
					{{ t("system.withoutCredentials") }}
				</label>
			</template>
			<p class="banner">{{ t("system.restoreWarning") }}</p>
			<button
				type="button"
				class="danger"
				:disabled="action.busy.value || restarting"
				@click="restore"
			>
				{{ t("system.restoreNow") }}
			</button>
		</div>
		<template v-if="backupStatus.data.value?.lastSafetyCopyAt">
			<p>
				{{
					t("system.safetyCopy", {
						at: formatTime(backupStatus.data.value.lastSafetyCopyAt),
					})
				}}
			</p>
			<button
				type="button"
				:disabled="action.busy.value || restarting"
				@click="undo"
			>
				{{ t("system.undoRestore") }}
			</button>
		</template>
	</section>
	<section class="card">
		<h2>{{ t("system.diagnostics") }}</h2>
		<p class="muted">{{ t("system.diagnosticsHint") }}</p>
		<button type="button" :disabled="action.busy.value" @click="diagnostics">
			{{ t("system.downloadDiagnostics") }}
		</button>
	</section>
	<section class="card">
		<h2>{{ t("system.storage") }}</h2>
		<template v-if="storage.data.value">
			<p class="mono">{{ storage.data.value.dataDir }}</p>
			<table>
				<tbody>
					<tr v-for="p in storage.data.value.parts" :key="p.id">
						<td>{{ t(`system.parts.${p.id}`) }}</td>
						<td>{{ formatBytes(p.bytes) }}</td>
					</tr>
					<tr>
						<td>{{ t("system.free") }}</td>
						<td>{{ formatBytes(storage.data.value.freeBytes) }}</td>
					</tr>
				</tbody>
			</table>
		</template>
		<button type="button" :disabled="action.busy.value" @click="compact">
			{{ t("system.compact") }}
		</button>
		<button type="button" :disabled="action.busy.value" @click="prune">
			{{ t("system.prune") }}
		</button>
		<p class="muted">{{ t("system.partitionsHint") }}</p>
	</section>
</template>
