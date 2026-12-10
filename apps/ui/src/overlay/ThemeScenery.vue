<script setup lang="ts">
/**
 * A special theme's still scenery (design 8 theming): one piece at each bottom corner, standing
 * on the dock's trim. Drawn inside ThemeDecor's scenery layer, which makes it faint, keeps it
 * under opened apps and lets every touch through. Each piece is drawn with its base at (0, 0),
 * growing upwards, and placed at a corner.
 */
import { computed } from "vue";
import type { Scenery } from "./themeDecor";

const props = defineProps<{
	scenery: Scenery;
	widthPx: number;
	/** Where the pieces stand: the top of the dock's trim. */
	groundY: number;
	dark: boolean;
}>();

/** Gap between a piece and the screen's edge. */
const EDGE = 12;
/** How wide each scene's right-hand piece is, to stand it in the right corner. */
const RIGHT_WIDTH: Record<Exclude<Scenery, "palms">, number> = {
	nativity: 230,
	snowman: 190,
	calvary: 215,
	blossom: 200,
	harvest: 200,
	launch: 210,
	enchanted: 180,
	castle: 200,
	workshop: 220,
	skyline: 220,
};
const left = computed(() => `translate(${EDGE} ${props.groundY})`);
const right = computed(() => {
	const scene = props.scenery;
	const width = scene === "palms" ? 0 : RIGHT_WIDTH[scene];
	return `translate(${props.widthPx - width - EDGE} ${props.groundY})`;
});

const BETHLEHEM =
	"M12 .5l1.4 7.6 4.3-3.8-2.9 5 6.2 2.7-6.2 1.6 2.4 4.6-4.1-3L12 23.8l-1.1-8.6-4.1 3 2.4-4.6L3 12l6.2-2.7-2.9-5 4.3 3.8Z";

const colour = computed(() => ({
	green: "#3f8a4f",
	pine: "#2f6a4f",
	trunk: props.dark ? "#8a6a48" : "#8a6440",
	gold: "#d4a72c",
	red: "#c8443a",
	blue: "#4a7fc0",
	cream: "#f3ead8",
	robeBlue: "#5578b0",
	robeBrown: "#8a6440",
	wood: "#6e4e32",
	snow: props.dark ? "#ffffff" : "#e9eff5",
	snowLine: props.dark ? "#cfdceb" : "#7f95ab",
	stone: "#8d8a84",
	stoneDark: "#55524d",
	hill: "#6a9a5f",
	pink: "#f2a9c0",
	blossom: "#f6c9d8",
	rust: "#a83c22",
	ochre: "#c8962e",
	burgundy: "#7a2e3a",
	olive: "#6b7d2a",
	wheat: "#d1a54a",
	planet: props.dark ? "#9fc0f0" : "#6a8fc8",
	roof: "#7a5aa8",
	crystal: "#8f6ad1",
	teal: "#3fa8a0",
	copper: "#b5893a",
	copperDark: "#8a6a3a",
	tower: props.dark ? "#5a5278" : "#3a3358",
	towerDark: props.dark ? "#4a4268" : "#2a2540",
	magenta: "#ff3fb4",
	cyan: "#2ee6e6",
}));

/** The tournament tent's stripes, narrowing from its hem to its eaves. */
const tentStripes = Array.from({ length: 4 }, (_, i) => {
	const k = i * 2 + 1;
	const bottom = (j: number) => 20 + j * 20;
	const top = (j: number) => 35 + j * 16.25;
	return `${bottom(k)},0 ${bottom(k + 1)},0 ${top(k + 1)},-120 ${top(k)},-120`;
});

