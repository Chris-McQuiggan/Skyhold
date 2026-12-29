/**
 * What Seneschal is told of the hub (docs/plugins/seneschal.md, What leaves the panel): what voice
 * may do here, the names of the apps, and what there is nothing to do for now. It is not told
 * which app is open, nor what plays.
 */
import type { VoiceState } from "@skyhold/sdk";
import { ACTIONS, ANY_REPLY } from "./actions";
import { declared } from "./text";

/** Seneschal's limits on a list. */
const MAX_VALUES = 200;
const MAX_NAMES = 8;
const MAX_NAME_LENGTH = 100;

const apps = ({ apps = [] }: VoiceState) =>
	apps
		.map(({ id, names }) => ({
			value: id,
			names: names
				.map((name) => [...name.trim()].slice(0, MAX_NAME_LENGTH).join(""))
				.filter(Boolean)
				.slice(0, MAX_NAMES),
		}))
		.filter(({ names }) => names.length)
		.slice(0, MAX_VALUES);

/** The updates that say how things are, by method, in the order to send them. */
export function updatesFor(state: VoiceState): Record<string, object> {
	const offered = Object.entries(ACTIONS).filter(([, { uses }]) =>
		uses.some((id) => state.commands.includes(id)),
	);
	return {
		// The same commands whatever is on the screen: a change makes Seneschal compile them again.
		"commands.update": {
			replace: true,
			commands: offered.map(([id, { own = [] }]) => ({
				id,
				outcomes: [...ANY_REPLY, ...own].map(declared),
			})),
		},
		"lists.update": { lists: { app: { values: apps(state) } } },
		"commands.availability": {
			outcomes: Object.fromEntries(
				offered.flatMap(([id, { idle }]) => {
					const said = idle?.(state);
					return said ? [[id, said]] : [];
				}),
			),
		},
	};
}
