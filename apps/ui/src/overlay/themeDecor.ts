/**
 * What each special theme adds beyond its colours (design 8 theming): a trim along the top of the
 * dock and a few shapes drifting behind the layout. Drawn in `ThemeDecor.vue`.
 */
import type { SpecialThemeId } from "@skyhold/core";

export type Trim =
	| "lights"
	| "snow"
	| "bunting"
	| "grass"
	| "waves"
	| "leaves"
	| "stars"
	| "toadstools"
	| "battlements"
	| "gears"
	| "neon";
export type Shape =
	| "snowflake"
	| "star"
	/** The Star of Bethlehem: eight points, the lowest longest. */
	| "bethlehem"
	| "angel"
	| "cross"
	| "dove"
	| "petal"
	| "egg"
	| "butterfly"
	| "bubble"
	| "leaf"
	| "sparkle"
	| "planet"
	| "rocket"
	| "wisp"
	| "fleur"
	| "feather"
	| "shield"
	| "steam"
	| "gear"
	| "pixel"
	| "circuit";
/** Still scenery, one piece at each bottom corner (ThemeScenery.vue). */
export type Scenery =
	| "nativity"
	| "snowman"
	| "calvary"
	| "blossom"
	| "palms"
	| "harvest"
	| "launch"
	| "enchanted"
	| "castle"
	| "workshop"
	| "skyline";
/** Special occasions also frame the screen, in the layout's top and side margins. */
export type Frame = "lights" | "vine";

export interface ThemeDecor {
	trim: Trim;
	frame?: Frame;
	/**
	 * Still scenery, faint over the bottom corners: over glance elements, behind opened apps, and
	 * never taking a touch.
	 */
	scenery: Scenery;
	/** Used in turn, with the colours. */
	shapes: Shape[];
	/** Falling from the top, or rising from the dock. */
	motion: "fall" | "rise";
	/** How many shapes drift at once: few, for the Pi's GPU (design 8). */
	count: number;
	/** Trim colours, used in turn. */
	trimColours: string[];
	/** Shape colours on the light and the dark theme, used in turn. */
	colours: { light: string[]; dark: string[] };
	/** A shape's own colours, over the turn: a white dove, a gold cross. */
	shapeColours?: Partial<Record<Shape, { light: string; dark: string }>>;
}

