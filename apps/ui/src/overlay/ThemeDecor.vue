<script setup lang="ts">
/**
 * A special theme's decorations (design 8 theming): a trim along the top of the dock and a few
 * shapes drifting behind the layout. Nothing here can be touched, nothing covers a widget, and
 * only transform and opacity move, slowly, for the Pi's GPU. Reduced motion holds every shape
 * still; under full software dimming nothing moves.
 */
import type { SpecialThemeId } from "@skyhold/core";
import { computed } from "vue";
import { particles, THEME_DECOR } from "./themeDecor";
import ThemeScenery from "./ThemeScenery.vue";

const props = defineProps<{
	look: SpecialThemeId;
	widthPx: number;
	heightPx: number;
	dockPx: number;
	dark: boolean;
	/** Reduced motion: everything stays where it is. */
	still: boolean;
	/**
	 * Covered by software dimming at full black: nothing moves. A display turned off another way
	 * needs no pause, as the compositor then asks for no frames; and one that only reports being
	 * off (the windowed dev shell) is still seen.
	 */
	paused: boolean;
	/** Edit mode: the frame gives way to the zone rail and the height grips. */
	editing: boolean;
}>();

/** The trim's height: `ABOVE` px over the dock's top edge (the layout's own margin), the rest
 * in the dock's top padding. */
const TRIM_PX = 20;
const ABOVE = 8;
/** The layout's margins (LayoutCanvas: bands' slots and their padding), which the frame keeps to. */
const TOP_PX = 8;
const SIDE_PX = 24;

const decor = computed(() => THEME_DECOR[props.look]);
const area = computed(() => Math.max(0, props.heightPx - props.dockPx));
const shapes = computed(() =>
	particles(
		decor.value,
		[...props.look].reduce((a, c) => a * 31 + c.charCodeAt(0), 7),
	),
);
const colours = computed(() =>
	props.dark ? decor.value.colours.dark : decor.value.colours.light,
);
/** A shape's own colour if it has one, otherwise the next in turn. */
function shapeColour(p: { shape: string; colour: number }): string {
	const own =
		decor.value.shapeColours?.[
			p.shape as keyof typeof decor.value.shapeColours
		];
	if (own) return props.dark ? own.dark : own.light;
	return colours.value[p.colour % colours.value.length]!;
}
const GOLD = computed(() => (props.dark ? "#f6d36b" : "#c9971f"));
const trimColour = (i: number) =>
	decor.value.trimColours[i % decor.value.trimColours.length]!;

/** Points along the trim, every `step` px, centred. */
function along(step: number): number[] {
	const n = Math.max(1, Math.floor(props.widthPx / step));
	const start = (props.widthPx - (n - 1) * step) / 2;
	return Array.from({ length: n }, (_, i) => Math.round(start + i * step));
}
/** Swags hanging between hooks `step` px apart, dipping `dip` px. */
function swags(step: number, y: number, dip: number): string {
	let d = `M0 ${y}`;
	for (let x = 0; x < props.widthPx; x += step)
		d += ` Q${x + step / 2} ${y + dip * 2} ${x + step} ${y}`;
	return d;
}

const lights = computed(() => along(60));
const flags = computed(() => along(36));
const garland = computed(() => along(44));
const icicles = computed(() =>
	along(26).map((x, i) => ({ x, len: 4 + ((i * 7) % 9) })),
);
const blades = computed(() =>
	Array.from({ length: Math.ceil(props.widthPx / 7) }, (_, i) => ({
		x: i * 7,
		top: (i * 5) % 6,
	})),
);
const daisies = computed(() => along(84));
const starRow = computed(() => along(34));
const toadstools = computed(() => along(76));
const merlons = computed(() =>
	Array.from({ length: Math.ceil(props.widthPx / 24) }, (_, i) => i * 24 + 6),
);
/** Big and small cogs in turn, close enough to mesh. */
const cogs = computed(() => along(17));
const neonNodes = computed(() => along(120));
/** A neon tube along the dock that jogs up and down like a circuit trace. */
const neonTrace = computed(() => {
	let d = `M0 ${ABOVE}`;
	for (let x = 0; x < props.widthPx; x += 120)
		d += ` H${x + 50} L${x + 56} ${ABOVE - 5} H${x + 100} L${x + 106} ${ABOVE}`;
	return d;
});

