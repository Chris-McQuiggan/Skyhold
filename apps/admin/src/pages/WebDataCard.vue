<script setup lang="ts">
/**
 * Sign out and clear site data (ADR-014, ADR-031). A web widget (YouTube, Kids TV,
 * Jellyfin's or Audiobookshelf's web app) signs in inside its own page, and its account lives only
 * in that instance's partition on the hub. This empties the partition: every account signed in
 * there is signed out on the hub, and its apps start over at their start page. Signing in again
 * happens in the page on the panel. This page never sees the partition's contents.
 */
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import type { WebInstance } from "@skyhold/shell/admin-contract";
import { op } from "../api";
import { useAction, useOp } from "../use";

const props = defineProps<{
	/** Only this instance, inside its card on the Configuration page. */
	only?: string;
}>();
const { t } = useI18n();
const { data, error, load } = useOp("webData.status");
const action = useAction();
onMounted(load);

/** The instance waiting for its confirmation. */
const confirming = ref<string | null>(null);

async function clear(i: WebInstance) {
	confirming.value = null;
	await action.run(
		() => op("webData.clear", { instanceId: i.instanceId }),
		() => t("webData.cleared", { instance: i.instanceId }),
	);
}
const list = computed(() =>
	(data.value?.instances ?? []).filter(
		(i) => !props.only || i.instanceId === props.only,
	),
);
</script>

<template>
	<component
		:is="only ? 'div' : 'section'"
		v-if="list.length"
		:class="{ card: !only }"
		data-web-data
	>
		<component :is="only ? 'h4' : 'h2'">{{ t("webData.title") }}</component>
		<p class="muted">{{ t("webData.intro") }}</p>
		<p v-if="error" class="error">{{ error }}</p>
		<p v-if="action.error.value" class="error" role="alert">
			{{ action.error.value }}
		</p>
		<p v-if="action.result.value" class="ok" role="status">
			{{ action.result.value }}
		</p>
		<table>
			<thead>
				<tr>
					<th>{{ t("webData.instance") }}</th>
					<th>{{ t("webData.apps") }}</th>
					<th />
				</tr>
			</thead>
			<tbody>
				<tr v-for="i in list" :key="i.instanceId">
					<td>
						<span class="mono">{{ i.instanceId }}</span>
						<span class="muted"> ({{ i.plugin }})</span>
					</td>
					<td>
						{{ i.apps.length ? i.apps.join(", ") : t("webData.notRunning") }}
					</td>
					<td>
						<template v-if="confirming === i.instanceId">
							<p>{{ t("webData.confirm", { instance: i.instanceId }) }}</p>
							<button
								type="button"
								class="danger"
								:disabled="action.busy.value"
								data-web-data-confirm
								@click="clear(i)"
							>
								{{ t("webData.confirmButton") }}
							</button>
							<button type="button" @click="confirming = null">
								{{ t("webData.cancel") }}
							</button>
						</template>
						<button
							v-else
							type="button"
							class="danger"
							:disabled="action.busy.value"
							data-web-data-clear
							@click="confirming = i.instanceId"
						>
							{{ t("webData.clear") }}
						</button>
					</td>
				</tr>
			</tbody>
		</table>
	</component>
</template>
