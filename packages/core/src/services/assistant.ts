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
 * The hub's own voice satellite (`satellite.ts`, ADR-048) is a second source. It says at once what it
 * does, so that is what counts while it does something, and a plugin's later word of the same is left
 * out. The plugin still says who answers, and its words are shown before the satellite's.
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
import type { SoundCategory } from "./audio-output";

export interface AssistantView {
	state: AssistantState;
	/** Who answers, or answered last. */
	character?: AssistantCharacter;
	/** What was heard and what is said, for as long as it is shown. */
	words?: VoiceWords;
	/** It cannot be reached, so what is here is from before. */
	lost?: true;
}

/** What the hub's own satellite does (ADR-048). */
export interface OwnSatellite {
	state: AssistantState;
	heard?: string;
	said?: string;
	/** It cannot be used now. */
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
/** A plugin may say this much later what the hub's own satellite did. */
const ECHO_MS = 3_000;
/** Everything that makes way for a voice. */
const OTHERS: readonly SoundCategory[] = ["media", "alarms", "notifications"];

/** A state, and since when. */
class Told {
	state: AssistantState = "idle";
	at = 0;
	tell(state: AssistantState, now: number): void {
		if (state === this.state) return;
		this.state = state;
		this.at = now;
	}
}

interface Words {
	from: string;
	shown: VoiceWords;
	at: number;
}

export class AssistantService {
	/** What a plugin says it does. */
	private readonly theirs = new Told();
	/** What the hub's own satellite says it does. */
	private readonly own = new Told();
	private satellite: OwnSatellite | null = null;
	/** What the plugin says is about the satellite's own exchange, so it counts for nothing. */
	private echo = false;
	private current: AssistantState = "idle";
	/** When an exchange last began or was over. */
	private turnedAt = 0;
	private words: Words | null = null;
	private ownWords: Words | null = null;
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

	/** What the hub's own satellite does now, or null without one. */
	follow(satellite: OwnSatellite | null): void {
		const before = this.satellite;
		this.satellite = satellite;
		const { heard, said } = satellite ?? {};
		if (heard !== before?.heard || said !== before?.said) {
			const checked = project(VOICE_WORDS_SPEC, {
				...(heard ? { heard } : {}),
				...(said ? { said } : {}),
			});
			this.ownWords =
				checked.ok && (heard || said)
					? {
							from: "",
							shown: checked.value as VoiceWords,
							at: this.clock.now(),
						}
					: null;
		}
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

		const lasting = ({ state, at }: Told) =>
			until(at + LASTS_MS[state]) ? state : "idle";
		const satellite = this.satellite?.lost ? null : this.satellite;
		const wasIdle = this.own.state === "idle";
		this.own.tell(satellite?.state ?? "idle", now);
		const own = lasting(this.own);
		// What was said before does not belong to what begins now.
		if (wasIdle && own !== "idle") this.words = null;
		const theirsWasIdle = this.theirs.state === "idle";
		this.theirs.tell(lost || !presence ? "idle" : presence.state, now);
		const theirs = lasting(this.theirs);
		if (!satellite || this.theirs.state === "idle") this.echo = false;
		else if (own !== "idle") this.echo = true;
		else if (theirsWasIdle && this.own.at > 0)
			this.echo = now - this.own.at < ECHO_MS;
		const current = own !== "idle" ? own : this.echo ? "idle" : theirs;
		const busy = current !== "idle";
		if (busy !== (this.current !== "idle")) this.turnedAt = now;
		this.current = current;

		const kept = (words: Words | null) =>
			words &&
			!(lost && entry.provider === words.from) &&
			this.state.get("settings.core").assistantWords &&
			(busy || until(this.wordsUntil(words)))
				? words
				: null;
		this.words = kept(this.words);
		this.ownWords = kept(this.ownWords);
		const words = this.words ?? this.ownWords;
		const away = !satellite && (lost || !presence);
		const view: AssistantView | null =
			presence || this.satellite
				? {
						state: current,
						...(presence?.character ? { character: presence.character } : {}),
						...(words ? { words: words.shown } : {}),
						...(away ? { lost: true } : {}),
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
		this.lower(!busy ? [] : alarms ? OTHERS : ["media"]);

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
