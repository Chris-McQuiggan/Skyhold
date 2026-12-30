/** Things that people name, as Seneschal takes them: in a list, or to choose from. */
import { wordsOf } from "@skyhold/sdk";

/** One of them: what a request then has for it, and what it may be called, its own name first. */
export interface Value {
	value: string;
	names: string[];
}

/** Seneschal's limits. */
const MAX_VALUES = 200;
const MAX_VALUE_LENGTH = 200;
const MAX_NAMES = 8;
const MAX_NAME_LENGTH = 100;
const MAX_CHOICES = 10;

/** The names that Seneschal takes of these. */
export const namesOf = (names: readonly string[]) =>
	names
		.map((name) => [...name.trim()].slice(0, MAX_NAME_LENGTH).join(""))
		.filter(Boolean)
		.slice(0, MAX_NAMES);

/** Things that people name, or say the place of: they stay in the same order. */
type Things = ReadonlyArray<{ id: string; names: readonly string[] }>;

/** As much of an id as Seneschal takes: enough to know it by. */
export const valueOf = (id: string) => id.slice(0, MAX_VALUE_LENGTH);

/** As many of them as Seneschal takes. */
export const valuesOf = (things: Things): Value[] =>
	things
		.map(({ id, names }) => ({ value: valueOf(id), names: namesOf(names) }))
		.filter(({ names }) => names.length)
		.slice(0, MAX_VALUES);

/**
 * A few things to ask about, each by its name. There are none when that would be of no use: too many,
 * or two that are called the same.
 */
export function choicesOf(things: Things): Value[] | undefined {
	const choices = valuesOf(things);
	const called = new Set(choices.map(({ names }) => wordsOf(names[0]!).join()));
	return choices.length === things.length &&
		called.size === things.length &&
		things.length > 1 &&
		things.length <= MAX_CHOICES
		? choices
		: undefined;
}
