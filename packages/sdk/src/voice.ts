/**
 * Voice assistants (ADR-047): a plugin of kind `voice` asks for core commands for a person who
 * spoke. Its requests (`ctx.voice.invoke`) arrive on the `voice` channel, which no other plugin can
 * use. Each needs the command to be open to voice and the instance to hold a grant for it.
 *
 * The hub tells it what it needs to offer those commands and no more (`ctx.voice.onState`): each
 * part of the state is there only with a grant for a command that uses it.
 *
 * It may also say what was heard and what is said (`ctx.voice.words`), for the hub to show. What it
 * does meanwhile, and who answers, is the capability `assistant.presence` (`assistant.ts`).
 */

import { opt, text, type Spec } from "./project";

/** What can play on the hub, for "carry on with my book". */
export const PLAYING_KINDS = [
	"music",
	"video",
	"book",
	"podcast",
	"radio",
] as const;
export type PlayingKind = (typeof PLAYING_KINDS)[number];

/** The main screen's layout: the only one that `layout.apply` shows by voice. */
export const AMBIENT_LAYOUT = "ambient";

/** An app that `widget.open` opens with `configured`. */
export interface VoiceApp {
	id: string;
	/** What people may call it. The first is its name on screen. */
	names: string[];
}

export interface VoiceState {
	/** The core commands that are both open to voice and granted to this instance. */
	commands: string[];
	/** The hub shows what was heard and what is said. While it does not, do not even ask for it. */
	words: boolean;
	/** With `widget.open`: the apps offered in Apps, in that order. */
	apps?: VoiceApp[];
	/** With `widget.close`: an app is open that it would close. */
	appOpen?: boolean;
	/** With a media command or `audio.volume`: what the hub itself plays. */
	media?: {
		playing: boolean;
		/** Something is paused that `media.play` would carry on with. */
		paused: boolean;
		muted: boolean;
	};
	/** With `timer.dismiss` or `notify.silence`: what sounds now that they would end. */
	sounding?: {
		/** Finished timers that ring, by id, for `timer.dismiss`. */
		timers: string[];
		/** The doorbell or another alarm sounds, for `notify.silence`. */
		notifications: boolean;
	};
}

/**
 * What was heard and what is said in one exchange, each as soon as it is known. The hub shows it
 * until shortly after the assistant is idle again, and keeps none of it. That comes from the
 * capability `assistant.presence`: without a provider of it, the hub shows no words.
 */
export interface VoiceWords {
	heard?: string;
	said?: string;
}

/** The hub takes this much of each and leaves the rest off (ADR-041). */
export const VOICE_WORDS_SPEC: Spec<VoiceWords> = {
	heard: opt(text(500)),
	said: opt(text(4000)),
};

/** How a command that a voice assistant asked for ended (the core's command result). */
export type VoiceResult =
	| { status: "ok"; value?: unknown }
	/** Waits for someone to agree on the hub. */
	| { status: "pending"; requestId: string }
	/** Not open to voice, not granted, or not a valid request. */
	| { status: "rejected"; reason: string; message: string }
	/** `code` is the type of the failure, such as `zone-busy`. */
	| { status: "failed"; code: string; message: string };
