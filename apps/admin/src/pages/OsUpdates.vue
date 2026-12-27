<script setup lang="ts">
/**
 * The operating system's updates (read only): Debian installs security updates by itself through
 * unattended-upgrades, without rebooting (ADR-026). This says whether that is on and working, what
 * is waiting, and when a reboot is needed for an update to take effect, with the Reboot of the
 * System page beside it. Installing other updates is done on the host.
 */
import { computed, onMounted } from "vue";
import { useI18n } from "vue-i18n";
import { op } from "../api";
import { formatTime } from "../i18n";
import { useRestart } from "../restart";
import { useAction, useOp } from "../use";

const { t } = useI18n();
const status = useOp("osUpdates.read");
const action = useAction();
onMounted(status.load);

const reasons = computed(() =>
	(status.data.value?.reboot.reasons ?? []).map((r) =>
		r === "kernel" ? t("osUpdates.kernel") : r,
	),
);
const restarted = useRestart();
const reboot = () =>
	action.run(
		() => op("system.reboot").then(restarted.reloadWhenBack),
		() => t("system.rebooting"),
	);
</script>

<template>
	<section class="card" data-os-updates>
		<h2>{{ t("osUpdates.title") }}</h2>
		<p v-if="status.error.value" class="error">{{ status.error.value }}</p>
		<template v-if="status.data.value?.reboot">
			<div
				v-if="status.data.value.reboot.required"
				class="banner"
				role="status"
				data-reboot-required
			>
				<p>
					<strong>{{ t("osUpdates.rebootRequired") }}</strong>
					{{
						reasons.length
							? t("osUpdates.rebootFor", { reasons: reasons.join(", ") })
							: ""
					}}
				</p>
				<button
					v-if="status.data.value.canReboot"
					type="button"
					class="danger"
					:disabled="action.busy.value"
					data-reboot
					@click="reboot"
				>
					{{ t("system.reboot") }}
				</button>
				<p v-else class="muted">{{ t("osUpdates.rebootOnHost") }}</p>
			</div>
			<p v-else data-no-reboot>
				{{
					t("osUpdates.noReboot", {
						at: formatTime(status.data.value.bootedAt),
					})
				}}
			</p>

			<p v-if="!status.data.value.supported" class="muted">
				{{ t("osUpdates.unsupported") }}
			</p>
			<template v-else>
				<p v-if="status.data.value.automatic === true" data-automatic="on">
					{{ t("osUpdates.automaticOn") }}
				</p>
				<p
					v-else-if="status.data.value.automatic === false"
					class="error"
					data-automatic="off"
				>
					{{ t("osUpdates.automaticOff") }}
				</p>
				<p v-else class="muted" data-automatic="unknown">
					{{ t("osUpdates.automaticUnknown") }}
				</p>
				<p>
					{{
						t("osUpdates.lastSuccess", {
							at: status.data.value.lastSuccessAt
								? formatTime(status.data.value.lastSuccessAt)
								: t("osUpdates.never"),
						})
					}}
				</p>
				<p
					v-if="status.data.value.lastRun && !status.data.value.lastRun.ok"
					class="error"
					data-last-failed
				>
					{{
						t("osUpdates.lastFailed", {
							at: formatTime(status.data.value.lastRun.at),
						})
					}}
				</p>

				<template v-if="status.data.value.pending">
					<p v-if="status.data.value.pending.total === 0" data-pending="0">
						{{ t("osUpdates.upToDate") }}
					</p>
					<details v-else data-pending>
						<summary>
							{{
								t(
									"osUpdates.pending",
									{
										count: status.data.value.pending.total,
										security: status.data.value.pending.security,
									},
									status.data.value.pending.total,
								)
							}}
						</summary>
						<p class="mono packages">
							{{ status.data.value.pending.packages.join(", ")
							}}{{
								status.data.value.pending.total >
								status.data.value.pending.packages.length
									? "…"
									: ""
							}}
						</p>
						<p class="muted">{{ t("osUpdates.pendingHint") }}</p>
					</details>
				</template>
				<p v-else class="muted">{{ t("osUpdates.pendingUnknown") }}</p>
				<p class="muted">
					{{
						t("osUpdates.lists", {
							at: status.data.value.listsUpdatedAt
								? formatTime(status.data.value.listsUpdatedAt)
								: t("osUpdates.never"),
						})
					}}
				</p>
			</template>
		</template>
		<button
			type="button"
			:disabled="status.loading.value"
			data-os-refresh
			@click="status.load"
		>
			{{ t("osUpdates.refresh") }}
		</button>
		<p v-if="action.error.value" class="error" role="alert">
			{{ action.error.value }}
		</p>
		<p v-if="action.result.value" class="ok" role="status">
			{{ action.result.value }}
		</p>
	</section>
</template>

<style scoped>
.banner p {
	margin-block: 0 0.5rem;
}
.packages {
	overflow-wrap: anywhere;
}
</style>
