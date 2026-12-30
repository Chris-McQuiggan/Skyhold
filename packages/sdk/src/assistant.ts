/**
 * `assistant.presence` capability, schema version 1: what a voice assistant is doing where the panel
 * is (ADR-047), for whatever shows it or makes way for it. Provider-neutral.
 *
 * It is what goes on now, so a provider sends it again at every change. What was heard and what is
 * said are not in it: a voice plugin gives those to the hub apart (`ctx.voice.words`), which
 * shows them for a moment and keeps none of them.
 */
import { isObj } from "./check";
import type { MediaRef } from "./media-ref";
import {
	colour,
	exactly,
	id,
	list,
	nullable,
	oneOf,
	opt,
	ref,
	text,
	type Spec,
} from "./project";

export const ASSISTANT_STATES = [
	"idle",
	"listening",
	"thinking",
	"speaking",
] as const;
export type AssistantState = (typeof ASSISTANT_STATES)[number];

/** Who answers: an assistant with several characters says which. */
export interface AssistantCharacter {
	name: string;
	/** Their own colour, `#rrggbb`. Never the only sign of anything. */
	colour?: string;
	/** The picture for what they are doing now. */
	picture?: MediaRef;
	/** Every picture that may follow, so that each can be loaded before it is needed. */
	pictures?: MediaRef[];
}

export interface AssistantPresence {
	version: 1;
	state: AssistantState;
	/** Absent while nobody has answered here. */
	character?: AssistantCharacter;
	/**
	 * The voice satellite that is the panel's own, by its ID in the system that has it: the hub
	 * looks for its timers there (`timers`, ADR-049). Null when it has none, absent while that is not
	 * known.
	 */
	satellite?: string | null;
}

/** Bounds on an assistant's presence (ADR-041). */
export const ASSISTANT_LIMITS = { pictures: 32 } as const;

export const ASSISTANT_PRESENCE_SPEC: Spec<AssistantPresence> = {
	version: exactly(1),
	state: oneOf(ASSISTANT_STATES),
	character: opt({
		name: text(100),
		colour: opt(colour()),
		picture: opt(ref()),
		pictures: opt(list(ref(), ASSISTANT_LIMITS.pictures)),
	}),
	satellite: opt(nullable(id(200))),
};

export function mapAssistantRefs(
	where: string,
	value: unknown,
	fn: (ref: string) => string,
): unknown {
	if (where !== "state" || !isObj(value) || !isObj(value.character))
		return value;
	const { picture, pictures, ...character } =
		value.character as unknown as AssistantCharacter;
	return {
		...value,
		character: {
			...character,
			...(picture === undefined ? {} : { picture: fn(picture) }),
			...(pictures ? { pictures: pictures.map(fn) } : {}),
		},
	};
}