type Block = readonly [x: number, height: number, width: number];
const LEFT_BLOCKS: readonly Block[] = [
	[0, 180, 58],
	[54, 262, 56],
	[106, 150, 50],
	[152, 222, 60],
];
const RIGHT_BLOCKS: readonly Block[] = [
	[0, 200, 70],
	[66, 285, 70],
	[132, 170, 88],
];
/** Some windows lit in each city block, the same on every start. */
function windows(blocks: readonly Block[]) {
	const lit: { x: number; y: number; c: "magenta" | "cyan" | "gold" }[] = [];
	blocks.forEach(([bx, h, w], b) => {
		for (let y = -h + 16; y < -14; y += 18)
			for (let x = bx + 9; x < bx + w - 12; x += 14) {
				const n = (((x * 7 + y * 13 + b * 31) % 11) + 11) % 11;
				if (n < 4)
					lit.push({
						x,
						y,
						c: n === 0 ? "magenta" : n === 1 ? "cyan" : "gold",
					});
			}
	});
	return lit;
}
const leftWindows = windows(LEFT_BLOCKS);
const rightWindows = windows(RIGHT_BLOCKS);

/** A palm tree standing at (x, y), `h` tall, its crown leaning `lean` px sideways. */
function palm(x: number, y: number, h: number, lean: number, frond: number) {
	const top = { x: x + lean, y: y - h };
	const w0 = Math.max(2, h * 0.045);
	const w1 = w0 * 0.55;
	const bend = { x: x + lean * 0.15, y: y - h * 0.5 };
	const trunk =
		`M${x - w0} ${y} Q${bend.x - w0} ${bend.y} ${top.x - w1} ${top.y} ` +
		`L${top.x + w1} ${top.y} Q${bend.x + w0} ${bend.y} ${x + w0} ${y} Z`;
	const count = Math.floor(h / (w0 * 2.4));
	// Rings up the trunk.
	const rings = Array.from({ length: count }, (_, i) => {
		const t = (i + 1) / (count + 1);
		const px = (1 - t) ** 2 * x + 2 * (1 - t) * t * bend.x + t ** 2 * top.x;
		const py = (1 - t) ** 2 * y + 2 * (1 - t) * t * bend.y + t ** 2 * top.y;
		const w = w0 + (w1 - w0) * t;
		return `M${px - w} ${py} q${w} ${w * 0.6} ${w * 2} 0`;
	}).join(" ");
	// Fronds fan out from the crown and droop at the tips.
	const fronds = [-172, -140, -105, -75, -40, -8].map((deg) => {
		const a = (deg * Math.PI) / 180;
		const droop = Math.abs(Math.cos(a)) * frond * 0.45;
		const tip = {
			x: top.x + Math.cos(a) * frond,
			y: top.y + Math.sin(a) * frond * 0.7 + droop,
		};
		const mid = {
			x: top.x + Math.cos(a) * frond * 0.55,
			y: top.y + Math.sin(a) * frond * 0.6 - frond * 0.08,
		};
		const n = { x: -Math.sin(a) * frond * 0.14, y: Math.cos(a) * frond * 0.14 };
		return (
			`M${top.x} ${top.y} Q${mid.x + n.x} ${mid.y + n.y} ${tip.x} ${tip.y} ` +
			`Q${mid.x - n.x} ${mid.y - n.y} ${top.x} ${top.y} Z`
		);
	});
	return { trunk, rings, fronds, top };
}
const palms = computed(() =>
	props.scenery === "palms"
		? [
				palm(70, props.groundY, 300, 46, 120),
				palm(props.widthPx - 60, props.groundY, 250, -40, 105),
			]
		: [],
);
const palmColours = computed(() =>
	props.dark
		? { trunk: "#5a4530", ring: "#3a2c1e", frond: "#2f6b48", nut: "#3a2c1e" }
		: { trunk: "#a07a4e", ring: "#7d5d3a", frond: "#3f8a4f", nut: "#6b4a2b" },
);

/** A tree of stacked tiers, `w` wide at its base: the Christmas tree and the snowy pine. */
function tiers(w: number, h: number) {
	const c = w / 2;
	const trunkH = h * 0.11;
	return [0, 1, 2].map((i) => {
		const base = -trunkH - i * h * 0.27;
		const half = c * (1 - i * 0.2);
		const tip = base - h * 0.42;
		return {
			body: `${c - half},${base} ${c + half},${base} ${c},${tip}`,
			// A cap of snow on the upper part of the tier.
			cap: `M${c - half * 0.45} ${base - h * 0.42 * 0.55} Q${c} ${base - h * 0.42 * 0.48} ${c + half * 0.45} ${base - h * 0.42 * 0.55} L${c} ${tip} Z`,
		};
	});
}
const xmasTree = computed(() => tiers(200, 270));
const snowPine = computed(() => tiers(190, 280));

