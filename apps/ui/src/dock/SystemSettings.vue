<script setup lang="ts">
/**
 * Settings › System. How credentials are stored (ADR-014), and the admin remote's read-only state
 * under a collapsed Advanced section, the only place the panel shows admin information
 * (ADR-031 decision 8, R11). Nothing here can change the admin remote.
 */
import type {
	AdminRemoteState,
	CredentialStorageState,
	UpdatesState,
} from "@skyhold/core";
import { SkyButton } from "@skyhold/ui-kit";
import { computed, ref } from "vue";
import { useInstanceEntries } from "../capabilities";
import { dataCredits } from "./credits";
import { useSays } from "./problems";
import { useI18n } from "vue-i18n";
import { useCoreState, useInvoke } from "../bridge/useCore";

const emit = defineEmits<{ setup: [] }>();
const { t } = useI18n();
const says = useSays();
const credentials = useCoreState<CredentialStorageState | null>(
	"settings.credentials",
	null,
);
const remote = useCoreState<AdminRemoteState | null>(
	"settings.adminRemote",
	null,
);
const entries = useInstanceEntries();
const credits = computed(() => dataCredits(entries.value));
const advanced = ref(false);
const updates = useCoreState<UpdatesState | null>("settings.updates", null);
const invoke = useInvoke();
const outcome = ref("");
async function run(commandId: string) {
	outcome.value = "";
	const r = await invoke(commandId, {});
	if (r.status === "failed" || r.status === "rejected")
		outcome.value = t("settings.system.updates.failed");
}
const credentialText = computed(() => {
	const c = credentials.value;
	if (!c) return t("settings.system.credentials.unknown");
	if (c.mode === "encrypted" && c.provider)
		return t(`settings.system.credentials.encrypted.${c.provider}`);
	return t(`settings.system.credentials.${c.mode}`);
});
const remoteText = computed(() => {
	const r = remote.value;
	if (!r) return t("settings.system.remote.states.off");
	const reasons = [
		"no-password",
		"disabled",
		"port-unavailable",
		"certificate",
		"crashed",
	];
	if (r.state !== "on" && r.reason && reasons.includes(r.reason))
		return t(`settings.system.remote.reasons.${r.reason}`);
	return t(`settings.system.remote.states.${r.state}`);
});
</script>

<template>
	<div class="system">
		<p class="system__line">
			<strong>{{ t("settings.system.credentials.title") }}</strong>
			<span>{{ credentialText }}</span>
		</p>
		<section v-if="updates" class="system__updates" data-updates>
			<h3>{{ t("settings.system.updates.title") }}</h3>
			<p class="system__line">
				{{
					t("settings.system.updates.installed", { version: updates.installed })
				}}
			</p>
			<template v-if="updates.available && updates.version">
				<p class="system__line">
					<strong>{{
						t("settings.system.updates.available", { version: updates.version })
					}}</strong>
				</p>
				<p v-if="updates.notes" class="system__notes">{{ updates.notes }}</p>
				<p v-if="!updates.downloaded" class="system__caption">
					{{ t("settings.system.updates.notDownloaded") }}
				</p>
				<p v-else-if="!updates.canInstall" class="system__caption">
					{{ t("settings.system.updates.noHelper") }}
				</p>
				<SkyButton
					v-else
					variant="primary"
					icon="check"
					:label="t('settings.system.updates.install')"
					:disabled="updates.busy"
					@click="run('system.update')"
				/>
			</template>
			<p v-else-if="updates.checkedAt" class="system__caption">
				{{ t("settings.system.updates.upToDate") }}
			</p>
			<p v-if="updates.problem" class="system__caption">
				{{ says(updates.problemSays, updates.problem) }}
			</p>
			<p v-if="updates.last && !updates.last.ok" class="system__caption">
				{{
					t("settings.system.updates.lastFailed", {
						version: updates.last.version,
					})
				}}
			</p>
			<SkyButton
				icon="retry"
				:label="t('settings.system.updates.check')"
				:disabled="updates.busy"
				@click="run('system.check-updates')"
			/>
			<template v-if="updates.previous">
				<SkyButton
					v-if="updates.canRollback"
					:label="
						t('settings.system.updates.rollback', { version: updates.previous })
					"
					:disabled="updates.busy"
					@click="run('system.rollback')"
				/>
				<p v-else-if="updates.rollbackBlocked" class="system__caption">
					{{ says(updates.rollbackBlockedSays, updates.rollbackBlocked) }}
				</p>
			</template>
			<p v-if="outcome" class="system__caption" role="status">{{ outcome }}</p>
		</section>
		<section v-if="credits.length" data-credits>
			<h3>{{ t("settings.system.credits") }}</h3>
			<p v-for="c in credits" :key="c" class="system__caption">{{ c }}</p>
		</section>
		<SkyButton
			:label="t('setup.again')"
			data-settings="setup"
			@click="emit('setup')"
		/>
		<SkyButton
			:icon="advanced ? 'chevronUp' : 'chevronDown'"
			:label="t('settings.system.advanced')"
			:aria-expanded="advanced"
			@click="advanced = !advanced"
		/>
		<section v-if="advanced" class="system__advanced" data-admin-remote>
			<h3>{{ t("settings.system.remote.title") }}</h3>
			<p class="system__line">{{ remoteText }}</p>
			<template v-if="remote?.state === 'on'">
				<p class="system__caption">{{ t("settings.system.remote.open") }}</p>
				<ul class="system__urls">
					<li v-for="url in remote.urls" :key="url">{{ url }}</li>
				</ul>
				<template v-if="remote.fingerprint">
					<p class="system__caption">
						{{ t("settings.system.remote.fingerprint") }}
					</p>
					<p class="system__mono">{{ remote.fingerprint }}</p>
				</template>
			</template>
			<p class="system__caption">{{ t("settings.system.remote.readOnly") }}</p>
		</section>
	</div>
</template>

<style scoped>
.system {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
	align-items: flex-start;
}
.system__line {
	display: flex;
	flex-direction: column;
	gap: 4px;
	margin: 0;
}
.system__advanced {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
}
.system__updates {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
	align-items: flex-start;
}
.system__updates h3 {
	margin: 0;
}
.system__notes {
	margin: 0;
	white-space: pre-wrap;
	max-block-size: 240px;
	overflow: auto;
	font-size: var(--sky-text-small);
}
.system__advanced h3 {
	margin: 0;
}
.system__caption {
	margin: 0;
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
.system__urls {
	margin: 0;
	padding-inline-start: var(--sky-space-3);
}
.system__mono {
	margin: 0;
	font-family: ui-monospace, monospace;
	font-size: var(--sky-text-small);
	overflow-wrap: anywhere;
}
</style>
