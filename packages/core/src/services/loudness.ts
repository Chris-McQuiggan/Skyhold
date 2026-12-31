/**
 * How loud the hub's sound plays now, for whatever plays it: each category's volume as a gain
 * (ADR-036), and less of it while a voice assistant listens or speaks (ADR-048). It is lowered at
 * once, so that people are heard, and comes back gently a moment after the assistant is done, so
 * that a question and its answer do not make it come and go. The administrator may have media go
 * silent meanwhile instead (`settings.core.assistantMedia`).
 *
 * State: `settings.loudness`, 0 to 1 for each category. The volumes that people set stay as they
 * are (`settings.audio`), and one that changes meanwhile takes effect at once.
 */
import type { Clock } from "../clock";
import type { StateTree } from "../state";
import {
	SOUND_CATEGORIES,
	volumeGain,
	type SoundCategory,
} from "./audio-output";

export type Loudness = Record<SoundCategory, number>;

/** What is left of each while lowered: −20 dB of media, and −12 dB of what must still be heard. */
const LOWERED: Readonly<Loudness> = {
	media: 0.1,
	alarms: 0.25,
	notifications: 0.25,
	// What it is lowered for.
	assistant: 1,
};
/** Lowering an alarm stops here, however low its own volume is: it is never lowered to silence. */
const AUDIBLE = 0.02;

/** The assistant may listen again at once: wait this long before it gets louder. */
const RAISE_AFTER_MS = 700;
/** From silence it begins here. */
const FROM = 0.1;
/** It gets louder in steps of 2.5 dB. */
const STEP_MS = 100;
const STEP = 10 ** (2.5 / 20);

export class LoudnessService {
	private lowered: readonly SoundCategory[] = [];
	/** What is left of each category just now. */
	private readonly left: Loudness = {
		media: 1,
		alarms: 1,
		notifications: 1,
		assistant: 1,
	};
	/** The satellite's own sound is not to be heard (`hush`). */
	private hushed = false;
	private timer: unknown = undefined;
	private readonly unsubscribe: () => void;

	constructor(
		private readonly state: StateTree,
		private readonly clock: Clock,
	) {
		this.unsubscribe = state.subscribe("settings.audio", () => this.publish());
	}

	/** Lower these categories, and bring back the others. */
	lower(categories: readonly SoundCategory[]): void {
		if (
			categories.length === this.lowered.length &&
			categories.every((c) => this.lowered.includes(c))
		)
			return;
		this.lowered = categories;
		const silent = this.state.get("settings.core")?.assistantMedia === "muted";
		for (const c of categories)
			this.left[c] = c === "media" && silent ? 0 : LOWERED[c];
		this.publish();
		this.schedule(RAISE_AFTER_MS);
	}

	/** Leave out the assistant's own sound, while what it rings for rings on the hub (ADR-048). */
	hush(hushed: boolean): void {
		if (hushed === this.hushed) return;
		this.hushed = hushed;
		this.publish();
	}

	dispose(): void {
		this.unsubscribe();
		this.clock.clearTimeout(this.timer);
	}

	private schedule(ms: number): void {
		this.clock.clearTimeout(this.timer);
		const rising = this.rising();
		this.timer = rising.length
			? this.clock.setTimeout(() => {
					for (const c of rising)
						this.left[c] = Math.min(1, Math.max(this.left[c], FROM) * STEP);
					this.publish();
					this.schedule(STEP_MS);
				}, ms)
			: undefined;
	}

	private rising(): SoundCategory[] {
		return SOUND_CATEGORIES.filter(
			(c) => this.left[c] < 1 && !this.lowered.includes(c),
		);
	}

	private publish(): void {
		const volumes = this.state.get("settings.audio")?.volumes;
		const loud = (c: SoundCategory) => {
			const full = volumeGain(volumes?.[c] ?? 100);
			const gain = full * this.left[c];
			return c === "media" || c === "assistant"
				? gain
				: Math.max(gain, Math.min(full, AUDIBLE));
		};
		const next: Loudness = {
			media: loud("media"),
			alarms: loud("alarms"),
			notifications: loud("notifications"),
			assistant: this.hushed ? 0 : loud("assistant"),
		};
		const now = this.state.get("settings.loudness") as Loudness | undefined;
		if (!now || SOUND_CATEGORIES.some((c) => now[c] !== next[c]))
			this.state.set("settings.loudness", next);
	}
}
