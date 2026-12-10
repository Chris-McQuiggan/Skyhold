<script setup lang="ts">
/**
 * The Cameras element in a layout (design 8.5): the cameras chosen in its settings (ADR-025),
 * one at a time, as a carousel. Only the camera in view refreshes. Tapping it opens the Cameras
 * app on that camera.
 */
import type { CameraInfo } from "@skyhold/sdk";
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import CarouselNav from "../CarouselNav.vue";
import { useWidget } from "../context";
import { useCarousel } from "../useCarousel";
import CameraView from "./CameraView.vue";
import { useOpenOnCamera } from "./useCameras";

const REFRESH_MS = 1000;

const props = defineProps<{ cameras: CameraInfo[] }>();
const { t } = useI18n();
const { options } = useWidget();
const openOnCamera = useOpenOnCamera();

const all = computed(() => options.value.allCameras !== false);
const chosen = computed(
	() => (options.value.cameras ?? []) as readonly string[],
);
const shown = computed(() =>
	all.value
		? props.cameras
		: props.cameras.filter((c) => chosen.value.includes(c.id)),
);
const noneChosen = computed(() => !all.value && !chosen.value.length);

const viewport = ref<HTMLElement | null>(null);
const {
	count,
	index,
	pages,
	animate,
	dragPx,
	dragging,
	down,
	move,
	end,
	click,
	turn,
} = useCarousel({
	items: shown,
	id: (c) => c.id,
	viewport,
	rotates: () => options.value.rotate !== false,
	rotateMs: () => Number(options.value.rotateSec ?? 15) * 1000,
});
const opening = () =>
	(openOnCamera.value = shown.value[index.value]?.id ?? null);
</script>

<template>
	<div class="cameras-glance" @click="opening">
		<p v-if="count === 0" class="cameras-glance__empty">
			{{
				noneChosen
					? t("widgets.cameraView.noneChosen")
					: t("widgets.cameraView.chosenGone")
			}}
		</p>
		<template v-else>
			<div
				ref="viewport"
				class="cameras-glance__viewport"
				:class="{ 'cameras-glance__viewport--moving': !dragging && animate }"
				:style="{ '--drag': `${dragPx}px` }"
				@pointerdown="down"
				@pointermove="move"
				@pointerup="end"
				@pointercancel="end($event, true)"
				@click.capture="click"
			>
				<CameraView
					v-for="page in pages"
					:key="`${page.at}:${page.item.id}`"
					class="cameras-glance__page"
					:style="{ '--by': page.by }"
					:camera="page.item"
					:every-ms="page.by === 0 ? REFRESH_MS : null"
					caption
					:inert="page.by !== 0"
					:aria-hidden="page.by !== 0 ? 'true' : undefined"
					:data-glance-camera="page.by === 0 ? page.item.id : undefined"
				/>
			</div>
			<!-- A swipe is only a shortcut for these (design 8: no hidden gestures). -->
			<CarouselNav
				v-if="count > 1"
				:count="count"
				:index="index"
				:label="t('widgets.cameraView.choose')"
				:previous="t('widgets.cameraView.previous')"
				:next="t('widgets.cameraView.next')"
				:position="
					t('widgets.cameraView.position', { at: index + 1, total: count })
				"
				@turn="turn"
			/>
		</template>
	</div>
</template>

<style scoped>
.cameras-glance {
	display: flex;
	flex-direction: column;
	block-size: 100%;
	overflow: hidden;
	container: carousel / inline-size;
	border-radius: var(--sky-radius-l);
	background: var(--sky-surface);
	color: var(--sky-text);
}
.cameras-glance__empty {
	margin: auto;
	padding: var(--sky-space-3);
	color: var(--sky-text-muted);
	font-size: var(--sky-text-body);
	text-align: center;
}
.cameras-glance__viewport {
	--dir: 1;
	position: relative;
	flex: 1;
	min-block-size: 0;
	overflow: hidden;
	user-select: none;
	touch-action: pan-y;
}
:global([dir="rtl"] .cameras-glance__viewport) {
	--dir: -1;
}
.cameras-glance__page {
	position: absolute;
	inset: 0;
	transform: translateX(calc(var(--by) * var(--dir) * 100% + var(--drag, 0px)));
}
.cameras-glance__viewport--moving .cameras-glance__page {
	transition: transform var(--sky-motion-medium) var(--sky-ease);
}
</style>
