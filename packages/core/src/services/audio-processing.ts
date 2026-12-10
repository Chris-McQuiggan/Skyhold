/**
 * How the hub's own media sound is levelled before the output (`settings.core`
 * `audioProcessing`): the highest volume a cast sender may set, a boost, then a limiter so the
 * boost does not clip. It applies to audio
 * casts, the hub player, and the Media and Watch players; the timer, the doorbell and web apps are
 * not processed. The admin remote sets it (`settings.update` there); the panel only reads it.
 *
 * Music services normalise loudness well below full scale (Music Assistant aims at −14 LUFS), so
 * at the same output volume music plays far quieter than the timer's tone. The boost makes that
 * up; the limiter keeps the peaks it lifts from clipping. The renderer maps the limiter onto a
 * Web Audio `DynamicsCompressorNode`, whose own makeup gain lifts the ceiling slightly above the
 * threshold (about +1.7 dB at the defaults).
 */
import type { JsonSchema } from "../schema";

export interface AudioLimiter {
	enabled: boolean;
	/** Level above which the limiter acts, in dBFS. */
	thresholdDb: number;
	/** Width of the soft knee below the threshold, in dB; 0 is a hard knee. */
	kneeDb: number;
	/** Reduction above the threshold: 20 is a limiter, lower values compress. */
	ratio: number;
	/** How fast it acts on a peak, and lets go afterwards, in milliseconds. */
	attackMs: number;
	releaseMs: number;
}

export interface AudioProcessing {
	/**
	 * The highest volume (0–100) any cast sender may set, such as a phone or Music Assistant over
	 * DLNA; the core enforces it for every cast target (DLNA plugin D3).
	 */
	castMaxVolume: number;
	/** Boost before the limiter, in dB; 0 leaves the level as it is. */
	gainDb: number;
	limiter: AudioLimiter;
}

export const AUDIO_PROCESSING_LIMITS = {
	castMaxVolume: { min: 0, max: 100 },
	gainDb: { min: 0, max: 24 },
	thresholdDb: { min: -30, max: 0 },
	kneeDb: { min: 0, max: 40 },
	ratio: { min: 1, max: 20 },
	attackMs: { min: 0, max: 1000 },
	releaseMs: { min: 10, max: 1000 },
} as const;

/**
 * About where normalised music needs to be to match the timer at the same output volume, with
 * the peaks held just under full scale.
 */
export const DEFAULT_AUDIO_PROCESSING: AudioProcessing = {
	castMaxVolume: 80,
	gainDb: 9,
	limiter: {
		enabled: true,
		thresholdDb: -3,
		kneeDb: 0,
		ratio: 20,
		attackMs: 3,
		releaseMs: 250,
	},
};

const range = (key: keyof typeof AUDIO_PROCESSING_LIMITS): JsonSchema => ({
	type: "number",
	minimum: AUDIO_PROCESSING_LIMITS[key].min,
	maximum: AUDIO_PROCESSING_LIMITS[key].max,
});

export const AUDIO_PROCESSING_SCHEMA: JsonSchema = {
	type: "object",
	additionalProperties: false,
	required: ["castMaxVolume", "gainDb", "limiter"],
	properties: {
		castMaxVolume: { type: "integer", minimum: 0, maximum: 100 },
		gainDb: range("gainDb"),
		limiter: {
			type: "object",
			additionalProperties: false,
			required: [
				"enabled",
				"thresholdDb",
				"kneeDb",
				"ratio",
				"attackMs",
				"releaseMs",
			],
			properties: {
				enabled: { type: "boolean" },
				thresholdDb: range("thresholdDb"),
				kneeDb: range("kneeDb"),
				ratio: range("ratio"),
				attackMs: range("attackMs"),
				releaseMs: range("releaseMs"),
			},
		},
	},
};

/** A saved value made safe: each field in range, else its default. */
export function audioProcessingOf(raw: unknown): AudioProcessing {
	const r = (raw && typeof raw === "object" ? raw : {}) as Record<
		string,
		unknown
	>;
	const l = (
		r.limiter && typeof r.limiter === "object" ? r.limiter : {}
	) as Record<string, unknown>;
	const d = DEFAULT_AUDIO_PROCESSING;
	const num = (
		value: unknown,
		key: keyof typeof AUDIO_PROCESSING_LIMITS,
		fallback: number,
	) =>
		typeof value === "number" &&
		Number.isFinite(value) &&
		value >= AUDIO_PROCESSING_LIMITS[key].min &&
		value <= AUDIO_PROCESSING_LIMITS[key].max
			? value
			: fallback;
	return {
		castMaxVolume: Number.isInteger(r.castMaxVolume)
			? num(r.castMaxVolume, "castMaxVolume", d.castMaxVolume)
			: d.castMaxVolume,
		gainDb: num(r.gainDb, "gainDb", d.gainDb),
		limiter: {
			enabled: typeof l.enabled === "boolean" ? l.enabled : d.limiter.enabled,
			thresholdDb: num(l.thresholdDb, "thresholdDb", d.limiter.thresholdDb),
			kneeDb: num(l.kneeDb, "kneeDb", d.limiter.kneeDb),
			ratio: num(l.ratio, "ratio", d.limiter.ratio),
			attackMs: num(l.attackMs, "attackMs", d.limiter.attackMs),
			releaseMs: num(l.releaseMs, "releaseMs", d.limiter.releaseMs),
		},
	};
}
