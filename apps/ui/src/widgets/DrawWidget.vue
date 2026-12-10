<script setup lang="ts">
/**
 * Minimal drawing surface. Direct drawing is deliberately not a command (design 4.1). Each
 * pointer draws its own stroke, so two people can draw at once. The pen's eraser end does
 * nothing outside a drawing surface; here it erases. An Excalidraw web widget may follow in vx
 * (design 8).
 */
import { SkyButton } from "@skyhold/ui-kit";
import { onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { capturePointer } from "../layout/pointer";

const { t } = useI18n();
const canvas = ref<HTMLCanvasElement | null>(null);
const last = new Map<number, { x: number; y: number }>();

onMounted(() => resize());

function resize() {
	const el = canvas.value;
	if (!el) return;
	el.width = el.clientWidth;
	el.height = el.clientHeight;
}

function point(e: PointerEvent) {
	const rect = canvas.value!.getBoundingClientRect();
	const scaleX = canvas.value!.width / rect.width;
	const scaleY = canvas.value!.height / rect.height;
	return {
		x: (e.clientX - rect.left) * scaleX,
		y: (e.clientY - rect.top) * scaleY,
	};
}

function down(e: PointerEvent) {
	capturePointer(e.target as Element, e.pointerId);
	last.set(e.pointerId, point(e));
}

function move(e: PointerEvent) {
	const from = last.get(e.pointerId);
	const ctx = canvas.value?.getContext("2d");
	if (!from || !ctx) return;
	const to = point(e);
	const erasing = e.pointerType === "pen" && (e.buttons & 32) !== 0;
	ctx.globalCompositeOperation = erasing ? "destination-out" : "source-over";
	ctx.strokeStyle = getComputedStyle(canvas.value!).color;
	ctx.lineWidth = erasing
		? 40
		: e.pointerType === "pen"
			? 2 + 8 * (e.pressure || 0.5)
			: 8;
	ctx.lineCap = "round";
	ctx.beginPath();
	ctx.moveTo(from.x, from.y);
	ctx.lineTo(to.x, to.y);
	ctx.stroke();
	last.set(e.pointerId, to);
}

function up(e: PointerEvent) {
	last.delete(e.pointerId);
}

function clear() {
	const ctx = canvas.value?.getContext("2d");
	ctx?.clearRect(0, 0, canvas.value!.width, canvas.value!.height);
}
</script>

<template>
	<div class="draw">
		<canvas
			ref="canvas"
			class="draw__canvas"
			:aria-label="t('widgets.drawing.hint')"
			@pointerdown="down"
			@pointermove="move"
			@pointerup="up"
			@pointercancel="up"
		/>
		<div class="draw__controls">
			<span class="draw__hint">{{ t("widgets.drawing.hint") }}</span>
			<SkyButton
				icon="trash"
				:label="t('widgets.drawing.clear')"
				@click="clear"
			/>
		</div>
	</div>
</template>

<style scoped>
.draw {
	display: flex;
	flex-direction: column;
	gap: var(--sky-space-2);
	block-size: 100%;
}
.draw__canvas {
	flex: 1;
	min-block-size: 0;
	inline-size: 100%;
	border-radius: var(--sky-radius-m);
	background: var(--sky-surface-muted);
	color: var(--sky-text);
	touch-action: none;
}
.draw__controls {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--sky-hit-gap);
	font-size: var(--sky-text-small);
	color: var(--sky-text-muted);
}
</style>
