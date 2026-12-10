<script setup lang="ts">
/**
 * One camera's picture, filling its place. Says when the camera is unavailable or the picture
 * has stopped updating, so an old picture never passes as the present.
 */
import type { CameraInfo } from "@skyhold/sdk";
import { SkyIcon } from "@skyhold/ui-kit";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { useSettings } from "../../settings";
import { formatTime, useNow } from "../../time";
import { useStill } from "./useStill";

const props = defineProps<{
	camera: CameraInfo;
	/** Time between pictures; null takes a single one. */
	everyMs: number | null;
	/** A large view: use the best still the camera has. */
	high?: boolean;
	/** Show the name and the age over the picture. */
	caption?: boolean;
}>();
const { t } = useI18n();
const settings = useSettings();
const now = useNow();
const { src, at, failed, isOld } = useStill({
	camera: () => props.camera,
	high: () => props.high === true,
	everyMs: () => props.everyMs,
});

const old = computed(
	() => props.everyMs !== null && isOld(now.value.epochMilliseconds),
);
const note = computed(() => {
	if (!src.value)
		return !props.camera.available || failed.value
			? t("widgets.cameraView.unavailable")
			: t("widgets.cameraView.loading");
	if (old.value && at.value !== null)
		return t("widgets.cameraView.old", {
			time: formatTime(
				Temporal.Instant.fromEpochMilliseconds(at.value),
				settings.value.locale,
				settings.value.timeZone,
			),
		});
	return props.camera.available ? "" : t("widgets.cameraView.unavailable");
});
</script>

<template>
	<div class="camera" :data-camera="camera.id">
		<img
			v-if="src"
			class="camera__picture"
			:class="{ 'camera__picture--old': note }"
			:src="src"
			:alt="camera.name"
			draggable="false"
		/>
		<div v-else class="camera__empty">
			<SkyIcon name="camera" :size="caption ? 48 : 32" />
			<span v-if="caption">{{ note }}</span>
		</div>
		<div v-if="caption" class="camera__caption">
			<span class="camera__name">{{ camera.name }}</span>
			<span v-if="src && note" role="status" data-camera-note>{{ note }}</span>
		</div>
	</div>
</template>

<style scoped>
/* Pictures sit on black in both themes, with light text over them. */
.camera {
	position: relative;
	block-size: 100%;
	overflow: hidden;
	background: #000;
	color: #fff;
}
.camera__picture {
	display: block;
	inline-size: 100%;
	block-size: 100%;
	object-fit: contain;
	pointer-events: none;
}
.camera__picture--old {
	opacity: 0.5;
}
.camera__empty {
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: var(--sky-space-1);
	block-size: 100%;
	font-size: var(--sky-text-body);
}
.camera__caption {
	position: absolute;
	inset-inline: 0;
	inset-block-end: 0;
	display: flex;
	flex-wrap: wrap;
	justify-content: space-between;
	column-gap: var(--sky-space-2);
	padding: var(--sky-space-1) var(--sky-space-2);
	background: rgb(0 0 0 / 0.6);
	font-size: var(--sky-text-small);
}
.camera__name {
	font-size: var(--sky-text-body);
	font-weight: var(--sky-weight-medium);
}
</style>