/** Points down a side of the frame, every `step` px, from the top margin to the dock. */
function down(step: number): number[] {
	const n = Math.max(1, Math.floor((area.value - TOP_PX) / step));
	return Array.from({ length: n }, (_, i) => TOP_PX + step / 2 + i * step);
}
/** A gentle wave down the middle of a side margin. */
function sideWave(x: number, step: number, sway: number): string {
	let d = `M${x} 0`;
	for (let y = 0; y < area.value; y += step)
		d += ` Q${x + sway} ${y + step / 2} ${x} ${y + step}`;
	return d;
}
const sideLights = computed(() => down(56));
const topLights = computed(() => along(48));
const vineFlowers = computed(() => down(64));
const topFlags = computed(() => along(22));
const snowDrift = computed(() => {
	let d = `M0 ${ABOVE + 2}`;
	for (let x = 0; x < props.widthPx; x += 90)
		d += ` Q${x + 45} ${ABOVE - 6 + ((x / 90) % 2) * 3} ${x + 90} ${ABOVE + 2}`;
	return `${d} L${props.widthPx} ${ABOVE + 4} L0 ${ABOVE + 4} Z`;
});
/** One wavelength more than the width, so sliding by one wavelength loops without a seam. */
const WAVE = 60;
const waves = computed(() => {
	let d = `M0 ${ABOVE}`;
	for (let x = 0; x < props.widthPx + WAVE; x += WAVE)
		d += ` q${WAVE / 4} -6 ${WAVE / 2} 0 t${WAVE / 2} 0`;
	return d;
});
</script>

