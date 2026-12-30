/**
 * Searching an app by voice, choosing from what an app lists, and playing a video that was found. People
 * name the app ("search the music for Abba"), or say what they look for ("find audiobooks by Jane
 * Austen"), or neither: then it is the app that they look at, which the hub knows.
 */
import type { VoiceApp, VoiceOpened, VoiceState } from "@skyhold/sdk";
import {
	done,
	failed,
	GONE,
	notOpened,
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
import {
	finding,
	isApart,
	meantBy,
	namedApps,
	ofType,
	which,
	type Which,
} from "./apps";
import { choicesOf, valueOf } from "./values";

/** Where to search: in the app that someone looks at, unless it says which. */
export interface Place {
	which?: Which;
	/** What it is called, as far as that is known before it is open. */
	name?: string;
}

/** What `widget.open` and `results.open` say of what they opened on. */
export const openedOn = (value: unknown) =>
	(value as { opened: VoiceOpened }).opened;

/** What a search came to, or that it goes on. */
export const searched = (
	how: "shown" | "running" | "nothing",
	app: string,
	query: string,
): Said => ({ outcome: `core.search.${how}`, facts: { app, query } });

const NOWHERE = passed({ outcome: "core.search.nowhere" });
const playing = (title: string) =>
	done({ outcome: "core.video.playing", facts: { title } });

const isRecipe = ofType("recipes");
const isSearched = ({ search }: VoiceApp) => search === true;
const playsFound = ({ plays }: VoiceApp) => plays === true;
export const mayBeSearched = ({ apps = [] }: VoiceState) =>
	apps.filter(isSearched);

/** An answer about an app, by its name. There is no answer about one without. */
const about = (name: string | undefined, answer: (name: string) => Answer) =>
	name === undefined ? refused(own("failed")) : answer(name);

/**
 * Open an app on a search, or on the first thing that it finds to play, and say what came of it. While
 * nothing opened for it, someone else may know: one of Seneschal's skills, or Home Assistant.
 */
export async function searchIn(
	{ which: app, name: named }: Place,
	query: string,
	panel: Panel,
	known: Known = {},
	how: { play?: true } = {},
): Promise<Answer> {
	const result = await panel.ask("widget.open", {
		...app,
		search: query,
		...how,
	});
	/** The hub says which app it is, when it was left to choose. */
	const called = (id: unknown) => panel.nameOf(String(id)) ?? named;
	if (result.status !== "ok")
		return failed(result, {
			...(named === undefined ? {} : notOpened(named)),
			"nothing-found": ({ app }) =>
				about(called(app), (name) => passed(searched("nothing", name, query))),
			unavailable: ({ app }) =>
				about(called(app), (name) => passed(unreachable(name))),
			...known,
		});
	const opened = openedOn(result.value);
	if (opened.playing) return playing(opened.name);
	return about(called(opened.app), (name) => {
		switch (opened.search) {
			case "nothing":
				return refused(searched("nothing", name, query));
			case "failed":
				return refused(unreachable(name));
			case "unread":
				return done({ ...own("choose"), facts: { app: name } });
			default:
				return done(searched(opened.search ?? "shown", name, query));
		}
	});
}

/** Where to search, from what was said; nothing when no app here finds such things. */
function placeOf(
	{ app, kind }: Args,
	{ state, nameOf }: Panel,
	may: (app: VoiceApp) => boolean = isSearched,
): Place | undefined {
	if (app !== undefined) return meantBy(app, mayBeSearched(state));
	const apps = mayBeSearched(state).filter(may);
	if (kind === undefined) {
		const [only, another] = apps.filter(isApart);
		return only && !another ? { name: only.names[0] } : {};
	}
	const found = finding(kind, apps);
	if (!found.length) return undefined;
	const [only, another] = found;
	return {
		which: which(found),
		...(another ? {} : { name: nameOf(only!) }),
	};
}

/** What is said when the app takes longer than Seneschal waits. */
const goesOn = (place: Place | undefined, query: unknown): Answer =>
	place?.name === undefined
		? { status: "shown" }
		: done(searched("running", place.name, String(query)));

/** The apps to ask about, when nothing tells which one to search. */
function places(state: VoiceState) {
	const apart = mayBeSearched(state).filter(isApart);
	const alone = namedApps(apart).filter(({ apps }) => apps.length === 1);
	// One that has no name of its own cannot be told from another.
	return alone.length === apart.length ? choicesOf(alone) : undefined;
}

export const SEARCHING: Record<string, Action> = {
	"core.search": {
		uses: ["widget.open"],
		app: isSearched,
		run: async (args, panel) => {
			const place = placeOf(args, panel);
			if (!place) return NOWHERE;
			const query = String(args.query);
			const choices = places(panel.state);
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
		late: (args, panel) => goesOn(placeOf(args, panel), args.query),
	},
	"core.search.play": {
		uses: ["widget.open"],
		app: isSearched,
		run: async (args, panel) => {
			const place = placeOf(args, panel, playsFound);
			if (!place) return NOWHERE;
			return searchIn(
				place,
				String(args.query),
				panel,
				// An app that only shows what it finds, or none was named: Seneschal plays music itself.
				{ "unsupported-args": passed(), "which-app": passed() },
				{ play: true },
			);
		},
		late: (args, panel) => goesOn(placeOf(args, panel, playsFound), args.query),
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
			const opened = openedOn(result.value);
			if (opened.playing) return playing(opened.name);
			return apps.some((one) => one.id === opened.app && isRecipe(one))
				? done({
						outcome: "core.recipe.opened",
						facts: { recipe: opened.name },
					})
				: done({ outcome: "core.item.opened", facts: { item: opened.name } });
		},
	},
};