export const THEME_DECOR: Record<SpecialThemeId, ThemeDecor> = {
	christmas: {
		scenery: "nativity",
		trim: "lights",
		frame: "lights",
		// Christmas: the Star of Bethlehem and angels among the snow.
		shapes: [
			"snowflake",
			"bethlehem",
			"snowflake",
			"angel",
			"snowflake",
			"star",
		],
		motion: "fall",
		count: 24,
		trimColours: ["#e0453a", "#f2c14e", "#4caf6a", "#5aa0e6"],
		colours: {
			light: ["#a3b3c2", "#b8c4d0"],
			dark: ["#ffffff", "#dfe8f0"],
		},
		shapeColours: {
			bethlehem: { light: "#c9971f", dark: "#f6d36b" },
			star: { light: "#d4a72c", dark: "#f2c14e" },
			angel: { light: "#b59a5a", dark: "#f6ecd0" },
		},
	},
	winter: {
		scenery: "snowman",
		trim: "snow",
		shapes: ["snowflake"],
		motion: "fall",
		count: 14,
		trimColours: ["#f7fafc", "#d8e4ee"],
		colours: { light: ["#8ea4ba", "#a9bccd"], dark: ["#ffffff", "#cfdceb"] },
	},
	easter: {
		scenery: "calvary",
		trim: "bunting",
		frame: "vine",
		// Easter: the cross and the dove among spring petals and eggs.
		shapes: ["petal", "egg", "cross", "petal", "dove", "egg"],
		motion: "fall",
		count: 22,
		trimColours: ["#f4c9d6", "#f6e08f", "#c9b3e6", "#b6e0c8", "#a9d0f0"],
		// Not a multiple of the shapes, so the eggs come in every colour.
		colours: {
			light: ["#d9a7e0", "#f0cf5a", "#f2a9c0", "#8fc4e8"],
			dark: ["#e6c8f0", "#f6e08f", "#f4c9d6", "#b4dcf5"],
		},
		shapeColours: {
			cross: { light: "#b08a3a", dark: "#f2d27a" },
			dove: { light: "#8e9bb0", dark: "#ffffff" },
		},
	},
	spring: {
		scenery: "blossom",
		trim: "grass",
		shapes: ["butterfly"],
		motion: "rise",
		count: 8,
		trimColours: ["#6fae4f", "#8cc66a", "#ffffff", "#f6d34a"],
		colours: {
			light: ["#e58fb0", "#f0b84a", "#8fb6e8"],
			dark: ["#f2b5c8", "#f6d34a", "#a9cdf5"],
		},
	},
	summer: {
		trim: "waves",
		scenery: "palms",
		shapes: ["bubble"],
		motion: "rise",
		count: 12,
		trimColours: ["#5cc6c9", "#bfeee9"],
		colours: { light: ["#4ea7b0", "#7cc3c8"], dark: ["#8fd6da", "#c9f0ee"] },
	},
	autumn: {
		scenery: "harvest",
		trim: "leaves",
		shapes: ["leaf"],
		motion: "fall",
		count: 12,
		// Rust, ochre, burgundy and olive: no plain orange, which marks timers (design 8).
		trimColours: ["#a83c22", "#c8962e", "#7a2e3a", "#6b7d2a"],
		colours: {
			light: ["#a83c22", "#c8962e", "#7a2e3a", "#6b7d2a"],
			dark: ["#d0603e", "#e0b04a", "#b04a5a", "#93a843"],
		},
	},
	space: {
		scenery: "launch",
		trim: "stars",
		// Rockets and planets rise past twinkling stars.
		shapes: ["sparkle", "planet", "sparkle", "rocket", "star"],
		motion: "rise",
		count: 14,
		trimColours: ["#f6e7a1", "#cfd8ff", "#ffffff"],
		colours: {
			light: ["#7c86c4", "#9b7cc4", "#c49b3f"],
			dark: ["#cfd8ff", "#d9c2ff", "#f6e7a1"],
		},
		shapeColours: {
			rocket: { light: "#c8443a", dark: "#ff8a7a" },
			planet: { light: "#6a8fc8", dark: "#9fc0f0" },
		},
	},
	fantasy: {
		scenery: "enchanted",
		trim: "toadstools",
		// Magic drifts upwards: sparkles, glowing wisps and butterflies.
		shapes: ["sparkle", "wisp", "butterfly", "wisp"],
		motion: "rise",
		count: 14,
		trimColours: ["#c8443a", "#f6f1e7", "#6fae4f", "#8cc66a"],
		colours: {
			light: ["#a66ad1", "#3fa8a0", "#d16aa8"],
			dark: ["#d9a8ff", "#8ff0e4", "#ffb0dc"],
		},
	},
	medieval: {
		scenery: "castle",
		trim: "battlements",
		shapes: ["fleur", "feather", "shield", "feather"],
		motion: "fall",
		count: 12,
		trimColours: ["#8d8577", "#6e665a"],
		colours: {
			light: ["#b08a3a", "#8a7a66", "#7a2e3a"],
			dark: ["#e0b860", "#cfc4b0", "#c46a78"],
		},
		shapeColours: {
			shield: { light: "#3f5f9a", dark: "#8fb0e8" },
		},
	},
	steampunk: {
		scenery: "workshop",
		trim: "gears",
		// Steam rises with the odd cog.
		shapes: ["steam", "gear", "steam"],
		motion: "rise",
		count: 12,
		trimColours: ["#b5893a", "#8a6a3a", "#c9a45a"],
		colours: {
			light: ["#a89f94", "#b08a3a"],
			dark: ["#e6e0d6", "#d4a952"],
		},
		shapeColours: {
			gear: { light: "#a8782e", dark: "#d4a952" },
		},
	},
	cyberpunk: {
		scenery: "skyline",
		trim: "neon",
		shapes: ["pixel", "circuit", "pixel"],
		motion: "fall",
		count: 16,
		trimColours: ["#ff3fb4", "#2ee6e6"],
		colours: {
			light: ["#c2188a", "#0a9fa8", "#7a3fd1"],
			dark: ["#ff3fb4", "#2ee6e6", "#b78cff"],
		},
	},
};