/** Tulips: x, height, colour. */
const tulips = computed(() => [
	{ x: 30, h: 120, c: colour.value.pink },
	{ x: 62, h: 150, c: colour.value.gold },
	{ x: 95, h: 130, c: colour.value.red },
	{ x: 126, h: 160, c: "#b07cc6" },
	{ x: 158, h: 115, c: colour.value.pink },
]);

/** The wheat sheaf's stalks, fanning out above and below its band. */
const stalks = computed(() =>
	Array.from({ length: 13 }, (_, i) => {
		const k = i - 6;
		const top = { x: 100 + k * 9, y: -200 + Math.abs(k) * 7 };
		return {
			d: `M${100 + k * 4} 0 L${100 + k * 1.2} -70 L${top.x} ${top.y}`,
			ear: top,
			angle: k * 5,
		};
	}),
);
</script>

<template>
	<!-- Summer: palm trees on the beach. -->
	<template v-if="scenery === 'palms'">
		<g v-for="(p, i) in palms" :key="i">
			<path :d="p.trunk" :fill="palmColours.trunk" />
			<path
				:d="p.rings"
				fill="none"
				:stroke="palmColours.ring"
				stroke-width="1.2"
			/>
			<path
				v-for="(d, j) in p.fronds"
				:key="j"
				:d="d"
				:fill="palmColours.frond"
			/>
			<circle
				v-for="dx in [-1, 1]"
				:key="dx"
				:cx="p.top.x + dx * 7"
				:cy="p.top.y + 8"
				r="6"
				:fill="palmColours.nut"
			/>
		</g>
	</template>

	<!-- Christmas: a tree with the Star of Bethlehem, and the nativity under the star. -->
	<template v-else-if="scenery === 'nativity'">
		<g :transform="left" data-scene-piece="tree">
			<rect x="88" y="-30" width="24" height="30" :fill="colour.trunk" />
			<polygon
				v-for="(t, i) in xmasTree"
				:key="i"
				:points="t.body"
				:fill="colour.pine"
			/>
			<circle
				v-for="([x, y, c], i) in [
					[60, -55, 'red'],
					[140, -62, 'gold'],
					[100, -100, 'blue'],
					[68, -128, 'gold'],
					[132, -140, 'red'],
					[100, -185, 'blue'],
				] as const"
				:key="i"
				:cx="x"
				:cy="y"
				r="7"
				:fill="colour[c]"
			/>
			<path
				:d="BETHLEHEM"
				transform="translate(82 -292) scale(1.5)"
				:fill="colour.gold"
			/>
		</g>
		<g :transform="right" data-scene-piece="stable">
			<path
				:d="BETHLEHEM"
				transform="translate(96 -268) scale(1.6)"
				:fill="colour.gold"
			/>
			<path d="M115 -225 L115 -205" :stroke="colour.gold" stroke-width="2" />
			<polygon points="-10,-150 240,-150 115,-205" :fill="colour.wood" />
			<rect x="10" y="-150" width="12" height="150" :fill="colour.wood" />
			<rect x="208" y="-150" width="12" height="150" :fill="colour.wood" />
			<!-- Mary, kneeling. -->
			<circle cx="64" cy="-82" r="11" :fill="colour.cream" />
			<path d="M40 0 L50 -70 Q64 -80 78 -70 L86 0 Z" :fill="colour.robeBlue" />
			<!-- Joseph, with his staff. -->
			<path d="M196 0 L200 -140" :stroke="colour.wood" stroke-width="4" />
			<circle cx="172" cy="-118" r="11" :fill="colour.cream" />
			<path
				d="M152 0 L158 -102 Q172 -112 186 -102 L192 0 Z"
				:fill="colour.robeBrown"
			/>
			<!-- The manger and the child, with a halo. -->
			<polygon points="88,-38 142,-38 134,0 96,0" :fill="colour.wood" />
			<ellipse cx="115" cy="-44" rx="20" ry="8" :fill="colour.cream" />
			<circle
				cx="101"
				cy="-50"
				r="9"
				fill="none"
				:stroke="colour.gold"
				stroke-width="2.5"
			/>
		</g>
	</template>

	<!-- Winter: a snowman and a snowy pine. -->
	<template v-else-if="scenery === 'snowman'">
		<g :transform="left" data-scene-piece="snowman">
			<g :fill="colour.snow" :stroke="colour.snowLine" stroke-width="3">
				<circle cx="75" cy="-55" r="55" />
				<circle cx="75" cy="-140" r="40" />
				<circle cx="75" cy="-205" r="28" />
			</g>
			<rect x="50" y="-238" width="50" height="10" :fill="colour.stoneDark" />
			<rect x="58" y="-278" width="34" height="42" :fill="colour.stoneDark" />
			<rect x="58" y="-250" width="34" height="6" :fill="colour.red" />
			<circle cx="66" cy="-210" r="3.5" :fill="colour.stoneDark" />
			<circle cx="84" cy="-210" r="3.5" :fill="colour.stoneDark" />
			<polygon points="75,-200 75,-193 100,-197" :fill="colour.ochre" />
			<path
				d="M50 -175 Q75 -165 100 -175 L100 -165 Q75 -155 50 -165 Z M88 -168 L96 -130 L84 -130 Z"
				:fill="colour.red"
			/>
			<circle
				v-for="y in [-150, -132, -114]"
				:key="y"
				cx="75"
				:cy="y"
				r="4"
				:fill="colour.stoneDark"
			/>
			<path
				d="M37 -145 L0 -175 M12 -165 L6 -182 M113 -145 L150 -178 M138 -168 L146 -184"
				:stroke="colour.wood"
				stroke-width="4"
				stroke-linecap="round"
			/>
		</g>
		<g :transform="right" data-scene-piece="pine">
			<rect x="83" y="-32" width="24" height="32" :fill="colour.trunk" />
			<template v-for="(t, i) in snowPine" :key="i">
				<polygon :points="t.body" :fill="colour.pine" />
				<path
					:d="t.cap"
					:fill="colour.snow"
					:stroke="colour.snowLine"
					stroke-width="2"
				/>
			</template>
		</g>
	</template>

	<!-- Easter: three crosses on a hill, and the empty tomb with its stone rolled away. -->
	<template v-else-if="scenery === 'calvary'">
		<g :transform="left" data-scene-piece="crosses">
			<path d="M0 0 Q130 -150 260 0 Z" :fill="colour.hill" />
			<g :fill="colour.wood">
				<rect x="124" y="-235" width="12" height="150" />
				<rect x="98" y="-205" width="64" height="11" />
				<rect x="56" y="-150" width="9" height="105" />
				<rect x="40" y="-128" width="41" height="8" />
				<rect x="195" y="-150" width="9" height="105" />
				<rect x="179" y="-128" width="41" height="8" />
			</g>
		</g>
		<g :transform="right" data-scene-piece="tomb">
			<path
				d="M0 0 L0 -110 Q15 -185 105 -190 Q200 -185 215 -110 L215 0 Z"
				:fill="colour.stone"
			/>
			<path
				d="M62 0 L62 -78 Q97 -122 132 -78 L132 0 Z"
				:fill="colour.stoneDark"
			/>
			<!-- Light from the empty tomb. -->
			<path
				d="M97 -40 L60 -120 M97 -40 L97 -140 M97 -40 L134 -120"
				:stroke="colour.gold"
				stroke-width="3"
				stroke-linecap="round"
			/>
			<circle
				cx="190"
				cy="-46"
				r="46"
				:fill="colour.stone"
				:stroke="colour.stoneDark"
				stroke-width="4"
			/>
		</g>
	</template>

	<!-- Spring: tulips and a blossom tree. -->
	<template v-else-if="scenery === 'blossom'">
		<g :transform="left" data-scene-piece="tulips">
			<g v-for="t in tulips" :key="t.x">
				<path
					:d="`M${t.x} 0 Q${t.x - 4} ${-t.h / 2} ${t.x} ${-t.h}`"
					fill="none"
					:stroke="colour.green"
					stroke-width="4"
				/>
				<path
					:d="`M${t.x} -10 Q${t.x - 30} ${-t.h * 0.35} ${t.x - 6} ${-t.h * 0.6} Q${t.x - 8} ${-t.h * 0.3} ${t.x} -10 Z`"
					:fill="colour.green"
				/>
				<path
					:transform="`translate(${t.x} ${-t.h})`"
					d="M-13 0C-15-20-10-30-6-34L0-24 6-34C10-30 15-20 13 0Q0 9-13 0Z"
					:fill="t.c"
				/>
			</g>
		</g>
		<g :transform="right" data-scene-piece="blossom-tree">
			<path
				d="M95 0 L107 0 L109 -90 L142 -150 L133 -156 L104 -108 L101 -165 L92 -165 L94 -108 L62 -152 L54 -145 L90 -88 Z"
				:fill="colour.trunk"
			/>
			<circle
				v-for="([x, y, r], i) in [
					[62, -170, 42],
					[112, -205, 55],
					[158, -165, 44],
					[100, -150, 38],
					[38, -138, 28],
					[175, -120, 26],
				] as const"
				:key="i"
				:cx="x"
				:cy="y"
				:r="r"
				:fill="colour.blossom"
			/>
			<circle
				v-for="([x, y], i) in [
					[50, -175],
					[90, -215],
					[130, -230],
					[150, -180],
					[110, -165],
					[70, -140],
					[175, -135],
				] as const"
				:key="`b${i}`"
				:cx="x"
				:cy="y"
				r="5"
				:fill="colour.pink"
			/>
		</g>
	</template>

	<!-- Autumn: a tree turning, and a harvest sheaf. -->
	<template v-else-if="scenery === 'harvest'">
		<g :transform="left" data-scene-piece="autumn-tree">
			<path
				d="M95 0 L109 0 L111 -95 L146 -150 L136 -156 L106 -112 L103 -170 L93 -170 L95 -112 L60 -155 L52 -148 L90 -92 Z"
				:fill="colour.trunk"
			/>
			<circle
				v-for="([x, y, r, c], i) in [
					[60, -175, 44, 'rust'],
					[112, -210, 56, 'ochre'],
					[160, -168, 44, 'burgundy'],
					[100, -155, 40, 'olive'],
					[36, -140, 28, 'ochre'],
					[178, -122, 26, 'rust'],
				] as const"
				:key="i"
				:cx="x"
				:cy="y"
				:r="r"
				:fill="colour[c]"
			/>
			<!-- Fallen leaves. -->
			<ellipse
				v-for="([x, c], i) in [
					[20, 'rust'],
					[150, 'ochre'],
					[185, 'burgundy'],
				] as const"
				:key="`l${i}`"
				:cx="x"
				cy="-4"
				rx="9"
				ry="4"
				:fill="colour[c]"
			/>
		</g>
		<g :transform="right" data-scene-piece="sheaf">
			<path
				v-for="(s, i) in stalks"
				:key="i"
				:d="s.d"
				fill="none"
				:stroke="colour.wheat"
				stroke-width="3"
			/>
			<ellipse
				v-for="(s, i) in stalks"
				:key="`e${i}`"
				:cx="s.ear.x"
				:cy="s.ear.y - 12"
				rx="5"
				ry="15"
				:transform="`rotate(${s.angle} ${s.ear.x} ${s.ear.y})`"
				:fill="colour.ochre"
			/>
			<rect x="82" y="-78" width="36" height="12" :fill="colour.wood" />
		</g>
	</template>

	<!-- Space: a rocket on its launch pad, and a ringed planet with its moon. -->
	<template v-else-if="scenery === 'launch'">
		<g :transform="left" data-scene-piece="rocket">
			<rect x="150" y="-250" width="14" height="210" :fill="colour.stone" />
			<path
				d="M150 -230 L164 -200 L150 -170 L164 -140 L150 -110 L164 -80 L150 -50"
				fill="none"
				:stroke="colour.stoneDark"
				stroke-width="3"
			/>
			<rect x="110" y="-205" width="40" height="5" :fill="colour.stone" />
			<rect x="110" y="-125" width="40" height="5" :fill="colour.stone" />
			<path
				d="M70 -90 L42 -40 L70 -50 Z M110 -90 L138 -40 L110 -50 Z"
				:fill="colour.red"
			/>
			<path
				d="M70 -40 L70 -190 Q70 -238 90 -265 Q110 -238 110 -190 L110 -40 Z"
				:fill="colour.cream"
			/>
			<path
				d="M73 -215 Q78 -246 90 -265 Q102 -246 107 -215 Z"
				:fill="colour.red"
			/>
			<circle
				cx="90"
				cy="-170"
				r="11"
				:fill="colour.planet"
				:stroke="colour.stoneDark"
				stroke-width="3"
			/>
			<rect x="20" y="-40" width="160" height="12" :fill="colour.stoneDark" />
			<rect x="32" y="-28" width="10" height="28" :fill="colour.stoneDark" />
			<rect x="158" y="-28" width="10" height="28" :fill="colour.stoneDark" />
		</g>
		<g :transform="right" data-scene-piece="planet">
			<ellipse
				cx="110"
				cy="-180"
				rx="100"
				ry="20"
				transform="rotate(-15 110 -180)"
				fill="none"
				:stroke="colour.gold"
				stroke-width="8"
			/>
			<circle cx="110" cy="-180" r="62" :fill="colour.planet" />
			<path
				d="M52 -200 Q110 -188 168 -200 M50 -168 Q110 -156 170 -168"
				fill="none"
				:stroke="colour.cream"
				stroke-width="6"
				opacity="0.5"
			/>
			<!-- The front of the ring, over the planet. -->
			<path
				d="M10 -180 A100 20 0 0 0 210 -180"
				transform="rotate(-15 110 -180)"
				fill="none"
				:stroke="colour.gold"
				stroke-width="8"
			/>
			<circle cx="40" cy="-50" r="18" :fill="colour.stone" />
			<circle cx="34" cy="-55" r="4" :fill="colour.stoneDark" />
			<circle cx="46" cy="-44" r="3" :fill="colour.stoneDark" />
		</g>
	</template>

	<!-- Fantasy: a wizard's tower with a lit window, and a cluster of crystals. -->
	<template v-else-if="scenery === 'enchanted'">
		<g :transform="left" data-scene-piece="tower">
			<rect x="60" y="-225" width="72" height="225" :fill="colour.stone" />
			<path
				d="M60 -180 H132 M60 -120 H132 M60 -60 H132 M84 -225 V-180 M108 -180 V-120 M84 -120 V-60 M108 -60 V0"
				:stroke="colour.stoneDark"
				stroke-width="2"
			/>
			<polygon points="44,-225 148,-225 96,-318" :fill="colour.roof" />
			<path d="M96 -318 V-342" :stroke="colour.wood" stroke-width="3" />
			<polygon points="96,-342 122,-335 96,-328" :fill="colour.gold" />
			<path d="M84 -140 V-165 Q96 -182 108 -165 V-140 Z" :fill="colour.gold" />
			<path d="M80 0 V-40 Q96 -62 112 -40 V0 Z" :fill="colour.stoneDark" />
			<!-- A toadstool at its foot. -->
			<rect x="160" y="-30" width="12" height="30" :fill="colour.cream" />
			<path d="M142 -28 Q166 -70 190 -28 Z" :fill="colour.red" />
			<circle cx="156" cy="-38" r="4" :fill="colour.cream" />
			<circle cx="174" cy="-44" r="3.5" :fill="colour.cream" />
		</g>
		<g :transform="right" data-scene-piece="crystals">
			<ellipse cx="90" cy="-4" rx="88" ry="12" :fill="colour.stoneDark" />
			<polygon
				points="78,0 78,-150 96,-195 114,-150 114,0"
				:fill="colour.crystal"
			/>
			<polygon points="96,-195 114,-150 114,0 96,0" :fill="colour.roof" />
			<polygon points="30,0 22,-95 42,-130 60,-100 62,0" :fill="colour.teal" />
			<polygon
				points="122,0 132,-108 154,-138 166,-100 150,0"
				:fill="colour.teal"
			/>
			<polygon points="58,0 54,-60 66,-78 76,-60 76,0" :fill="colour.crystal" />
			<polygon
				points="150,0 158,-50 170,-62 178,-46 170,0"
				:fill="colour.crystal"
			/>
		</g>
	</template>

	<!-- Medieval: a castle with its gate and pennants, and a striped tournament tent. -->
	<template v-else-if="scenery === 'castle'">
		<g :transform="left" data-scene-piece="castle">
			<rect x="40" y="-165" width="160" height="165" :fill="colour.stone" />
			<rect
				v-for="x in [72, 104, 136]"
				:key="`w${x}`"
				:x="x"
				y="-182"
				width="18"
				height="18"
				:fill="colour.stone"
			/>
			<g v-for="x in [8, 176]" :key="x">
				<rect :x="x" y="-230" width="56" height="230" :fill="colour.stone" />
				<rect
					v-for="dx in [0, 20, 40]"
					:key="dx"
					:x="x + dx"
					y="-246"
					width="16"
					height="18"
					:fill="colour.stone"
				/>
				<rect
					:x="x + 24"
					y="-200"
					width="8"
					height="26"
					:fill="colour.stoneDark"
				/>
				<path
					:d="`M${x + 28} -246 V-290`"
					:stroke="colour.wood"
					stroke-width="3"
				/>
				<polygon
					:points="`${x + 28},-290 ${x + 62},-281 ${x + 28},-272`"
					:fill="colour.burgundy"
				/>
			</g>
			<path d="M92 0 V-62 Q120 -100 148 -62 V0 Z" :fill="colour.stoneDark" />
			<path
				d="M102 -72 V0 M114 -82 V0 M126 -82 V0 M138 -72 V0 M92 -40 H148 M92 -20 H148"
				:stroke="colour.wood"
				stroke-width="3"
			/>
		</g>
		<g :transform="right" data-scene-piece="tent">
			<polygon points="20,0 180,0 165,-120 35,-120" :fill="colour.cream" />
			<polygon
				v-for="(p, i) in tentStripes"
				:key="i"
				:points="p"
				:fill="colour.red"
			/>
			<polygon points="22,-120 178,-120 100,-200" :fill="colour.red" />
			<path
				d="M22 -120 q9.75 14 19.5 0 q9.75 14 19.5 0 q9.75 14 19.5 0 q9.75 14 19.5 0 q9.75 14 19.5 0 q9.75 14 19.5 0 q9.75 14 19.5 0 q9.75 14 19.5 0 Z"
				:fill="colour.gold"
			/>
			<path d="M85 0 L100 -70 L115 0 Z" :fill="colour.stoneDark" />
			<path d="M100 -200 V-232" :stroke="colour.wood" stroke-width="3" />
			<polygon points="100,-232 128,-224 100,-216" :fill="colour.blue" />
		</g>
	</template>

	<!-- Steampunk: a boiler with its gauge and pipes, and an airship. -->
	<template v-else-if="scenery === 'workshop'">
		<g :transform="left" data-scene-piece="boiler">
			<rect x="58" y="-262" width="24" height="100" :fill="colour.stoneDark" />
			<rect x="52" y="-272" width="36" height="12" :fill="colour.stoneDark" />
			<path
				d="M150 -60 H182 V-205 H150"
				fill="none"
				:stroke="colour.copperDark"
				stroke-width="10"
			/>
			<circle
				cx="182"
				cy="-140"
				r="13"
				fill="none"
				:stroke="colour.red"
				stroke-width="4"
			/>
			<rect
				x="40"
				y="-175"
				width="112"
				height="175"
				rx="30"
				:fill="colour.copper"
			/>
			<path
				d="M40 -135 H152 M40 -40 H152"
				:stroke="colour.copperDark"
				stroke-width="5"
			/>
			<circle
				v-for="x in [52, 72, 92, 112, 132]"
				:key="x"
				:cx="x"
				cy="-135"
				r="2.5"
				:fill="colour.wood"
			/>
			<circle
				cx="96"
				cy="-88"
				r="24"
				:fill="colour.cream"
				:stroke="colour.wood"
				stroke-width="4"
			/>
			<path
				d="M96 -88 L110 -100"
				:stroke="colour.red"
				stroke-width="3"
				stroke-linecap="round"
			/>
			<rect x="30" y="-12" width="132" height="12" :fill="colour.wood" />
		</g>
		<g :transform="right" data-scene-piece="airship">
			<path d="M20 -250 L-4 -272 L-4 -210 Z" :fill="colour.copperDark" />
			<ellipse cx="110" cy="-240" rx="100" ry="38" :fill="colour.copper" />
			<path
				d="M14 -240 H206 M30 -262 Q110 -274 190 -262 M30 -218 Q110 -206 190 -218"
				fill="none"
				:stroke="colour.copperDark"
				stroke-width="3"
			/>
			<path
				d="M80 -204 L88 -172 M140 -204 L132 -172"
				:stroke="colour.wood"
				stroke-width="2"
			/>
			<rect x="78" y="-174" width="64" height="22" rx="4" :fill="colour.wood" />
			<circle
				v-for="x in [92, 110, 128]"
				:key="x"
				:cx="x"
				cy="-163"
				r="4"
				:fill="colour.gold"
			/>
			<ellipse cx="146" cy="-163" rx="3" ry="12" :fill="colour.stoneDark" />
		</g>
	</template>

	<!-- Cyberpunk: city blocks with lit windows, antennas and a neon sign. -->
	<template v-else-if="scenery === 'skyline'">
		<g :transform="left" data-scene-piece="city">
			<rect
				v-for="([x, h, w], i) in LEFT_BLOCKS"
				:key="i"
				:x="x"
				:y="-h"
				:width="w"
				:height="h"
				:fill="i % 2 ? colour.tower : colour.towerDark"
			/>
			<rect
				v-for="(w, i) in leftWindows"
				:key="`w${i}`"
				:x="w.x"
				:y="w.y"
				width="7"
				height="9"
				:fill="colour[w.c]"
			/>
			<path d="M82 -262 V-310" :stroke="colour.stone" stroke-width="3" />
			<circle cx="82" cy="-312" r="4" :fill="colour.red" />
		</g>
		<g :transform="right" data-scene-piece="neon-city">
			<rect
				v-for="([x, h, w], i) in RIGHT_BLOCKS"
				:key="i"
				:x="x"
				:y="-h"
				:width="w"
				:height="h"
				:fill="i % 2 ? colour.towerDark : colour.tower"
			/>
			<rect
				v-for="(w, i) in rightWindows"
				:key="`w${i}`"
				:x="w.x"
				:y="w.y"
				width="7"
				height="9"
				:fill="colour[w.c]"
			/>
			<!-- A vertical neon sign, and a bar of light along a roof. -->
			<rect
				x="44"
				y="-170"
				width="18"
				height="90"
				rx="3"
				fill="none"
				:stroke="colour.magenta"
				stroke-width="4"
			/>
			<circle
				v-for="y in [-155, -135, -115, -95]"
				:key="y"
				cx="53"
				:cy="y"
				r="4"
				:fill="colour.magenta"
			/>
			<path d="M132 -176 H220" :stroke="colour.cyan" stroke-width="5" />
			<path
				d="M101 -285 V-330 M91 -312 H111"
				:stroke="colour.stone"
				stroke-width="3"
			/>
			<circle cx="101" cy="-332" r="4" :fill="colour.red" />
		</g>
	</template>
</template>
