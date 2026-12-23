<script setup lang="ts">
/**
 * Settings, opened from Apps and stacked over it, so closing returns to Apps. Grouped into tabs
 * (General, Display, Dock, Media, Security, System, Status). Glance elements have their own settings, in edit
 * mode (ADR-025). While the settings PIN locks settings, every
 * tab except Status shows only Unlock settings (design 8); Status stays open so a failing plugin
 * is never hidden behind the PIN (design 9). General also keeps its sound levels in view, so
 * everyone can see how loud each kind of sound is; changing Master, Alarms or Notifications asks
 * for the PIN there (ADR-036).
 */
import { SUPPORTED_LOCALES, type PinState, type Settings } from "@skyhold/core";
import {
	SkyButton,
	SkyChoice,
	SkyDialog,
	SkyIcon,
	SkyTabs,
	SkyToggle,
} from "@skyhold/ui-kit";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
	unlockWithPin,
	useClient,
	useCoreState,
	useInvoke,
} from "../bridge/useCore";
import { useSettings } from "../settings";
import { useNow } from "../time";
import DockSettings from "./DockSettings.vue";
import MediaSettings from "./MediaSettings.vue";
import PinSettings from "./PinSettings.vue";
import MountingSettings from "./MountingSettings.vue";
import NoticePlaceSettings from "./NoticePlaceSettings.vue";
import ReachZonesSettings from "./ReachZonesSettings.vue";
import AudioOutputSettings from "./AudioOutputSettings.vue";
import TimeZoneSettings from "./TimeZoneSettings.vue";
import SoundSettings from "./SoundSettings.vue";
import SystemSettings from "./SystemSettings.vue";
import { useProblemLines, useProblems } from "./problems";

export type SettingsTab =
	"general" | "display" | "dock" | "media" | "security" | "system" | "status";
const TABS: SettingsTab[] = [
	"general",
	"display",
	"dock",
	"media",
	"security",
	"system",
	"status",
];

const props = defineProps<{ open: boolean; tab?: SettingsTab }>();
const emit = defineEmits<{
	close: [];
	rearrange: [];
	editLayout: [];
	setup: [];
}>();
const { t } = useI18n();
const invoke = useInvoke();
const settings = useSettings();
const problems = useProblems();
const problemLines = useProblemLines();

const current = ref<SettingsTab>("general");
watch(
	() => props.open,
	(open) => {
		if (open) current.value = props.tab ?? "general";
	},
	{ immediate: true },
);
const tabModel = computed({
	get: () => current.value,
	set: (id: string) => (current.value = id as SettingsTab),
});

const update = (patch: Partial<Settings>) => invoke("settings.update", patch);
const theme = computed({
	get: () => settings.value.theme,
	set: (theme) => void update({ theme: theme as Settings["theme"] }),
});
const locale = computed({
	get: () => settings.value.locale,
	set: (locale) => void update({ locale }),
});
const highContrast = computed({
	get: () => settings.value.highContrast,
	set: (v) => void update({ highContrast: v }),
});
const reducedMotion = computed({
	get: () => settings.value.reducedMotion,
	set: (v) => void update({ reducedMotion: v }),
});

const safeMode = useCoreState<{ active: boolean }>("health.safeMode", {
	active: false,
});
const client = useClient();
const now = useNow();
const pin = useCoreState<PinState | null>("settings.pin", null);
const locked = computed(
	() =>
		!!pin.value?.set &&
		(pin.value.unlockedUntil ?? 0) <= now.value.epochMilliseconds,
);
const unlock = () => void unlockWithPin(client);
</script>

