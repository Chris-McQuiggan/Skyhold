<script setup lang="ts">
/**
 * The Cameras element's own settings (ADR-025): which cameras it shows, and whether and how often it
 * turns to the next one by itself. Choices are kept exactly, also while a camera is not available.
 */
import type { ElementOptions } from "@skyhold/core";
import { SkyButton, SkyChip, SkyChips, SkyToggle } from "@skyhold/ui-kit";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { useCameras } from "../widgets/cameras/useCameras";
import { useElementChoice } from "./elementChoice";
import RotateEverySetting from "./RotateEverySetting.vue";

const props = defineProps<{ options: ElementOptions }>();
const emit = defineEmits<{ save: [patch: ElementOptions] }>();
const { t } = useI18n();
const cameras = useCameras();

const { chosen, gone, all, toggle, forget } = useElementChoice(
	() => props.options,
	(patch) => emit("save", patch),
	{ all: "allCameras", chosen: "cameras" },
	computed(() => cameras.value.map((c) => c.id)),
);
const rotate = computed({
	get: () => props.options.rotate !== false,
	set: (rotate: boolean) => emit("save", { rotate }),
});
</script>

<template>
	<SkyToggle
		v-model="all"
		:label="t('layout.elementSettings.camerasAll')"
		data-cameras-all
	/>
	<div v-if="!all" class="cs__field">
		<span class="cs__caption">{{
			t("layout.elementSettings.camerasChoose")
		}}</span>
		<p v-if="!cameras.length" class="cs__note">
			{{ t("layout.elementSettings.camerasNone") }}
		</p>
		<SkyChips
			v-if="cameras.length"
			:label="t('layout.elementSettings.camerasChoose')"
		>
			<SkyChip
				v-for="camera in cameras"
				:key="camera.id"
				:label="camera.name"
				icon="camera"
				:model-value="chosen.includes(camera.id)"
				:data-cameras-choice="camera.id"
				@update:model-value="toggle(camera.id)"
			/>
		</SkyChips>
		<template v-if="gone.length">
			<p class="cs__note">
				{{
					t(
						"layout.elementSettings.camerasGone",
						{ count: gone.length },
						gone.length,
					)
				}}
			</p>
			<SkyButton
				:label="t('layout.elementSettings.forgetGone')"
				data-cameras-forget
				@click="forget"
			/>
		</template>
	</div>
	<SkyToggle
		v-model="rotate"
		:label="t('layout.elementSettings.camerasRotate')"
		data-cameras-rotate
	/>
	<RotateEverySetting
		v-if="rotate"
		:options="options"
		:label="t('layout.elementSettings.camerasRotateEvery')"
		@save="emit('save', $event)"
	/>
</template>

<style scoped>
.cs__field {
	display: flex;
	flex-direction: column;
	gap: 6px;
}
.cs__caption,
.cs__note {
	margin: 0;
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
</style>
