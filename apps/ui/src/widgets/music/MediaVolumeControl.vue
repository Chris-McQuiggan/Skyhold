<script setup lang="ts">
/**
 * The Media volume (ADR-036) in the Now playing element: a speaker button that lays the Media
 * slider over the element, for the hub's own sound (a web widget, native video, a cast, the hub
 * player). The overlay covers the nearest positioned ancestor, the element's host, so it stays
 * inside the element's slot however small. A press elsewhere, or the close button, hides it.
 */
import { SkyButton, SkySlider } from "@skyhold/ui-kit";
import { onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useMediaVolume } from "../../mediaVolume";

const { t } = useI18n();
const mediaVolume = useMediaVolume();
const open = ref(false);
const panel = ref<HTMLElement | null>(null);
const outside = (e: PointerEvent) => {
	if (panel.value && !panel.value.contains(e.target as Node))
		open.value = false;
};
watch(open, (on) => {
	if (on) document.addEventListener("pointerdown", outside, true);
	else document.removeEventListener("pointerdown", outside, true);
});
onBeforeUnmount(() =>
	document.removeEventListener("pointerdown", outside, true),
);
</script>

<template>
	<SkyButton
		class="np__more"
		icon-only
		icon="speaker"
		:label="t('settings.audioOutput.media')"
		:aria-expanded="open"
		data-now-playing-volume
		@click.stop="open = !open"
	/>
	<div
		v-if="open"
		ref="panel"
		class="np-volume"
		data-now-playing-volume-panel
		@click.stop
	>
		<SkySlider
			class="np-volume__slider"
			:value="mediaVolume.level.value"
			:label="t('settings.audioOutput.media')"
			:format="(value) => t('settings.audioOutput.percent', { value })"
			@change="(value) => void mediaVolume.set(value)"
		/>
		<SkyButton
			icon-only
			icon="close"
			:label="t('common.close')"
			@click.stop="open = false"
		/>
	</div>
</template>

<style scoped>
.np-volume {
	position: absolute;
	inset: 0;
	z-index: 1;
	display: flex;
	align-items: center;
	gap: var(--sky-space-2);
	padding: var(--sky-space-2);
	border-radius: inherit;
	background: var(--sky-surface);
	cursor: default;
}
.np-volume__slider {
	flex: 1;
	min-inline-size: 0;
}
</style>
