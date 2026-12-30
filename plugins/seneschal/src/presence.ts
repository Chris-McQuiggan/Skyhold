/**
 * Who answers where the panel is, what they do, and what was heard and is said: from Seneschal's
 * messages (`protocol/surface/README.md`, The assistant's presence) to the hub's own shape
 * (ADR-047), with which voice satellite is the panel's own (ADR-049). The words go to the hub and
 * nowhere else: this logs none of them.
 */
import { createHash } from "node:crypto";
import {
	ASSISTANT_LIMITS,
	ASSISTANT_STATES,
	colour,
	matching,
	opt,
	project,
	record,
	text,
	type AssistantCharacter,
	type AssistantPresence,
	type AssistantState,
	type Spec,
	type VoiceWords,
} from "@skyhold/sdk";

/** What is taken of a character. Each picture is a path on Seneschal, and never elsewhere. */
interface Character {
	name: string;
	accent?: string;
	portrait?: string;
	/** Further pictures by what they show: a state, or a mood while speaking. */
	portraits?: Record<string, string>;
}
const PATH = matching(/^\/[^/\s]\S*$/);
const CHARACTER: Spec<Character> = {
	name: text(100),
	accent: opt(colour()),
	portrait: opt(PATH),
	portraits: opt(record(PATH)),
};

/** Where what it makes of the messages goes. */
export interface Audience {
	publish(presence: AssistantPresence): void;
	words(words: VoiceWords | null): void;
}

/** Enough for those who answered last, each with every picture. */
const PICTURES_KEPT = 2 * ASSISTANT_LIMITS.pictures;

export class Presence {
	private character: Character | null = null;
	private state: AssistantState = "idle";
	private mood: string | undefined;
	/** The panel's own satellite, or null without one. Not known until Seneschal says so. */
	private satellite: string | null | undefined;
	/** The exchange that the words are of. */
	private turn: unknown;
	private words: VoiceWords = {};
	private published = "";
	/** The path of each picture, by the ref that the hub knows it by. The last used is the last. */
	private readonly pictures = new Map<string, string>();

	constructor(private readonly to: Audience) {}

	/** Take a message of Seneschal's; one about something else changes nothing. */
	receive(method: string, params: Record<string, unknown>): void {
		switch (method) {
			case "assistant.character": {
				const checked = project(CHARACTER, params);
				if (checked.ok) this.character = checked.value as Character;
				return this.publish();
			}
			case "assistant.no_character":
				this.character = null;
				return this.publish();
			case "assistant.state":
				this.state =
					ASSISTANT_STATES.find((state) => state === params.state) ?? "idle";
				this.mood = typeof params.mood === "string" ? params.mood : undefined;
				return this.publish();
			case "display.place": {
				const { id } = (params.satellite ?? {}) as { id?: unknown };
				this.satellite = typeof id === "string" ? id : null;
				return this.publish();
			}
			case "assistant.heard":
				this.turn = params.turn;
				return this.say({ heard: String(params.text ?? "") });
			case "assistant.reply":
				return this.replied(params.turn, String(params.text ?? ""));
		}
	}

	/** The hub knows of it from the start, and nothing goes on while Seneschal is not there. */
	quiet(): void {
		this.state = "idle";
		this.mood = undefined;
		if (this.words.heard || this.words.said) this.say({});
		this.publish();
	}

	/** The path on Seneschal of a picture that the hub asks for. */
	pathOf(ref: string): string | undefined {
		return this.pictures.get(ref);
	}

	private replied(turn: unknown, said: string): void {
		const same = turn === this.turn;
		if (said) this.say({ ...(same ? { heard: this.words.heard } : {}), said });
		// Nothing is said to it: what was heard was not meant for anyone here.
		else if (same) this.say({});
		this.turn = turn;
	}

	private say(words: VoiceWords): void {
		this.words = words;
		this.to.words(words.heard || words.said ? words : null);
	}

	/** Seneschal may say what it has said already, which is nothing new to the hub. */
	private publish(): void {
		const presence: AssistantPresence = {
			version: 1,
			state: this.state,
			...(this.character ? { character: this.shown(this.character) } : {}),
			...(this.satellite === undefined ? {} : { satellite: this.satellite }),
		};
		const text = JSON.stringify(presence);
		if (text === this.published) return;
		this.published = text;
		this.to.publish(presence);
	}

	/** Their picture for the mood, or else for the state, or else their portrait. */
	private shown(them: Character): AssistantCharacter {
		const by = new Map(Object.entries(them.portraits ?? {}));
		const now = by.get(this.mood ?? "") ?? by.get(this.state) ?? them.portrait;
		const all = new Set([
			...(them.portrait ? [them.portrait] : []),
			...by.values(),
		]);
		const pictures = [...all]
			.slice(0, ASSISTANT_LIMITS.pictures)
			.map((path) => this.refOf(path));
		return {
			name: them.name,
			...(them.accent ? { colour: them.accent } : {}),
			...(now ? { picture: this.refOf(now) } : {}),
			...(pictures.length ? { pictures } : {}),
		};
	}

	/** A path has characters that a ref may not have. It changes when its picture does. */
	private refOf(path: string): string {
		const ref = createHash("sha256").update(path).digest("hex").slice(0, 32);
		this.pictures.delete(ref);
		this.pictures.set(ref, path);
		if (this.pictures.size > PICTURES_KEPT)
			this.pictures.delete(this.pictures.keys().next().value!);
		return ref;
	}
}