<template>
	<div
		class="decor"
		:class="{ 'decor--still': still, 'decor--paused': paused }"
		:data-decor="look"
		aria-hidden="true"
	>
		<div
			class="decor__sky"
			:style="{ blockSize: `${area}px`, '--area': `${area}px` }"
			data-decor-sky
		>
			<!-- The wrapper falls or rises; the shape inside sways and rocks on its own rhythm. -->
			<div
				v-for="(p, i) in shapes"
				:key="i"
				class="decor__shape"
				:class="`decor__shape--${decor.motion}`"
				:style="{
					insetInlineStart: `${Math.round(p.x * widthPx)}px`,
					color: shapeColour(p),
					opacity: p.opacity,
					animationDuration: `${p.durationS}s`,
					animationDelay: `${p.delayS}s`,
					'--y': p.y,
					'--drift': `${p.driftPx}px`,
					'--angle': `${p.angleDeg}deg`,
					'--spin': `${p.spinDeg}deg`,
					'--sway': `${p.swayPx}px`,
					'--rock': `${p.rockDeg}deg`,
				}"
				:data-speed="p.durationS"
				data-decor-shape
			>
				<svg
					class="decor__sway"
					viewBox="0 0 24 24"
					:width="p.sizePx"
					:height="p.sizePx"
					:style="{
						animationDuration: `${p.swayS}s`,
						animationDelay: `${-((i * 0.37) % p.swayS).toFixed(2)}s`,
					}"
				>
					<g
						v-if="p.shape === 'snowflake'"
						fill="none"
						stroke="currentColor"
						stroke-width="1.8"
						stroke-linecap="round"
					>
						<path d="M12 2v20M3.3 7l17.4 10M3.3 17l17.4-10" />
						<path
							d="M9.5 3.8 12 6.2l2.5-2.4M9.5 20.2 12 17.8l2.5 2.4M3.6 11l3.3 1-.8 3.3M20.4 13l-3.3-1 .8-3.3"
						/>
					</g>
					<path
						v-else-if="p.shape === 'bethlehem'"
						fill="currentColor"
						d="M12 .5l1.4 7.6 4.3-3.8-2.9 5 6.2 2.7-6.2 1.6 2.4 4.6-4.1-3L12 23.8l-1.1-8.6-4.1 3 2.4-4.6L3 12l6.2-2.7-2.9-5 4.3 3.8Z"
					/>
					<g v-else-if="p.shape === 'angel'" fill="currentColor">
						<ellipse
							cx="12"
							cy="2.6"
							rx="3"
							ry="1"
							fill="none"
							stroke="currentColor"
							stroke-width="0.9"
						/>
						<circle cx="12" cy="6" r="2.4" />
						<path d="M12 9 7.4 21.5h9.2Z" />
						<path
							d="M11.2 10.5C8 7.4 3.8 7.6 2.6 11.6c2.8-.8 5.6 0 8.6 1.6Zm1.6 0c3.2-3.1 7.4-2.9 8.6 1.1-2.8-.8-5.6 0-8.6 1.6Z"
							opacity="0.8"
						/>
					</g>
					<path
						v-else-if="p.shape === 'cross'"
						fill="currentColor"
						d="M10.6 2h2.8v6.2h5.2V11h-5.2v11h-2.8V11H5.4V8.2h5.2Z"
					/>
					<path
						v-else-if="p.shape === 'dove'"
						fill="currentColor"
						d="M2.5 13.4c2.6-.9 4.8-.6 7 .7.6-4.2 3.6-8 8.6-9.4-1.6 2.8-2.2 5.6-4 7.8 2.2-.2 4.4.6 6.6 2.4-3 .6-6 .6-8.4-.2-1.8 2.6-4.6 4-7.8 3.8 1.4-1.4 2.4-2.8 2.8-4.3-1.6-.6-3.2-.8-4.8-.8Z"
					/>
					<path
						v-else-if="p.shape === 'star'"
						fill="currentColor"
						d="m12 2.5 2.6 6.2 6.7.5-5.1 4.4 1.6 6.5L12 16.6l-5.8 3.5 1.6-6.5-5.1-4.4 6.7-.5Z"
					/>
					<g v-else-if="p.shape === 'egg'">
						<path
							fill="currentColor"
							d="M12 2.5c3.9 0 7 6 7 10.5a7 7 0 0 1-14 0c0-4.5 3.1-10.5 7-10.5Z"
						/>
						<path
							d="M5.6 12.5l2.1-1.6 2.1 1.6 2.2-1.6 2.1 1.6 2.1-1.6 2.2 1.6"
							fill="none"
							stroke="#ffffff"
							stroke-width="1.4"
							stroke-linejoin="round"
							opacity="0.85"
						/>
					</g>
					<path
						v-else-if="p.shape === 'petal'"
						fill="currentColor"
						d="M12 2.5c4.5 3.4 5.6 9 0 19-5.6-10-4.5-15.6 0-19Z"
					/>
					<g v-else-if="p.shape === 'butterfly'" class="decor__wings">
						<path
							fill="currentColor"
							d="M12 12C9.2 5.4 3 4.2 3 8.2s4.4 4.9 9 3.8Zm0 0c2.8-6.6 9-7.8 9-3.8s-4.4 4.9-9 3.8Zm0 0c-2.6 3.8-6.8 5.9-6.8 3s3-3.2 6.8-3Zm0 0c2.6 3.8 6.8 5.9 6.8 3s-3-3.2-6.8-3Z"
						/>
						<path
							d="M12 8v9"
							stroke="currentColor"
							stroke-width="1.4"
							stroke-linecap="round"
							opacity="0.7"
						/>
					</g>
					<g v-else-if="p.shape === 'bubble'">
						<circle
							cx="12"
							cy="12"
							r="9"
							fill="none"
							stroke="currentColor"
							stroke-width="1.6"
						/>
						<path
							d="M7.5 9.5a5 5 0 0 1 3-3"
							fill="none"
							stroke="currentColor"
							stroke-width="1.6"
							stroke-linecap="round"
						/>
					</g>
					<g v-else-if="p.shape === 'leaf'">
						<path
							fill="currentColor"
							d="M12 2c5 4 7.2 9 4.2 14-1.6 2.6-4.2 3.4-4.2 6 0-2.6-2.6-3.4-4.2-6C4.8 11 7 6 12 2Z"
						/>
						<path
							d="M12 5v16"
							stroke="rgb(0 0 0 / 0.25)"
							stroke-width="1"
							fill="none"
						/>
					</g>
					<path
						v-else-if="p.shape === 'sparkle'"
						fill="currentColor"
						d="M12 2c.8 5.2 4.8 9.2 10 10-5.2.8-9.2 4.8-10 10-.8-5.2-4.8-9.2-10-10 5.2-.8 9.2-4.8 10-10Z"
					/>
					<g v-else-if="p.shape === 'planet'">
						<circle cx="12" cy="12" r="6" fill="currentColor" />
						<ellipse
							cx="12"
							cy="12"
							rx="10.5"
							ry="3"
							fill="none"
							stroke="currentColor"
							stroke-width="1.4"
							transform="rotate(-20 12 12)"
						/>
					</g>
					<g v-else-if="p.shape === 'rocket'">
						<path fill="#f6d34a" d="M9.8 18.5h4.4L12 23Z" />
						<path
							fill="currentColor"
							d="M12 1.5c3 2.6 4.3 6.6 4.3 11.4v5.6H7.7v-5.6C7.7 8.1 9 4.1 12 1.5ZM7.7 12.5 4.5 17v3l3.2-1.5Zm8.6 0 3.2 4.5v3l-3.2-1.5Z"
						/>
						<circle cx="12" cy="9.5" r="1.8" fill="#ffffff" />
					</g>
					<g v-else-if="p.shape === 'wisp'" fill="currentColor">
						<circle cx="12" cy="12" r="10" opacity="0.15" />
						<circle cx="12" cy="12" r="6.5" opacity="0.3" />
						<circle cx="12" cy="12" r="3.5" />
					</g>
					<path
						v-else-if="p.shape === 'fleur'"
						fill="currentColor"
						d="M12 2c-2 2.5-2.4 5.4-1 8.4.4 1 .6 2 .6 3.1h.8c0-1.1.2-2.1.6-3.1C14.4 7.4 14 4.5 12 2Zm-1.4 11.5C9 9.6 5.4 8.6 3.4 10.6c-1.6 1.6-.8 4.4 1.6 4.2-1.4-1.6-.4-3.4 1.4-3.2 1.6.2 2.8 1.2 4.2 1.9Zm2.8 0c1.6-3.9 5.2-4.9 7.2-2.9 1.6 1.6.8 4.4-1.6 4.2 1.4-1.6.4-3.4-1.4-3.2-1.6.2-2.8 1.2-4.2 1.9ZM7.5 14.2h9v1.8h-9ZM11 16h2l-.3 5 1.5 1.5h-4.4l1.5-1.5Z"
					/>
					<g v-else-if="p.shape === 'feather'">
						<path
							fill="currentColor"
							d="M19.5 2.5C12 3.5 7 9 6.4 16.6 10.5 15 17.8 11 19.5 2.5Z"
						/>
						<path
							d="M19.5 2.5 4.5 21.5"
							stroke="currentColor"
							stroke-width="1.2"
							stroke-linecap="round"
						/>
					</g>
					<g v-else-if="p.shape === 'shield'">
						<path
							fill="currentColor"
							d="M12 2.5 20 5v6.5c0 5-3.4 8.6-8 10-4.6-1.4-8-5-8-10V5Z"
						/>
						<path d="M12 5v14M6.5 10h11" :stroke="GOLD" stroke-width="1.8" />
					</g>
					<g v-else-if="p.shape === 'steam'" fill="currentColor">
						<circle cx="8.5" cy="14.5" r="5" />
						<circle cx="15.5" cy="13.5" r="5.5" />
						<circle cx="12" cy="8.5" r="4.5" />
					</g>
					<g v-else-if="p.shape === 'gear'">
						<circle
							cx="12"
							cy="12"
							r="8.5"
							fill="none"
							stroke="currentColor"
							stroke-width="3"
							stroke-dasharray="3.34 3.34"
						/>
						<path
							fill="currentColor"
							fill-rule="evenodd"
							d="M12 5a7 7 0 1 0 0 14 7 7 0 1 0 0-14Zm0 4.4a2.6 2.6 0 1 1 0 5.2 2.6 2.6 0 1 1 0-5.2Z"
						/>
					</g>
					<g v-else-if="p.shape === 'pixel'" fill="currentColor">
						<rect x="5" y="3" width="6" height="6" />
						<rect x="11" y="9" width="6" height="6" opacity="0.7" />
						<rect x="5" y="15" width="6" height="6" opacity="0.4" />
					</g>
					<g v-else-if="p.shape === 'circuit'">
						<path
							d="M5 20v-7l6-6h8M11 7V3"
							fill="none"
							stroke="currentColor"
							stroke-width="1.8"
						/>
						<circle cx="5" cy="20" r="2.2" fill="currentColor" />
						<circle cx="19" cy="7" r="2.2" fill="currentColor" />
						<circle cx="11" cy="3" r="1.6" fill="currentColor" />
					</g>
				</svg>
			</div>
		</div>

		<!-- Still scenery, standing on the dock's trim. -->
		<svg
			v-if="!editing"
			class="decor__scenery"
			:width="widthPx"
			:height="area + ABOVE"
			:viewBox="`0 0 ${widthPx} ${area + ABOVE}`"
			:data-decor-scenery="decor.scenery"
		>
			<ThemeScenery
				:scenery="decor.scenery"
				:width-px="widthPx"
				:ground-y="area + ABOVE - 2"
				:dark="dark"
			/>
		</svg>

		<svg
			v-if="decor.frame && !editing"
			class="decor__frame"
			:width="widthPx"
			:height="area"
			:viewBox="`0 0 ${widthPx} ${area}`"
			:data-decor-frame="decor.frame"
		>
			<template v-if="decor.frame === 'lights'">
				<!-- Along the top margin, then down both sides to the dock. -->
				<path
					:d="swags(48, 1.5, 1)"
					fill="none"
					stroke="#2f3a2f"
					stroke-width="1.2"
				/>
				<ellipse
					v-for="(x, i) in topLights"
					:key="`t${x}`"
					class="decor__bulb"
					:cx="x"
					:cy="TOP_PX - 3"
					rx="2.2"
					ry="3"
					:fill="trimColour(i + 1)"
					:style="{ animationDelay: `${-(i % 4) * 0.7}s` }"
				/>
				<!-- The Star of Bethlehem tops each string, in the top corners. -->
				<path
					v-for="side in [SIDE_PX / 2, widthPx - SIDE_PX / 2]"
					:key="`star${side}`"
					:transform="`translate(${side - 11} 0) scale(0.92)`"
					d="M12 .5l1.4 7.6 4.3-3.8-2.9 5 6.2 2.7-6.2 1.6 2.4 4.6-4.1-3L12 23.8l-1.1-8.6-4.1 3 2.4-4.6L3 12l6.2-2.7-2.9-5 4.3 3.8Z"
					:fill="GOLD"
					data-decor-bethlehem
				/>
				<template
					v-for="side in [SIDE_PX / 2, widthPx - SIDE_PX / 2]"
					:key="side"
				>
					<path
						:d="sideWave(side, 56, side < widthPx / 2 ? -4 : 4)"
						fill="none"
						stroke="#2f3a2f"
						stroke-width="1.4"
					/>
					<g v-for="(y, i) in sideLights" :key="`${side}-${y}`">
						<ellipse
							class="decor__bulb"
							:cx="side + (i % 2 ? 5 : -5)"
							:cy="y"
							rx="4.4"
							ry="3.2"
							:fill="trimColour(i + (side < widthPx / 2 ? 0 : 2))"
							:style="{ animationDelay: `${-(i % 5) * 0.5}s` }"
						/>
						<!-- A Bethlehem star or holly now and then. -->
						<path
							v-if="i % 6 === 0 && i > 0"
							:transform="`translate(${side - 8} ${y + 20}) scale(0.67)`"
							d="M12 .5l1.4 7.6 4.3-3.8-2.9 5 6.2 2.7-6.2 1.6 2.4 4.6-4.1-3L12 23.8l-1.1-8.6-4.1 3 2.4-4.6L3 12l6.2-2.7-2.9-5 4.3 3.8Z"
							:fill="GOLD"
						/>
						<g v-if="i % 6 === 3" :transform="`translate(${side} ${y + 28})`">
							<path
								d="M0 0c-3-4-8-4-10-1 3 0 3 3 6 2-1 2 1 3 4-1Zm0 0c3-4 8-4 10-1-3 0-3 3-6 2 1 2-1 3-4-1Z"
								fill="#2e7d3e"
							/>
							<circle cx="-1.6" cy="1.6" r="1.8" fill="#c62f2f" />
							<circle cx="1.6" cy="1.6" r="1.8" fill="#c62f2f" />
						</g>
					</g>
				</template>
			</template>

			<template v-else>
				<!-- Small bunting along the top, a flowering vine up both sides. -->
				<path
					:d="swags(22, 1, 0.5)"
					fill="none"
					:stroke="dark ? '#f6f1fa' : '#8a7aa0'"
					stroke-width="0.8"
				/>
				<polygon
					v-for="(x, i) in topFlags"
					:key="`t${x}`"
					:points="`${x - 5},1.5 ${x + 5},1.5 ${x},${TOP_PX - 0.5}`"
					:fill="trimColour(i)"
				/>
				<template
					v-for="side in [SIDE_PX / 2, widthPx - SIDE_PX / 2]"
					:key="side"
				>
					<path
						:d="sideWave(side, 64, side < widthPx / 2 ? -6 : 6)"
						fill="none"
						:stroke="dark ? '#7fb37a' : '#6a9a5f'"
						stroke-width="1.6"
					/>
					<g v-for="(y, i) in vineFlowers" :key="`${side}-${y}`">
						<path
							:transform="`translate(${side + (i % 2 ? 5 : -5)} ${y - 14}) rotate(${i % 2 ? 40 : -40})`"
							d="M0 0c3-3 7-2 7 0s-4 3-7 0Z"
							:fill="dark ? '#7fb37a' : '#6a9a5f'"
						/>
						<path
							v-if="i % 4 === 2"
							:transform="`translate(${side - 8} ${y - 9}) scale(0.67)`"
							d="M10.6 2h2.8v6.2h5.2V11h-5.2v11h-2.8V11H5.4V8.2h5.2Z"
							:fill="GOLD"
							data-decor-cross
						/>
						<g v-else-if="i % 4 === 0" :transform="`translate(${side} ${y})`">
							<ellipse
								cx="0"
								cy="0"
								rx="5.2"
								ry="7"
								:fill="trimColour(i + 1)"
							/>
							<path
								d="M-5 0l1.7-1.4L-1.6 0 0-1.4 1.6 0l1.7-1.4L5 0"
								fill="none"
								stroke="#ffffff"
								stroke-width="1"
							/>
						</g>
						<g v-else :transform="`translate(${side} ${y})`">
							<circle
								v-for="a in [0, 72, 144, 216, 288]"
								:key="a"
								:cx="3.6 * Math.cos((a * Math.PI) / 180)"
								:cy="3.6 * Math.sin((a * Math.PI) / 180)"
								r="2.6"
								:fill="trimColour(i)"
							/>
							<circle r="1.7" fill="#f6d34a" />
						</g>
					</g>
				</template>
			</template>
		</svg>

		<svg
			class="decor__trim"
			:width="widthPx"
			:height="TRIM_PX"
			:viewBox="`0 0 ${widthPx} ${TRIM_PX}`"
			:style="{ insetBlockEnd: `${dockPx - (TRIM_PX - ABOVE)}px` }"
			:data-decor-trim="decor.trim"
		>
			<template v-if="decor.trim === 'lights'">
				<path
					:d="swags(60, 4, 3)"
					fill="none"
					stroke="#2f3a2f"
					stroke-width="1.5"
				/>
				<g v-for="(x, i) in lights" :key="x">
					<rect :x="x - 2" y="8" width="4" height="3" fill="#5b5f66" />
					<ellipse
						class="decor__bulb"
						:cx="x"
						cy="15"
						rx="3.2"
						ry="4.6"
						:fill="trimColour(i)"
						:style="{ animationDelay: `${-(i % 5) * 0.6}s` }"
					/>
				</g>
			</template>

			<template v-else-if="decor.trim === 'snow'">
				<polygon
					v-for="(c, i) in icicles"
					:key="c.x"
					:points="`${c.x - 3},${ABOVE + 3} ${c.x + 3},${ABOVE + 3} ${c.x},${ABOVE + 3 + c.len}`"
					:fill="trimColour(1 + i)"
				/>
				<path :d="snowDrift" :fill="trimColour(0)" />
			</template>

			<template v-else-if="decor.trim === 'bunting'">
				<path
					:d="swags(36, ABOVE - 2, 1)"
					fill="none"
					stroke="#f6f1fa"
					stroke-width="1"
				/>
				<polygon
					v-for="(x, i) in flags"
					:key="x"
					:points="`${x - 9},${ABOVE - 1} ${x + 9},${ABOVE - 1} ${x},${ABOVE + 11}`"
					:fill="trimColour(i)"
				/>
			</template>

			<template v-else-if="decor.trim === 'grass'">
				<polygon
					v-for="(b, i) in blades"
					:key="b.x"
					:points="`${b.x},${ABOVE + 3} ${b.x + 3.5},${b.top} ${b.x + 7},${ABOVE + 3}`"
					:fill="trimColour(i % 2)"
				/>
				<g v-for="x in daisies" :key="x">
					<circle :cx="x" cy="3" r="3" :fill="trimColour(2)" />
					<circle :cx="x" cy="3" r="1.2" :fill="trimColour(3)" />
				</g>
			</template>

			<template v-else-if="decor.trim === 'waves'">
				<g class="decor__waves">
					<path
						:d="`${waves} V${TRIM_PX} H0 Z`"
						:fill="trimColour(0)"
						opacity="0.55"
					/>
					<path
						:d="waves"
						fill="none"
						:stroke="trimColour(1)"
						stroke-width="2"
					/>
				</g>
			</template>

			<template v-else-if="decor.trim === 'leaves'">
				<path
					:d="swags(44, ABOVE - 2, 2)"
					fill="none"
					stroke="#5a4632"
					stroke-width="1.2"
				/>
				<path
					v-for="(x, i) in garland"
					:key="x"
					:transform="`translate(${x} ${ABOVE + 1}) rotate(${i % 2 ? 35 : -35}) scale(0.5)`"
					:fill="trimColour(i)"
					d="M0-2c5 4 7.2 9 4.2 14-1.6 2.6-4.2 3.4-4.2 6 0-2.6-2.6-3.4-4.2-6C-7.2 7-5 2 0-2Z"
				/>
			</template>

			<!-- Space: stars twinkling along the dock. -->
			<template v-else-if="decor.trim === 'stars'">
				<path
					v-for="(x, i) in starRow"
					:key="x"
					class="decor__bulb"
					:transform="`translate(${x - 6} ${i % 2 ? 4 : 0}) scale(${i % 3 ? 0.42 : 0.55})`"
					d="M12 2c.8 5.2 4.8 9.2 10 10-5.2.8-9.2 4.8-10 10-.8-5.2-4.8-9.2-10-10 5.2-.8 9.2-4.8 10-10Z"
					:fill="trimColour(i)"
					:style="{ animationDelay: `${-(i % 6) * 0.45}s` }"
				/>
			</template>

			<!-- Fantasy: toadstools in the grass. -->
			<template v-else-if="decor.trim === 'toadstools'">
				<polygon
					v-for="(b, i) in blades"
					:key="b.x"
					:points="`${b.x},${ABOVE + 3} ${b.x + 3.5},${b.top + 2} ${b.x + 7},${ABOVE + 3}`"
					:fill="trimColour(2 + (i % 2))"
				/>
				<g v-for="(x, i) in toadstools" :key="`m${x}`">
					<rect
						:x="x - 2.5"
						:y="ABOVE - 2"
						width="5"
						height="6"
						:fill="trimColour(1)"
					/>
					<path
						:d="`M${x - 8} ${ABOVE - 1}Q${x} ${ABOVE - 14} ${x + 8} ${ABOVE - 1}Z`"
						:fill="trimColour(0)"
					/>
					<circle :cx="x - 3" :cy="ABOVE - 4" r="1.2" :fill="trimColour(1)" />
					<circle
						:cx="x + (i % 2 ? 3 : 2)"
						:cy="ABOVE - 5.5"
						r="1"
						:fill="trimColour(1)"
					/>
				</g>
			</template>

			<!-- Medieval: a castle wall's battlements, with a pennant now and then. -->
			<template v-else-if="decor.trim === 'battlements'">
				<rect
					x="0"
					:y="ABOVE - 1"
					:width="widthPx"
					:height="TRIM_PX - ABOVE + 1"
					:fill="trimColour(0)"
				/>
				<rect
					v-for="x in merlons"
					:key="x"
					:x="x"
					y="1"
					width="12"
					:height="ABOVE"
					:fill="trimColour(0)"
				/>
				<path
					:d="`M0 ${ABOVE + 5}H${widthPx}`"
					:stroke="trimColour(1)"
					stroke-width="1"
				/>
				<path
					v-for="(x, i) in merlons"
					:key="`j${x}`"
					:d="`M${x + (i % 2 ? 4 : 16)} ${ABOVE - 1}v6M${x + (i % 2 ? 14 : 8)} ${ABOVE + 5}v7`"
					:stroke="trimColour(1)"
					stroke-width="1"
				/>
			</template>

			<!-- Steampunk: cogs along a pipe, turning slowly, each against its neighbours. -->
			<template v-else-if="decor.trim === 'gears'">
				<rect
					x="0"
					:y="ABOVE"
					:width="widthPx"
					height="4"
					:fill="trimColour(1)"
				/>
				<g
					v-for="(x, i) in cogs"
					:key="x"
					:transform="`translate(${x} ${ABOVE + 2})`"
				>
					<g
						class="decor__cog"
						:class="{ 'decor__cog--back': i % 2 }"
						:style="{ animationDuration: `${i % 2 ? 24 : 32}s` }"
					>
						<circle
							:r="i % 2 ? 5.5 : 7.5"
							fill="none"
							:stroke="trimColour(i % 2 ? 2 : 0)"
							stroke-width="3"
							:stroke-dasharray="i % 2 ? '2.9 2.9' : '3.14 3.14'"
						/>
						<circle :r="i % 2 ? 4.5 : 6.5" :fill="trimColour(i % 2 ? 2 : 0)" />
						<circle r="1.8" :fill="trimColour(1)" />
					</g>
				</g>
			</template>

			<!-- Cyberpunk: two neon tubes with circuit nodes, glowing slowly. -->
			<template v-else>
				<g class="decor__neon">
					<path
						:d="neonTrace"
						fill="none"
						:stroke="trimColour(0)"
						stroke-width="6"
						opacity="0.25"
					/>
					<path
						:d="neonTrace"
						fill="none"
						:stroke="trimColour(0)"
						stroke-width="2"
					/>
				</g>
				<path
					:d="`M0 ${ABOVE + 6}H${widthPx}`"
					:stroke="trimColour(1)"
					stroke-width="1.5"
					opacity="0.8"
				/>
				<circle
					v-for="x in neonNodes"
					:key="x"
					:cx="x"
					:cy="ABOVE + 6"
					r="2.4"
					:fill="trimColour(1)"
				/>
			</template>
		</svg>
	</div>
