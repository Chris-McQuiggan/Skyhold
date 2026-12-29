/**
 * What the voice assistant does where the panel is (ADR-047), for the panel to show and for the
 * hub to make way for.
 *
 * State: `presence.assistant`, or null without one. Who answers and what they do come from the
 * capability `assistant.presence`. A state that lasts too long is taken for idle, since whatever
 * would have ended it may be lost.
 *
 * What was heard and what is said come from the assistant's plugin (`ctx.voice.words`), and are
 * shown only while the administrator lets the panel show them. They are in this state and nowhere
 * else, until a few seconds after the exchange is over: in no event, log or saved document.
 *
 * Meanwhile the hub lowers its own sound (`loudness.ts`, ADR-048). An alarm is lowered too, so that
 * "stop" is heard over it, but is back at its own volume before long whatever the assistant does.
 */
import {
	project,
	VOICE_WORDS_SPEC,
	type AssistantCharacter,
	type AssistantPresence,
	type AssistantState,
	type VoiceWords,
} from "@skyhold/sdk";
import type { Clock } from "../clock";
import type { StateTree } from "../state";
import { SOUND_CATEGORIES, type SoundCategory } from "./audio-output";

export interface AssistantView {
	state: AssistantState;
	/** Who answers, or answered last. */
	character?: AssistantCharacter;
	/** What was heard and what is said, for as long as it is shown. */
	words?: VoiceWords;
	/** It cannot be reached, so what is here is from before. */
	lost?: true;
}

const PRESENCE = "plugins.capabilities.assistant.presence";

/** How long each state may last. */
const LASTS_MS: Readonly<Record<AssistantState, number>> = {
	idle: Infinity,
	listening: 30_000,
	thinking: 60_000,
	speaking: 5 * 60_000,
};
/** The words stay this long once the exchange is over, and at least until a reply can be read. */
const STAY_MS = 5_000;
const readMs = (said: string) => Math.min(30_000, 3_000 + 60 * said.length);
/** What was heard goes after this long when nothing comes of it. */
const UNANSWERED_MS = 10_000;
/** The longest that an alarm is lowered. */
const ALARM_LOWERED_MS = 30_000;

export class AssistantService {
	/** The state it was last told of, and since when. */
	private told: AssistantState = "idle";
	private toldAt = 0;
	private current: AssistantState = "idle";
	/** When an exchange last began or was over. */
	private turnedAt = 0;
	private words: { from: string; shown: VoiceWords; at: number } | null = null;
	private ringingSince: number | null = null;
	private timer: unknown = undefined;
	private readonly unsubscribe: Array<() => void>;

	constructor(
		private readonly state: StateTree,
		private readonly clock: Clock,
		private readonly lower: (categories: readonly SoundCategory[]) => void,
	) {
		this.unsubscribe = [
			PRESENCE,
			"settings.core.assistantWords",
			"notifications.ringing",
		].map((path) =>
			state.subscribe(path, () => this.update(), { immediate: false }),
		);
		this.update();
	}

	/** What an assistant's plugin says was heard and is said; nothing of it any longer when empty. */
	hear(instanceId: string, words: unknown): void {
		const checked = project(VOICE_WORDS_SPEC, words);
		const shown = checked.ok ? (checked.value as VoiceWords) : {};
		this.words =
			shown.heard || shown.said
				? { from: instanceId, shown, at: this.clock.now() }
				: null;
		this.update();
	}

	/** An assistant's plugin was removed, or has started again. */
	forget(instanceId: string): void {
		if (this.words?.from !== instanceId) return;
		this.words = null;
		this.update();
	}

	dispose(): void {
		for (const off of this.unsubscribe) off();
		this.clock.clearTimeout(this.timer);
	}

	/** Work out how things are now, and look again when something of it runs out. */
	private update(): void {
		this.clock.clearTimeout(this.timer);
		const now = this.clock.now();
		const entry = this.state.get(PRESENCE);
		const presence = entry?.data as AssistantPresence | undefined;
		const lost = entry?.stale === true;
		const waits: number[] = [];
		/** Whether what ends at this time still holds. */
		const until = (time: number): boolean => {
			if (time <= now) return false;
			if (time < Infinity) waits.push(time - now);
			return true;
		};

		const told = lost || !presence ? "idle" : presence.state;
		if (told !== this.told) {
			this.told = told;
			this.toldAt = now;
		}
		const current = until(this.toldAt + LASTS_MS[told]) ? told : "idle";
		const busy = current !== "idle";
		if (busy !== (this.current !== "idle")) this.turnedAt = now;
		this.current = current;

		if (
			this.words &&
			((lost && entry.provider === this.words.from) ||
				!this.state.get("settings.core").assistantWords ||
				!(busy || until(this.wordsUntil(this.words))))
		)
			this.words = null;
		const view: AssistantView | null = presence
			? {
					state: current,
					...(presence.character ? { character: presence.character } : {}),
					...(this.words ? { words: this.words.shown } : {}),
					...(lost ? { lost } : {}),
				}
			: null;
		if (
			JSON.stringify(view) !==
			JSON.stringify(this.state.get("presence.assistant"))
		)
			this.state.set("presence.assistant", view);

		if (!this.state.get("notifications.ringing")) this.ringingSince = null;
		else this.ringingSince ??= now;
		const alarms =
			busy &&
			(this.ringingSince === null ||
				until(Math.max(this.turnedAt, this.ringingSince) + ALARM_LOWERED_MS));
		this.lower(!busy ? [] : alarms ? SOUND_CATEGORIES : ["media"]);

		this.timer = waits.length
			? this.clock.setTimeout(() => this.update(), Math.min(...waits))
			: undefined;
	}

	/** When the words go, with nothing going on. */
	private wordsUntil({ shown, at }: { shown: VoiceWords; at: number }): number {
		return Math.max(
			this.turnedAt + STAY_MS,
			at + (shown.said ? readMs(shown.said) : UNANSWERED_MS),
		);
	}
}
