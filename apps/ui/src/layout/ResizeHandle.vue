<script setup lang="ts">
/**
 * A grip on the boundary between two slots of a band (`width`) or between two bands (`height`):
 * a slim bar in a full-size hit target. The canvas places it and follows the drag; a press on
 * the grip goes no further, so it never also starts a move of the element underneath.
 */
import { useI18n } from "vue-i18n";

defineProps<{ resizes: "width" | "height" }>();
defineEmits<{
	/** The press; its `currentTarget` is the grip, which captures the pointer. */
	start: [event: PointerEvent];
	move: [event: PointerEvent];
	end: [];
	cancel: [];
}>();
const { t } = useI18n();
</script>

<template>
	<button
		type="button"
		class="handle"
		:class="resizes === 'width' ? 'handle--vertical' : 'handle--horizontal'"
		:aria-label="
			t(
				resizes === 'width'
					? 'layout.edit.resizeWidth'
					: 'layout.edit.resizeHeight',
			)
		"
		@pointerdown.stop="$emit('start', $event)"
		@pointermove="$emit('move', $event)"
		@pointerup="$emit('end')"
		@pointercancel="$emit('cancel')"
	/>
</template>

<style scoped>
.handle {
	position: absolute;
	z-index: 6;
	display: grid;
	place-items: center;
	padding: 0;
	border: 0;
	background: none;
	touch-action: none;
}
.handle::before {
	content: "";
	border-radius: 999px;
	background: var(--sky-text-muted);
}
.handle:active::before {
	background: var(--sky-accent);
}
.handle:focus-visible {
	outline: 4px solid var(--sky-focus);
	outline-offset: -8px;
	border-radius: var(--sky-radius-control);
}
/* In the gutter at the end of the bands, on the boundary it moves: never over an element. */
.handle--horizontal {
	inset-inline-end: var(--sky-space-1);
	inline-size: var(--sky-hit-min);
	block-size: var(--sky-hit-min);
	transform: translateY(-50%);
	cursor: ns-resize;
}
.handle--horizontal::before {
	inline-size: 52px;
	block-size: 10px;
}
/* On the edge between two elements: as tall as the cell allows, up to 128px, never below a full
   hit target. */
.handle--vertical {
	inset-block-start: 50%;
	inset-inline-end: 0;
	inline-size: var(--sky-hit-min);
	block-size: clamp(var(--sky-hit-min), 60%, 128px);
	transform: translate(50%, -50%);
	cursor: ew-resize;
}
.handle--vertical::before {
	inline-size: 10px;
	block-size: 72%;
}
</style>