</template>

<style scoped>
.decor {
	pointer-events: none;
}
/* Behind the layout: it comes first in the canvas, and the layout's bands paint over it. */
.decor__sky {
	position: absolute;
	inset-block-start: 0;
	inset-inline: 0;
	overflow: hidden;
}
.decor__shape {
	position: absolute;
	inset-block-start: 0;
	will-change: transform;
	animation-timing-function: linear;
	animation-iteration-count: infinite;
}
/* Flutter: there and back, easing at each end, like something light in still air. */
.decor__sway {
	display: block;
	will-change: transform;
	animation: sway ease-in-out infinite alternate;
}
@keyframes sway {
	from {
		transform: translateX(calc(var(--sway) * -1)) rotate(calc(var(--rock) * -1));
	}
	to {
		transform: translateX(var(--sway)) rotate(var(--rock));
	}
}
.decor__shape--fall {
	animation-name: fall;
}
.decor__shape--rise {
	animation-name: rise;
}
@keyframes fall {
	from {
		transform: translate3d(0, -48px, 0) rotate(var(--angle));
	}
	to {
		transform: translate3d(var(--drift), calc(var(--area) + 48px), 0)
			rotate(calc(var(--angle) + var(--spin)));
	}
}
@keyframes rise {
	from {
		transform: translate3d(0, calc(var(--area) + 48px), 0) rotate(var(--angle));
	}
	to {
		transform: translate3d(var(--drift), -48px, 0)
			rotate(calc(var(--angle) + var(--spin)));
	}
}
.decor__wings {
	transform-box: fill-box;
	transform-origin: center;
	animation: flutter 1.2s ease-in-out infinite alternate;
}
@keyframes flutter {
	to {
		transform: scaleX(0.55);
	}
}

