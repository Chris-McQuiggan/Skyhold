<script setup lang="ts">
/**
 * A camera's still image, refreshed about once a second (design 4.4, progressive camera
 * content). Each new image replaces the previous one only once it has decoded, so the area never
 * goes blank after the first image. The camera is a `camera.stream` id; its still loads through
 * the media path (ADR-019). Live video is not played yet.
 */
import type { CameraState } from "@skyhold/sdk";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useCapability } from "../capabilities";

const props = defineProps<{ camera: string }>();
const emit = defineEmits<{ picture: [Blob] }>();
const { t } = useI18n();
const cameras = useCapability("camera.stream");
const info = computed(() =>
	(cameras.data.value as CameraState | null)?.cameras.find(
		(c) => c.id === props.camera,
	),
);
const shown = ref<string | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;
let stopped = false;

async function load(): Promise<void> {
	const url = info.value?.still;
	if (url) {
		try {
			const res = await fetch(url, { cache: "no-store" });
			if (res.ok) {
				const picture = await res.blob();
				const blob = URL.createObjectURL(picture);
				const img = new Image();
				img.src = blob;
				const ok =
					typeof img.decode !== "function" ||
					(await img.decode().then(
						() => true,
						() => false,
					));
				if (ok && !stopped) {
					const old = shown.value;
					shown.value = blob;
					emit("picture", picture);
					if (old) URL.revokeObjectURL(old);
				} else URL.revokeObjectURL(blob);
			}
		} catch {
			// keep the last image
		}
	}
	if (!stopped) timer = setTimeout(load, 1000);
}
watch(
	info,
	(now, before) => !before && now && (clearTimeout(timer), void load()),
);
void load();
onBeforeUnmount(() => {
	stopped = true;
	clearTimeout(timer);
	if (shown.value) URL.revokeObjectURL(shown.value);
});
</script>

<template>
	<img v-if="shown" class="camera-still" :src="shown" :alt="info?.name ?? ''" />
	<span v-else>{{ t("notifications.cameraLoading") }}</span>
</template>

<style scoped>
.camera-still {
	inline-size: 100%;
	block-size: 100%;
	object-fit: contain;
}
</style>
