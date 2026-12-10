<script setup lang="ts">
/**
 * One photo that can be looked at closely (docs/plugins/immich.md, "Photo detail"): pinch or
 * double-tap zooms, a finger moves it while zoomed, and a swipe goes to the next or previous one.
 * Every gesture also has a button outside it (design 8). The full-size image loads only once
 * zoomed. A live photo moves while it is held, or while its button is on.
 */
import { computed, onBeforeUnmount, ref, watch } from "vue";

const MAX = 5;
const DOUBLE_TAP_MS = 350;
const HOLD_MS = 400;
const SWIPE_PX = 60;
const TAP_PX = 12;

const props = defineProps<{
	screen: string;
	full: string;
	motion?: string;
	live?: boolean;
}>();
const scale = defineModel<number>("scale", { required: true });
const emit = defineEmits<{ step: [delta: 1 | -1] }>();

const box = ref<HTMLElement | null>(null);
const x = ref(0);
const y = ref(0);
const held = ref(false);
const moving = computed(() => !!props.motion && (props.live || held.value));
const sharp = ref(false);
/** The full image, once it has loaded: until then the screen one stays, so nothing goes blank. */
watch(
	() => [scale.value > 1, props.full] as const,
	([zoomed, full], before) => {
		if (full !== before?.[1]) sharp.value = false;
		if (!zoomed || sharp.value) return;
		const img = new Image();
		img.onload = () => {
			if (props.full === full) sharp.value = true;
		};
		img.src = full;
	},
	{ immediate: true },
);
watch(
	() => props.screen,
	() => {
		scale.value = 1;
		pointers.clear();
		held.value = false;
	},
);
watch(scale, clamp);

/** Keep the photo over the box: it never goes further than its own edge. */
function clamp() {
	const el = box.value;
	const spareX = ((el?.clientWidth ?? 0) * (scale.value - 1)) / 2;
	const spareY = ((el?.clientHeight ?? 0) * (scale.value - 1)) / 2;
	x.value = Math.min(spareX, Math.max(-spareX, x.value)) || 0;
	y.value = Math.min(spareY, Math.max(-spareY, y.value)) || 0;
}
const limit = (v: number) => Math.min(MAX, Math.max(1, v));

interface Point {
	x: number;
	y: number;
}
const pointers = new Map<number, Point>();
let start: { at: Point; time: number; x: number; y: number } | null = null;
let pinch: { distance: number; scale: number } | null = null;
/** Two fingers were down, so letting go of them is no tap or swipe. */
let pinched = false;
let lastTap = { time: 0, x: 0, y: 0 };
let holdTimer: ReturnType<typeof setTimeout> | undefined;

const distance = () => {
	const [a, b] = [...pointers.values()];
	return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
};
/** Canvas px per screen px: the page is scaled as a whole. */
const ratio = () => {
	const el = box.value;
	const width = el?.getBoundingClientRect().width ?? 0;
	return el && width > 0 ? el.clientWidth / width : 1;
};

function down(e: PointerEvent) {
	pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
	try {
		box.value?.setPointerCapture(e.pointerId);
	} catch {
		// The pointer has gone already.
	}
	clearTimeout(holdTimer);
	if (pointers.size === 1) {
		pinched = false;
		start = {
			at: { x: e.clientX, y: e.clientY },
			time: e.timeStamp,
			x: x.value,
			y: y.value,
		};
		if (props.motion)
			holdTimer = setTimeout(() => (held.value = true), HOLD_MS);
	} else if (pointers.size === 2) {
		pinched = true;
		held.value = false;
		pinch = { distance: distance(), scale: scale.value };
	}
}
function move(e: PointerEvent) {
	if (!pointers.has(e.pointerId)) return;
	pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
	if (pinch && pointers.size >= 2) {
		if (pinch.distance > 0)
			scale.value = limit((pinch.scale * distance()) / pinch.distance);
		return;
	}
	if (!start || pinched) return;
	const dx = e.clientX - start.at.x;
	const dy = e.clientY - start.at.y;
	if (Math.hypot(dx, dy) > TAP_PX && !held.value) clearTimeout(holdTimer);
	if (scale.value > 1) {
		x.value = start.x + dx * ratio();
		y.value = start.y + dy * ratio();
		clamp();
	}
}
function up(e: PointerEvent) {
	if (!pointers.delete(e.pointerId)) return;
	clearTimeout(holdTimer);
	if (pointers.size < 2) pinch = null;
	if (pointers.size > 0) return;
	const from = start;
	const wasHeld = held.value;
	held.value = false;
	start = null;
	if (!from || pinched || wasHeld || e.type === "pointercancel") return;
	const dx = e.clientX - from.at.x;
	const dy = e.clientY - from.at.y;
	if (Math.hypot(dx, dy) <= TAP_PX) {
		const again =
			e.timeStamp - lastTap.time < DOUBLE_TAP_MS &&
			Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40;
		lastTap = again
			? { time: 0, x: 0, y: 0 }
			: { time: e.timeStamp, x: e.clientX, y: e.clientY };
		if (again) scale.value = scale.value > 1 ? 1 : 2.5;
		return;
	}
	// Sideways, and only while the whole photo shows: zoomed, the same movement pans it.
	if (
		scale.value === 1 &&
		Math.abs(dx) >= SWIPE_PX &&
		Math.abs(dx) > Math.abs(dy) * 1.5
	) {
		const rtl = getComputedStyle(box.value!).direction === "rtl";
		emit("step", dx < 0 === !rtl ? 1 : -1);
	}
}
onBeforeUnmount(() => clearTimeout(holdTimer));
</script>

<template>
	<div
		ref="box"
		class="stage"
		data-photo-stage
		@pointerdown="down"
		@pointermove="move"
		@pointerup="up"
		@pointercancel="up"
		@contextmenu.prevent
	>
		<img
			class="stage__image"
			:src="sharp && scale > 1 ? full : screen"
			alt=""
			draggable="false"
			:style="{ transform: `translate(${x}px, ${y}px) scale(${scale})` }"
		/>
		<video
			v-if="moving"
			class="stage__image"
			:src="motion"
			autoplay
			loop
			muted
			playsinline
			data-photo-motion
		/>
	</div>
</template>

<style scoped>
.stage {
	position: absolute;
	inset: 0;
	overflow: hidden;
	border-radius: var(--sky-radius-m);
	background: #000;
	touch-action: none;
	user-select: none;
}
.stage__image {
	position: absolute;
	inset: 0;
	inline-size: 100%;
	block-size: 100%;
	object-fit: contain;
	pointer-events: none;
}
</style>
