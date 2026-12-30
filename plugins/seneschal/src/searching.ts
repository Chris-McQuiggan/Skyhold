/**
 * Searching an app by voice, and choosing from what an app lists. People name the app ("search the
 * music for Abba"), or say what they look for ("find audiobooks by Jane Austen"), or neither: then it
 * is the app that they look at, which the hub knows.
 */
import type { VoiceOpened, VoiceState } from "@skyhold/sdk";
import {
	appFor,
	done,
	failed,
	GONE,
	isApart,
	notOpened,
	ofType,
	own,
	passed,
	refused,
	unreachable,
	type Action,
	type Answer,
	type Args,
	type Known,
	type Panel,
	type Said,
} from "./action";
import { choicesOf, valueOf } from "./values";

/** The types of app that find things of a kind, the best first. */
const FINDS: Record<string, readonly string[]> = {
	music: ["music"],
	book: ["listen", "music"],
	podcast: ["listen", "music"],
};

/** Where to search: one app, the one last used of a type, or the one that someone looks at. */
export type Place = { configured: string } | { type: string } | object;

/** What `widget.open` and `results.open` say of what they opened on. */
export const openedOn = (value: unknown) =>
	(value as { opened: VoiceOpened }).opened;

/** What a search came to, or that it goes on. */
export const searched = (
	how: "shown" | "running" | "nothing",
	app: string,
	query: string,
): Said => ({ outcome: `core.search.${how}`, facts: { app, query } });

const isRecipe = ofType("recipes");
const isSearched = ({ search }: { search?: true }) => search === true;
export const mayBeSearched = ({ apps = [] }: VoiceState) =>
	apps.filter(isSearched);

/** What the app of a place is called, as far as that is known before it is open. */
function nameOf(place: Place, panel: Panel): string | undefined {
	if ("configured" in place) return panel.nameOf(place.configured);
	if ("type" in place) return appFor(panel, place.type).name;
	const [only, another] = mayBeSearched(panel.state).filter(isApart);
	return another ? undefined : only?.names[0];
}

/** An answer about an app, by its name. There is no answer about one without. */
const about = (name: string | undefined, answer: (name: string) => Answer) =>
	name === undefined ? refused(own("failed")) : answer(name);

/**
 * Open an app on a search, and say what came of it. While nothing opened for it, someone else may
 * know: one of Seneschal's skills, or Home Assistant.
 */
export async function searchIn(
	place: Place,
	query: string,
	panel: Panel,
	known: Known = {},
): Promise<Answer> {
	const result = await panel.ask("widget.open", { ...place, search: query });
	const named = nameOf(place, panel);
	/** The hub says which app it is, when it was left to choose. */
	const called = (app: unknown) => panel.nameOf(String(app)) ?? named;
	if (result.status !== "ok")
		return failed(result, {
			...(named === undefined ? {} : notOpened(named)),
			"nothing-found": ({ app }) =>
				about(called(app), (name) => passed(searched("nothing", name, query))),
			unavailable: ({ app }) =>
				about(called(app), (name) => passed(unreachable(name))),
			...known,
		});
	const { app, search } = openedOn(result.value);
	return about(called(app), (name) => {
		switch (search) {
			case "nothing":
				return refused(searched("nothing", name, query));
			case "failed":
				return refused(unreachable(name));
			default:
				return done(searched(search ?? "shown", name, query));
		}
	});
}

/** Where to search, from what was said; nothing when no app here finds such things. */
function placeOf({ app, kind }: Args, { state }: Panel): Place | undefined {
	if (app !== undefined) return { configured: String(app) };
	if (kind === undefined) return {};
	const may = mayBeSearched(state);
	const type = FINDS[String(kind)]?.find((t) => may.some(ofType(t)));
	return type === undefined ? undefined : { type };
}

export const SEARCHING: Record<string, Action> = {
	"core.search": {
		uses: ["widget.open"],
		app: isSearched,
		run: async (args, panel) => {
			const place = placeOf(args, panel);
			if (!place) return passed({ outcome: "core.search.nowhere" });
			const query = String(args.query);
			const choices = choicesOf(mayBeSearched(panel.state).filter(isApart));
			return searchIn(place, query, panel, {
				"which-app": choices
					? {
							status: "ask",
							argument: "app",
							choices,
							on_screen: false,
							outcome: "core.search.where",
							facts: { query },
						}
					: passed(),
			});
		},
		late: (args, panel) => {
			const app = nameOf(placeOf(args, panel) ?? {}, panel);
			return app === undefined
				? { status: "shown" }
				: done(searched("running", app, String(args.query)));
		},
	},
	"core.item.open": {
		uses: ["results.open"],
		run: async ({ item }, panel) => {
			const { results = [], apps = [] } = panel.state;
			const chosen = results.find(({ id }) => valueOf(id) === item);
			if (!chosen) return GONE;
			const result = await panel.ask("results.open", { item: chosen.id });
			if (result.status !== "ok")
				return failed(result, {
					"not-listed": GONE,
					"no-recipe": refused({
						outcome: "core.recipe.unknown",
						facts: { recipe: chosen.name },
					}),
					unavailable: ({ app }) =>
						about(panel.nameOf(String(app)), (name) =>
							refused(unreachable(name)),
						),
				});
			const { app, name } = openedOn(result.value);
			return apps.some((one) => one.id === app && isRecipe(one))
				? done({ outcome: "core.recipe.opened", facts: { recipe: name } })
				: done({ outcome: "core.item.opened", facts: { item: name } });
		},
	},
};
