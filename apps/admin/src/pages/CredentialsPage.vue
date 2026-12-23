<script setup lang="ts">
/**
 * The hub's own credentials (R5, ADR-014): the credential store's state, and the secrets that
 * belong to no plugin instance, such as the MQTT password and an update source's keys, with any
 * left behind by a removed instance. Each plugin instance's URL and keys are on its card on the
 * Configuration page, saved with the rest of the configuration.
 *
 * Secrets are write-only: the page shows where each comes from and when it changed, never a value.
 * Setting one writes the encrypted store, which wins over secrets.env.
 */
import { computed, onMounted, reactive } from "vue";
import { useI18n } from "vue-i18n";
import type { CredentialRow } from "@skyhold/shell/admin-contract";
import { op } from "../api";
import { formatTime, saysText } from "../i18n";
import PasswordInput from "../PasswordInput.vue";
import { useAction, useOp } from "../use";

const { t } = useI18n();
const { data, error, load: loadStatus } = useOp("credentials.status");
const config = useOp("config.read");
const action = useAction();
const values = reactive<Record<string, string>>({});
onMounted(() => Promise.all([loadStatus(), config.load()]));

const instances = computed(
	() =>
		new Set(
			(config.data.value?.config?.plugins ?? []).map(
				(p) => `plugin:${p.instanceId}`,
			),
		),
);
/** Credentials of no configured plugin instance: the hub's own, and leftovers. */
const rows = computed(
	() =>
		data.value?.credentials?.filter((r) => !instances.value.has(r.scope)) ?? [],
);
const key = (r: { scope: string; name: string }) => `${r.scope}/${r.name}`;

async function set(row: CredentialRow) {
	const value = values[key(row)] ?? "";
	const r = await action.run(
		() =>
			op("credentials.set", {
				scope: row.scope,
				name: row.name,
				value,
			}),
		(r) =>
			r.applied
				? t("credentials.savedApplied", { what: r.applied })
				: t("credentials.saved"),
	);
	if (!r) return;
	values[key(row)] = "";
	await loadStatus();
}
async function clear(row: CredentialRow) {
	const r = await action.run(
		() => op("credentials.clear", { scope: row.scope, name: row.name }),
		() => t("credentials.cleared"),
	);
	if (r) await loadStatus();
}
async function acknowledge() {
	if (
		await action.run(
			() => op("credentials.acknowledgePlaintext"),
			() => t("credentials.acknowledged"),
		)
	)
		await loadStatus();
}
</script>

<template>
	<h1>{{ t("nav.credentials") }}</h1>
	<p class="muted">{{ t("credentials.intro") }}</p>
	<p v-if="error" class="error">{{ error }}</p>
	<template v-if="data">
		<div class="card">
			<p>
				{{ t("credentials.storage") }}
				<strong>{{ t(`credentials.modes.${data.storage.mode}`) }}</strong>
				<span v-if="data.storage.provider" class="muted">
					({{ t(`credentials.providers.${data.storage.provider}`) }})</span
				>
			</p>
			<p v-if="data.storage.mode === 'plaintext'" class="banner">
				{{ t("credentials.plaintextWarning") }}
			</p>
			<template v-if="data.storage.mode === 'unacknowledged'">
				<p class="banner">{{ t("credentials.unacknowledged") }}</p>
				<button type="button" class="danger" @click="acknowledge">
					{{ t("credentials.acknowledge") }}
				</button>
			</template>
			<p v-if="data.storage.problem" class="banner">
				{{ saysText(data.storage.problemSays, data.storage.problem) }}
			</p>
			<p v-if="data.storage.notice" class="banner">
				{{ saysText(data.storage.noticeSays, data.storage.notice) }}
			</p>
		</div>
		<p v-if="action.error.value" class="error" role="alert">
			{{ action.error.value }}
		</p>
		<p v-if="action.result.value" class="ok" role="status">
			{{ action.result.value }}
		</p>

		<h2>{{ t("credentials.hub") }}</h2>
		<p v-if="!rows.length" class="muted">{{ t("credentials.noHub") }}</p>
		<div v-else class="scroll">
			<table>
				<caption class="visually-hidden">
					{{
						t("credentials.hub")
					}}
				</caption>
				<thead>
					<tr>
						<th scope="col">{{ t("credentials.for") }}</th>
						<th scope="col">{{ t("credentials.name") }}</th>
						<th scope="col">{{ t("credentials.source") }}</th>
						<th scope="col">{{ t("credentials.changed") }}</th>
						<th scope="col">{{ t("credentials.newValue") }}</th>
					</tr>
				</thead>
				<tbody>
					<tr v-for="row in rows" :key="key(row)" :data-row="key(row)">
						<td class="mono">{{ row.scope }}</td>
						<td class="mono">{{ row.name }}</td>
						<td>
							{{
								t(`credentials.sources.${row.source}`, {
									variable: row.variable ?? "",
								})
							}}
						</td>
						<td>{{ formatTime(row.updatedAt) }}</td>
						<td>
							<form @submit.prevent="set(row)">
								<PasswordInput
									v-model="values[key(row)]"
									autocomplete="off"
									:aria-label="t('credentials.newValueFor', { name: key(row) })"
								/>
								<button
									type="submit"
									:disabled="!values[key(row)] || action.busy.value"
								>
									{{ t("credentials.set") }}
								</button>
								<button
									v-if="row.source === 'store'"
									type="button"
									:disabled="action.busy.value"
									:aria-label="t('connection.clearNamed', { name: key(row) })"
									@click="clear(row)"
								>
									{{ t("credentials.clear") }}
								</button>
							</form>
						</td>
					</tr>
				</tbody>
			</table>
		</div>
	</template>
</template>