export interface Particle {
	/** Across the canvas, 0 to 1. */
	x: number;
	/** Where it rests when nothing moves (reduced motion), 0 to 1 down the area. */
	y: number;
	sizePx: number;
	/** Seconds for one pass. */
	durationS: number;
	/** Negative, so the area is already populated when the look starts. */
	delayS: number;
	/** Sideways drift over one pass, in px. */
	driftPx: number;
	/** Turns over one pass, in degrees. */
	spinDeg: number;
	/** Resting angle, in degrees. */
	angleDeg: number;
	opacity: number;
	colour: number;
	shape: Shape;
	/** Flutter: how far it sways each way, in px. */
	swayPx: number;
	/** Flutter: how far it rocks each way, in degrees. */
	rockDeg: number;
	/** Flutter: seconds for one sway there and back. */
	swayS: number;
}

/** How much each shape rocks as it sways: bubbles hold their shape, petals and leaves tumble. */
const ROCK: Record<Shape, number> = {
	snowflake: 25,
	star: 20,
	bethlehem: 12,
	angel: 10,
	cross: 10,
	dove: 14,
	petal: 40,
	egg: 18,
	butterfly: 18,
	bubble: 0,
	leaf: 45,
	sparkle: 30,
	planet: 8,
	rocket: 6,
	wisp: 0,
	fleur: 15,
	feather: 50,
	shield: 12,
	steam: 0,
	gear: 40,
	pixel: 0,
	circuit: 0,
};

/** Shapes that keep upright as they drift: a rocket flies nose first, steam and light rise. */
const UPRIGHT = new Set<Shape>(["rocket", "steam", "wisp", "pixel", "circuit"]);

/** A fixed scatter for a look, so it is the same on every start and in tests. */
export function particles(decor: ThemeDecor, seed: number): Particle[] {
	let state = seed >>> 0 || 1;
	const random = () => {
		// mulberry32
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	return Array.from({ length: decor.count }, (_, i) => {
		const shape = decor.shapes[i % decor.shapes.length]!;
		// Bigger is nearer, so faster: from about a minute for the smallest to 20 s for the largest.
		const near = random();
		const sizePx = Math.round(14 + near * 24);
		const durationS = Math.round(60 - near * 38 + (random() - 0.5) * 8);
		return {
			// Spread evenly across, with a little jitter, so none bunch up.
			x: (i + 0.15 + random() * 0.7) / decor.count,
			y: random(),
			sizePx,
			durationS,
			delayS: -Math.round(random() * durationS),
			driftPx: Math.round((random() - 0.5) * 160),
			spinDeg:
				shape === "bubble" || UPRIGHT.has(shape)
					? 0
					: Math.round((random() - 0.5) * 360),
			angleDeg: UPRIGHT.has(shape) ? 0 : Math.round(random() * 360),
			// Nearer is a little clearer.
			opacity: 0.35 + near * 0.3 + random() * 0.1,
			colour: i,
			shape,
			swayPx: Math.round(8 + random() * (shape === "butterfly" ? 40 : 22)),
			rockDeg: Math.round(ROCK[shape] * (0.6 + random() * 0.4)),
			swayS: Math.round((3 + random() * 4) * 10) / 10,
		};
	});
}
