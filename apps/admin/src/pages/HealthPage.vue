<script setup lang="ts">
/** Health (R7): the hub's health tree, live, with Restart per plugin instance and host figures. */
import { onMounted, onUnmounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import type { HealthView } from "@skyhold/shell/admin-contract";
import { events, op } from "../api";
import { formatBytes, formatDuration, formatTime, problemLines } from "../i18n";
import { useAction, useOp } from "../use";

const { t } = useI18n();
const { data, error, load } = useOp("health.read");
/** The health tree as the hub streams it, once it does. */
const live = ref<Pick<HealthView, "items" | "overall"> | null>(null);
const action = useAction();
let stop: (() => void) | null = null;
onMounted(async () => {
	await load();
	stop = events({ health: (h) => (live.value = h) });
});
onUnmounted(() => stop?.());
const items = () => Object.values(live.value?.items ?? data.value?.items ?? {});
const restart = (instanceId: string) =>
	action.run(
		() => op("plugins.restart", { instanceId }),
		() => t("health.restarted"),
	);
</script>

<template>
	<h1>{{ t("nav.health") }}</h1>
	<p v-if="error" class="error">{{ error }}</p>
	<p v-if="action.error.value" class="error">{{ action.error.value }}</p>
	<p v-if="action.result.value" class="ok">{{ action.result.value }}</p>
	<template v-if="data">
		<div class="scroll card">
			<table>
				<thead>
					<tr>
						<th>{{ t("health.item") }}</th>
						<th>{{ t("health.status") }}</th>
						<th>{{ t("health.reason") }}</th>
						<th>{{ t("health.since") }}</th>
					</tr>
				</thead>
				<tbody>
					<tr v-for="item in items()" :key="item.id">
						<td class="mono">{{ item.id }}</td>
						<td :class="`status-${item.status}`">
							{{ t(`status.${item.status}`) }}
						</td>
						<td>
							<span
								v-for="line in problemLines(item)"
								:key="line"
								class="line"
								>{{ line }}</span
							>
						</td>
						<td>{{ formatTime(item.since) }}</td>
					</tr>
				</tbody>
			</table>
		</div>
		<h2>{{ t("health.plugins") }}</h2>
		<div class="scroll card">
			<table>
				<tbody>
					<tr v-for="p in data.plugins" :key="p.instanceId">
						<td class="mono">{{ p.instanceId }}</td>
						<td>{{ p.pluginId }}</td>
						<td :class="`status-${p.status}`">{{ t(`status.${p.status}`) }}</td>
						<td>
							<span
								v-for="line in p.status === 'ok' && !p.reason
									? []
									: problemLines(p)"
								:key="line"
								class="line"
								>{{ line }}</span
							>
						</td>
						<td>
							<button
								type="button"
								:disabled="action.busy.value"
								@click="restart(p.instanceId)"
							>
								{{ t("health.restart") }}
							</button>
						</td>
					</tr>
					<tr
						v-for="p in data.stopped"
						:key="p.instanceId"
						:data-stopped="p.instanceId"
					>
						<td class="mono">{{ p.instanceId }}</td>
						<td>{{ p.pluginId }}</td>
						<td class="muted">
							{{ p.enabled ? t("health.notStarted") : t("health.turnedOff") }}
						</td>
						<td>
							{{
								p.enabled ? t("health.notStartedWhy") : t("health.turnedOffWhy")
							}}
						</td>
						<td>
							<a href="/config">{{ t("nav.config") }}</a>
						</td>
					</tr>
				</tbody>
			</table>
		</div>
		<p v-if="!data.plugins.length && !data.stopped.length" class="muted">
			{{ t("health.noPlugins") }}
		</p>
		<h2>{{ t("health.host") }}</h2>
		<div class="card">
			<p>
				{{
					t("health.uptime", { duration: formatDuration(data.host.uptimeSec) })
				}}
			</p>
			<p>
				{{
					t("health.load", {
						load: data.host.loadAverage.map((l) => l.toFixed(2)).join(" / "),
					})
				}}
			</p>
			<p>
				{{
					t("health.memory", {
						free: formatBytes(data.host.memory.freeBytes),
						total: formatBytes(data.host.memory.totalBytes),
					})
				}}
			</p>
			<p v-if="data.host.disk">
				{{
					t("health.disk", {
						free: formatBytes(data.host.disk.freeBytes),
						total: formatBytes(data.host.disk.totalBytes),
					})
				}}
			</p>
			<p v-if="data.host.cpuTemperatureC !== null">
				{{
					t("health.temperature", {
						celsius: data.host.cpuTemperatureC.toFixed(0),
					})
				}}
			</p>
			<p v-if="data.credentials">
				{{ t("health.credentials") }}
				{{ t(`credentials.modes.${data.credentials.mode}`) }}
			</p>
			<p>{{ t("health.remote") }} {{ t(`remote.${data.remote.state}`) }}</p>
		</div>
	</template>
</template>