/*
 * In the layout's margins, over the bands (which make no stacking context) but under every
 * overlay. Hidden in edit mode, where the margins hold the zone rail and height grips.
 */
.decor__frame {
	position: absolute;
	inset-block-start: 0;
	inset-inline-start: 0;
	z-index: 1;
	overflow: hidden;
}
/*
 * Over glance elements, so faint that they read through it; opened apps (LayoutCanvas
 * `.slot--app`, z-index 2) are over it.
 */
.decor__scenery {
	position: absolute;
	inset-block-start: 0;
	inset-inline-start: 0;
	z-index: 1;
	overflow: hidden;
	opacity: 0.28;
}
/* Above the dock (40), below dialogs (50). */
.decor__trim {
	position: absolute;
	inset-inline-start: 0;
	z-index: 41;
	overflow: hidden;
}
/* A slow glow, well under once a second (design 8 motion). */
.decor__bulb {
	animation: glow 2.4s ease-in-out infinite alternate;
}
@keyframes glow {
	to {
		opacity: 0.5;
	}
}
.decor__cog {
	transform-box: fill-box;
	transform-origin: center;
	animation: turn linear infinite;
}
.decor__cog--back {
	animation-direction: reverse;
}
@keyframes turn {
	to {
		transform: rotate(360deg);
	}
}
.decor__neon {
	animation: glow 3s ease-in-out infinite alternate;
}
.decor__waves {
	animation: swell 9s linear infinite;
}
@keyframes swell {
	to {
		transform: translateX(-60px);
	}
}

.decor--paused *,
.decor--paused .decor__shape {
	animation-play-state: paused;
}
.decor--still *,
.decor--still .decor__shape {
	animation: none;
}
.decor--still .decor__shape {
	transform: translate3d(0, calc(var(--y) * var(--area)), 0)
		rotate(var(--angle));
}
@media (prefers-reduced-motion: reduce) {
	.decor * {
		animation: none !important;
	}
	.decor__shape {
		transform: translate3d(0, calc(var(--y) * var(--area)), 0)
			rotate(var(--angle));
	}
}
</style>
