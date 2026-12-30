/**
 * What Seneschal is told of the hub (docs/plugins/seneschal.md, What leaves the panel): what voice
 * may do here, the names of the apps, the lists and what is there to choose from, the timers that are
 * offered with their recipes' names, and what there is nothing to do for now. It is not told which app
 * is open, nor what plays.
 */
import type { VoiceNamed, VoiceState } from "@skyhold/sdk";
import type { Action } from "./action";
import { ACTIONS, secondsOf } from "./actions";
import { namedApps } from "./apps";
import { mayBeSearched } from "./searching";
import { OWN_REPLIES } from "./text";
import { namesOf, valuesOf } from "./values";

/** The most offers that Seneschal takes. */
const MAX_OFFERS = 16;

/** Whether voice may use an action here, and has the app that it is about. */
const isOffered = ({ uses, app }: Action, { commands, apps }: VoiceState) =>
	uses.some((id) => commands.includes(id)) && (!app || !apps || apps.some(app));

const named = (things: VoiceNamed[] = []) => ({
	values: valuesOf(things.map(({ id, name }) => ({ id, names: [name] }))),
});

/** The updates that say how things are, by method, in the order to send them. */
export function updatesFor(state: VoiceState): Record<string, object> {
	const offered = Object.entries(ACTIONS).filter(([, action]) =>
		isOffered(action, state),
	);
	return {
		// The same commands whatever is on the screen: a change makes Seneschal compile them again.
		"commands.update": {
			replace: true,
			commands: offered.map(([id, { personal }]) => ({
				id,
				outcomes: OWN_REPLIES,
				...(personal && { person: true }),
			})),
		},
		"lists.update": {
			lists: {
				app: { values: valuesOf(namedApps(state.apps ?? [])) },
				search_app: { values: valuesOf(namedApps(mayBeSearched(state))) },
				list: named(state.lists),
				item: named(state.results),
				// Any words: the hub looks a recipe up itself.
				recipe: { wildcard: offered.some(([id]) => id === "core.recipe.open") },
			},
		},
		"offers.update": {
			offers: (state.offers ?? []).slice(-MAX_OFFERS).map((offer) => ({
				id: offer.id,
				kind: "timer",
				names: namesOf(offer.name === undefined ? [] : [offer.name]),
				duration: secondsOf(offer),
			})),
		},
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
