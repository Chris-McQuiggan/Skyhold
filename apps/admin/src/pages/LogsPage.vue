<script setup lang="ts">
/** Logs (R7): the live, already-redacted log with filters, earlier boots and download. */
import { computed, onMounted, onUnmounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import type { LogEntry, LogLevel } from "@skyhold/core";
import { download, events, op } from "../api";
import { formatTime } from "../i18n";
import { message } from "../use";

const { t } = useI18n();
const filters = reactive<{ level: LogLevel; scope: string; text: string }>({
	level: "info",
	scope: "",
	text: "",
});
const entries = ref<LogEntry[]>([]);
const error = ref("");
const journal = ref<string[] | null>(null);
let stop: (() => void) | null = null;
/** The filters set; an empty field is left out. */
const args = (): Record<string, string> =>
	Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== ""));
async function load() {
	try {
		entries.value = await op("logs.read", args());
		error.value = "";
	} catch (e) {
		error.value = message(e);
	}
}
const ORDER: LogLevel[] = ["debug", "info", "warn", "error"];
const shown = computed(() =>
	entries.value
		.filter(
			(e) =>
				ORDER.indexOf(e.level) >= ORDER.indexOf(filters.level) &&
				(!filters.scope || e.scope.startsWith(filters.scope)) &&
				(!filters.text ||
					`${e.message} ${JSON.stringify(e.data ?? "")}`
						.toLowerCase()
						.includes(filters.text.toLowerCase())),
		)
		.slice(-1000)
		.reverse(),
);
onMounted(async () => {
	void loadKeep();
	await load();
	stop = events({
		logs: (e) => {
			entries.value.push(e);
			if (entries.value.length > 2000) entries.value.splice(0, 1000);
		},
	});
});
onUnmounted(() => stop?.());
async function earlier() {
	try {
		journal.value = await op("logs.journal", {
			since: Date.now() - 7 * 86_400_000,
		});
	} catch (e) {
		error.value = message(e);
	}
}
/** What the hub records at all (settings `logLevel`), apart from what this page shows. */
const keep = ref<LogLevel | null>(null);
const kept = ref("");
async function loadKeep() {
	try {
		const settings = await op("settings.read");
		keep.value = settings.logLevel ?? null;
	} catch (e) {
		error.value = message(e);
	}
}
async function saveKeep() {
	if (!keep.value) return;
	kept.value = "";
	try {
		await op("settings.update", { logLevel: keep.value });
		kept.value = t("logs.keepSaved", { level: t(`logs.levels.${keep.value}`) });
		error.value = "";
	} catch (e) {
		error.value = message(e);
		await loadKeep();
	}
}
const save = () =>
	download(`/api/download/logs?${new URLSearchParams(args())}`).catch(
		(e) => (error.value = message(e)),
	);
</script>

<template>
	<h1>{{ t("nav.logs") }}</h1>
	<div v-if="keep" class="card filters">
		<label>
			<span>{{ t("logs.keep") }}</span>
			<select v-model="keep" data-log-keep @change="saveKeep">
				<option v-for="l in ORDER" :key="l" :value="l">
					{{ t(`logs.levels.${l}`) }}
				</option>
			</select>
		</label>
		<p class="muted keep-hint">{{ t("logs.keepHint") }}</p>
		<p v-if="kept" class="muted" role="status">{{ kept }}</p>
	</div>
	<div class="card filters">
		<label>
			<span>{{ t("logs.level") }}</span>
			<select v-model="filters.level">
				<option v-for="l in ORDER" :key="l" :value="l">
					{{ t(`logs.levels.${l}`) }}
				</option>
			</select>
		</label>
		<label>
			<span>{{ t("logs.scope") }}</span>
			<input v-model="filters.scope" />
		</label>
		<label>
			<span>{{ t("logs.text") }}</span>
			<input v-model="filters.text" type="search" />
		</label>
		<button type="button" @click="save">{{ t("logs.download") }}</button>
		<button type="button" @click="earlier">{{ t("logs.earlier") }}</button>
	</div>
	<p v-if="error" class="error">{{ error }}</p>
	<pre v-if="journal" class="card mono journal">{{ journal.join("\n") }}</pre>
	<div class="scroll">
		<table>
			<tbody>
				<tr v-for="(e, i) in shown" :key="`${e.at}-${i}`">
					<td class="mono">{{ formatTime(e.at) }}</td>
					<td :class="`level-${e.level}`">{{ t(`logs.levels.${e.level}`) }}</td>
					<td class="mono">{{ e.scope }}</td>
					<td>
						{{ e.message }}
						<span v-if="e.data !== undefined" class="mono muted">{{
							JSON.stringify(e.data)
						}}</span>
					</td>
				</tr>
			</tbody>
		</table>
	</div>
</template>

<style scoped>
.keep-hint {
	flex: 1 1 20rem;
	margin: 0;
}
.filters {
	display: flex;
	flex-wrap: wrap;
	gap: 1rem;
	align-items: end;
}
.filters label {
	inline-size: 12rem;
}
.level-warn {
	color: var(--sky-warning-text);
}
.level-error {
	color: var(--sky-danger);
}
.journal {
	max-block-size: 24rem;
	overflow: auto;
	white-space: pre-wrap;
}
</style>
