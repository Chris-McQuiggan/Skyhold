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
	/** What kind of app it is, such as `recipes`: that tells which arguments it takes. */
	type: string;
	/** What people may call it. The first is its name on screen. */
	names: string[];
	/** It can be opened on a `search`. */
	search?: true;
	/** What a search finds there to play or to listen to, what the app is most for first. */
	finds?: PlayingKind[];
	/** It can play the first thing that a search finds, with `play`. */
	plays?: true;
	/**
	 * It shows the same as this other app, which is the household's own, with a name of its own. When it
	 * is open which app someone means, the two are one.
	 */
	sameAs?: string;
}

/** Something that people call by its name, or by its place among the others. */
export interface VoiceNamed {
	id: string;
	name: string;
}

/**
 * What an app opened on: the `opened` of what `widget.open` and `results.open` answer with, when they
 * were told what to show.
 */
export interface VoiceOpened {
	/** The app, by the id of its `VoiceApp`. */
	app: string;
	/** What it is called: a recipe's name, a list's, a book's, a video's, or the words searched for. */
	name: string;
	/** It plays: a video that someone chose, or the first that a search found. */
	playing?: true;
	/** When several fit: these are shown, in this order, to choose from. */
	choices?: VoiceNamed[];
	/**
	 * How a search goes that has nothing to show now. It takes a while, and the app shows what is found
	 * once that is there; or it found nothing; or it could not be made; or the app shows something, and
	 * the hub cannot tell what, so that it is to be chosen by touch.
	 */
	search?: "running" | "nothing" | "failed" | "unread";
}

/** A timer that is offered with what is on the screen, for `timer.suggestion.accept`. */
export interface VoiceOffer {
	id: string;
	durationMs: number;
	/** What it is for: the name of the recipe. */
	name?: string;
}

/**
 * What to read aloud of the recipe on the screen: what `recipe.step` and `recipe.read` answer with.
 * It is what the screen shows, in words for the ear only so far as Markdown and layout go.
 */
export interface RecipeReading {
	/** The recipe's name. */
	recipe: string;
	/** One of its steps: its number from 1, how many there are, and what to do. */
	step?: number;
	steps?: number;
	text?: string;
	/** Some of its ingredients, or all of them, each with its amount. */
	ingredients?: string[];
}

export interface VoiceState {
	/** The core commands that are both open to voice and granted to this instance. */
	commands: string[];
	/** The hub shows what was heard and what is said. While it does not, do not even ask for it. */
	words: boolean;
	/**
	 * The hub has a voice satellite of its own (ADR-048). When that listens again after a reply, the hub
	 * ends the wait if nobody begins to speak: see `ctx.voice.wait`.
	 */
	endsWait?: true;
	/** With `widget.open`: the apps offered in Apps, in that order. */
	apps?: VoiceApp[];
	/** With `widget.open`: the lists that the first Lists app offered shows, for its `list`. */
	lists?: VoiceNamed[];
	/** With `widget.close`: an app is open that it would close. */
	appOpen?: boolean;
	/** With `recipe.step` or `recipe.read`: is a recipe on the screen, and at one of its steps? */
	recipe?: "none" | "open" | "cooking";
	/** With `results.open`: what is on the screen to choose from, in the order shown. */
	results?: VoiceNamed[];
	/** With `timer.suggestion.accept`: the timers offered on the screen, the oldest first. */
	offers?: VoiceOffer[];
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
	/** `code` is the type of the failure, such as `zone-busy`; `facts` are what to say of it. */
	| {
			status: "failed";
			code: string;
			message: string;
			facts?: Record<string, string | number>;
	  };