<template>
	<SkyDialog :open="open" :title="t('settings.title')" @close="emit('close')">
		<div class="settings">
			<div class="settings__tabs">
				<SkyTabs
					v-model="tabModel"
					:label="t('settings.title')"
					:tabs="
						TABS.map((id) => ({
							id,
							label:
								id === 'status' && problems.length
									? t('settings.tabs.statusCount', { count: problems.length })
									: t(`settings.tabs.${id}`),
						}))
					"
				/>
			</div>
			<div
				class="settings__panel"
				role="tabpanel"
				:aria-label="t(`settings.tabs.${current}`)"
				:data-settings-tab="current"
			>
				<template v-if="current === 'status'">
					<div v-if="safeMode.active" class="settings__safe" data-safe-mode>
						<strong>{{ t("settings.safeMode.title") }}</strong>
						<p>{{ t("settings.safeMode.body") }}</p>
						<SkyButton
							variant="primary"
							icon="retry"
							:label="t('settings.safeMode.leave')"
							@click="invoke('system.leave-safe-mode', {})"
						/>
					</div>
					<p v-if="!problems.length" class="settings__ok">
						<SkyIcon name="check" :size="28" />
						{{ t("settings.allWorking") }}
					</p>
					<ul v-else class="settings__status">
						<li
							v-for="item in problems"
							:key="item.id"
							:class="`settings__status--${item.status}`"
						>
							<SkyIcon name="alert" :size="28" />
							<span class="settings__status-text">
								<strong>{{ item.id }}</strong>
								<span v-for="line in problemLines(item)" :key="line">{{
									line
								}}</span>
							</span>
							<SkyButton
								v-if="item.kind === 'plugin'"
								icon="retry"
								:label="t('common.retry')"
								@click="
									invoke('plugin.restart', {
										instanceId: item.id.replace(/^plugin:/, ''),
									})
								"
							/>
						</li>
					</ul>
				</template>
				<div v-else-if="locked" class="settings__locked">
					<SkyButton
						icon="settings"
						:label="t('settings.pin.unlock')"
						@click="unlock"
					/>
					<AudioOutputSettings v-if="current === 'general'" />
				</div>
				<template v-else-if="current === 'general'">
					<div class="settings__field">
						<span class="settings__caption">{{ t("settings.language") }}</span>
						<SkyChoice
							v-model="locale"
							:label="t('settings.language')"
							:options="
								SUPPORTED_LOCALES.map((id) => ({
									id,
									label: t(`settings.locales.${id}`),
								}))
							"
						/>
					</div>
					<TimeZoneSettings />
					<SoundSettings />
					<AudioOutputSettings />
				</template>
				<template v-else-if="current === 'display'">
					<!-- Always offered: every layout can at least gain an element or a band (ADR-024). -->
					<SkyButton
						class="settings__edit"
						icon="edit"
						:label="t('layout.edit.start')"
						data-settings="edit-layout"
						@click="emit('editLayout')"
					/>
					<div class="settings__field">
						<span class="settings__caption">{{ t("settings.theme") }}</span>
						<SkyChoice
							v-model="theme"
							:label="t('settings.theme')"
							:options="
								(['auto', 'light', 'dark'] as const).map((id) => ({
									id,
									label: t(`settings.themes.${id}`),
								}))
							"
						/>
					</div>
					<SkyToggle
						v-model="highContrast"
						:label="t('settings.highContrast')"
					/>
					<SkyToggle
						v-model="reducedMotion"
						:label="t('settings.reducedMotion')"
					/>
					<MountingSettings />
					<ReachZonesSettings />
					<NoticePlaceSettings />
				</template>
				<template v-else-if="current === 'dock'">
					<DockSettings @rearrange="emit('rearrange')" />
				</template>
				<template v-else-if="current === 'media'">
					<MediaSettings />
				</template>
				<template v-else-if="current === 'security'">
					<PinSettings />
				</template>
				<template v-else-if="current === 'system'">
					<SystemSettings @setup="emit('setup')" />
				</template>
			</div>
		</div>
		<template #actions>
			<SkyButton
				variant="primary"
				:label="t('common.close')"
				@click="emit('close')"
			/>
		</template>
	</SkyDialog>
</template>

<style scoped>
/* A fixed size, so switching tabs does not resize the dialog under the finger. */
.settings {
	inline-size: 800px;
	max-inline-size: 100%;
	min-block-size: 760px;
}
/* The tabs stay in view while a long tab scrolls. */
.settings__tabs {
	position: sticky;
	inset-block-start: 0;
	z-index: 1;
	background: var(--sky-surface);
}
/* Six tabs share one line; more padding would wrap the last. */
.settings__tabs :deep([role="tab"]) {
	flex: 1 0 auto;
	padding-inline: 12px;
}
.settings__panel {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-3);
	padding-block-start: var(--sky-space-3);
}
.settings__locked {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--sky-space-3);
}
.settings__locked > :not(button) {
	align-self: stretch;
}
.settings__field {
	display: flex;
	flex-direction: column;
	gap: 6px;
}
.settings__caption {
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
.settings__edit {
	align-self: flex-start;
}
.settings__ok {
	display: flex;
	align-items: center;
	gap: var(--sky-space-2);
	margin: 0;
}
.settings__status {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
	margin: 0;
	padding: 0;
	list-style: none;
}
.settings__status li {
	display: flex;
	align-items: center;
	gap: var(--sky-space-2);
	padding: var(--sky-space-1) var(--sky-space-2);
	border-radius: var(--sky-radius-m);
	background: var(--sky-warning-bg);
	color: var(--sky-warning-text);
}
.settings__status-text {
	flex: 1;
	display: flex;
	flex-direction: column;
	font-size: var(--sky-text-small);
}
</style>
