<script setup lang="ts">
/**
 * Cameras widget (design 8.5): one camera large, and every available camera to choose from below
 * it. The frame's Expand gives it the whole free area. Pictures are stills refreshed about once
 * a second, in the better quality where the camera has one; there is no live video or sound.
 *
 * As a layout element it is a glance (CamerasGlance): chosen cameras, one at a time.
 */
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { configuredOf } from "../../dock/apps";
import { useWidget } from "../context";
import ElementPlaceholder from "../ElementPlaceholder.vue";
import CamerasGlance from "./CamerasGlance.vue";
import CameraView from "./CameraView.vue";
import { useCameras, useOpenOnCamera } from "./useCameras";

const REFRESH_MS = 1000;
const THUMBNAIL_MS = 15_000;

const { t } = useI18n();
const { instance } = useWidget();
const cameras = useCameras();
const openOnCamera = useOpenOnCamera();

const selectedId = ref("");
// Opened by tapping the glance: start on the camera it was showing.
watch(
	openOnCamera,
	(id) => {
		// The type's own app is what the tap opens, not another Cameras app (ADR-029).
		if (!id || instance.value.element) return;
		if (configuredOf(instance.value) !== instance.value.type) return;
		selectedId.value = id;
		openOnCamera.value = null;
	},
	{ immediate: true },
);
const selected = computed(
	() =>
		cameras.value.find((c) => c.id === selectedId.value) ?? cameras.value[0],
);
</script>

<template>
	<ElementPlaceholder v-if="!selected && instance.element" />
	<p v-else-if="!selected" class="cameras__none">
		{{ t("widgets.cameraView.none") }}
	</p>
	<CamerasGlance v-else-if="instance.element" :cameras="cameras" />
	<div v-else class="cameras">
		<CameraView
			:key="selected.id"
			class="cameras__main"
			:camera="selected"
			:every-ms="REFRESH_MS"
			high
			caption
			data-camera-main
		/>
		<!-- At the bottom, within reach. -->
		<div
			v-if="cameras.length > 1"
			class="cameras__choose"
			role="group"
			:aria-label="t('widgets.cameraView.choose')"
		>
			<button
				v-for="camera in cameras"
				:key="camera.id"
				type="button"
				class="cameras__choice"
				:aria-pressed="camera.id === selected.id"
				:data-camera-choice="camera.id"
				@click="selectedId = camera.id"
			>
				<CameraView
					class="cameras__thumbnail"
					:camera="camera"
					:every-ms="THUMBNAIL_MS"
					aria-hidden="true"
				/>
				<span class="cameras__label">{{ camera.name }}</span>
			</button>
		</div>
	</div>
</template>

<style scoped>
.cameras {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-1);
	block-size: 100%;
	overflow: hidden;
}
.cameras__none {
	margin: auto;
	padding: var(--sky-space-3);
	color: var(--sky-text-muted);
	text-align: center;
}
.cameras__main {
	flex: 1;
	min-block-size: 0;
}
/* Many cameras scroll within a part of the height, so the picture stays the main thing. */
.cameras__choose {
	flex: none;
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
	gap: var(--sky-hit-gap);
	max-block-size: 45%;
	overflow-y: auto;
	padding: var(--sky-space-1);
}
.cameras__choice {
	display: flex;
	flex-direction: column;
	min-block-size: var(--sky-hit-min);
	padding: 0;
	border: 3px solid var(--sky-border);
	border-radius: var(--sky-radius-control);
	overflow: hidden;
	background: var(--sky-surface);
	color: var(--sky-text);
	font: inherit;
	font-size: var(--sky-text-small);
	cursor: pointer;
	touch-action: manipulation;
}
.cameras__choice[aria-pressed="true"] {
	border-color: var(--sky-accent);
	font-weight: var(--sky-weight-bold);
}
.cameras__thumbnail {
	inline-size: 100%;
	block-size: auto;
	aspect-ratio: 16 / 9;
}
.cameras__label {
	padding: 4px;
	overflow-wrap: anywhere;
}
</style>
