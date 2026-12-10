<script setup lang="ts">
/**
 * First-time setup (design 7.4): the household's settings, one step at a time. Each step uses the
 * control Settings uses, and saves as it goes, so leaving part-way loses nothing; "Not now" offers
 * setup again at the next start. Services, credentials and restoring a backup belong to the admin
 * remote; its address stays under Settings › System › Advanced (ADR-031).
 */
import { SUPPORTED_LOCALES } from "@skyhold/core";
import { SkyButton, SkyChoice, SkyDialog } from "@skyhold/ui-kit";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useInvoke } from "../bridge/useCore";
import AudioOutputSettings from "../dock/AudioOutputSettings.vue";
import MountingSettings from "../dock/MountingSettings.vue";
import PinSettings from "../dock/PinSettings.vue";
import SoundSettings from "../dock/SoundSettings.vue";
import TimeZoneSettings from "../dock/TimeZoneSettings.vue";
import { useSettings } from "../settings";

const STEPS = [
	"welcome",
	"mounting",
	"sound",
	"layout",
	"pin",
	"services",
] as const;

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: []; editLayout: [] }>();
const { t } = useI18n();
const invoke = useInvoke();
const settings = useSettings();
const index = ref(0);
const failed = ref(false);
const step = computed(() => STEPS[index.value]!);
const last = computed(() => index.value === STEPS.length - 1);
const locale = computed({
	get: () => settings.value.locale,
	set: (v: string) => void invoke("settings.update", { locale: v }),
});
const arrange = ref(false);
watch(
	() => props.open,
	(open) => {
		if (!open) return;
		index.value = 0;
		failed.value = false;
		arrange.value = false;
	},
);

const heights = ref<InstanceType<typeof MountingSettings> | null>(null);

/** Next saves the heights as shown; a question about them is answered first. */
async function next() {
	if (step.value === "mounting" && !(await heights.value?.settle())) return;
	go(1);
}
function go(by: number) {
	failed.value = false;
	index.value = Math.min(STEPS.length - 1, Math.max(0, index.value + by));
}
async function finish() {
	const result = await invoke("settings.update", { setupDone: true });
	failed.value = result.status !== "ok";
	if (failed.value) return;
	if (arrange.value) emit("editLayout");
	else emit("close");
}
</script>

<template>
	<SkyDialog :open="open" :title="t('setup.title')" @close="emit('close')">
		<div class="setup" :data-setup-step="step">
			<p class="setup__count">
				{{ t("setup.step", { n: index + 1, count: STEPS.length }) }}
			</p>
			<h3 class="setup__title">{{ t(`setup.steps.${step}`) }}</h3>
			<template v-if="step === 'welcome'">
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
				<TimeZoneSettings />
			</template>
			<template v-else-if="step === 'mounting'">
				<p class="setup__why">{{ t("setup.mounting.why") }}</p>
				<MountingSettings ref="heights" />
			</template>
			<template v-else-if="step === 'sound'">
				<p class="setup__why">{{ t("setup.sound.why") }}</p>
				<AudioOutputSettings :only="['master', 'alarms']" />
				<SoundSettings />
			</template>
			<template v-else-if="step === 'layout'">
				<p class="setup__why">{{ t("setup.layout.why") }}</p>
				<SkyButton
					:label="t('setup.layout.edit')"
					:icon="arrange ? 'check' : undefined"
					:pressed="arrange"
					data-setup-arrange
					@click="arrange = !arrange"
				/>
			</template>
			<template v-else-if="step === 'pin'">
				<p class="setup__why">{{ t("setup.pin.why") }}</p>
				<PinSettings />
			</template>
			<template v-else>
				<p class="setup__why">{{ t("setup.services.why") }}</p>
				<p class="setup__why">{{ t("setup.services.where") }}</p>
			</template>
			<p v-if="failed" role="alert">{{ t("setup.failed") }}</p>
		</div>
		<template #actions>
			<SkyButton
				class="setup__later"
				variant="quiet"
				:label="t('setup.later')"
				data-setup-later
				@click="emit('close')"
			/>
			<SkyButton v-if="index > 0" :label="t('setup.back')" @click="go(-1)" />
			<SkyButton
				v-if="!last"
				variant="primary"
				:label="t('setup.next')"
				data-setup-next
				@click="next"
			/>
			<SkyButton
				v-else
				variant="primary"
				icon="check"
				:label="t('setup.finish')"
				data-setup-finish
				@click="finish"
			/>
		</template>
	</SkyDialog>
</template>

<style scoped>
/* A fixed size, so moving between steps does not move the buttons under the finger. */
.setup {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
	align-items: stretch;
	inline-size: 760px;
	max-inline-size: 100%;
	block-size: 820px;
}
.setup__count,
.setup__why,
.setup__title {
	margin: 0;
}
.setup__count {
	color: var(--sky-text-muted);
	font-size: var(--sky-text-small);
}
.setup__later {
	margin-inline-end: auto;
}
</style>
