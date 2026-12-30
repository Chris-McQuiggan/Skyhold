/**
 * The apps on the panel, as people speak of them: by what one is called on the screen, by another name
 * for it, or by a name that several go by, as "YouTube" is Sam's and Alex's.
 */
import { wordsOf, type PlayingKind, type VoiceApp } from "@skyhold/sdk";
import type { Panel } from "./action";
import type { Owned } from "./settings";

/** What a name stands for: an app, or several. */
interface Named {
	/** What a request has for it. */
	id: string;
	names: string[];
	/** The apps, by their ids. */
	apps: string[];
}

/** Which app a request is for, as the hub takes it: of several, it is the one last used. */
export type Which = { configured: string } | { among: string[] };

/** Begins the id of several apps. No app's own begins so. */
const ANY = "any:";

const same = (name: string) => wordsOf(name).join(" ") || name;

/** Each app with the names that only it has, then those that go by the same names, together. */
export function namedApps(apps: readonly VoiceApp[]): Named[] {
	const called = new Map<string, Set<string>>();
	for (const { id, names } of apps)
		for (const name of names.map(same))
			called.set(name, (called.get(name) ?? new Set()).add(id));
	const together = new Map<string, Named>();
	const alone = apps.map(({ id, names }): Named => {
		const own = names.filter((name) => {
			const sharing = [...called.get(same(name))!];
			if (sharing.length === 1) return true;
			const all = together.get(sharing.join()) ?? {
				id: `${ANY}${name}`,
				names: [],
				apps: sharing,
			};
			together.set(sharing.join(), all);
			if (!all.names.some((one) => same(one) === same(name)))
				all.names.push(name);
			return false;
		});
		return { id, names: own, apps: [id] };
	});
	return [...alone, ...together.values()].filter(({ names }) => names.length);
}

/** Picks somebody's own out of a few apps; all of them, when none is theirs or nobody is known. */
export const ownedBy =
	(people: readonly Owned[], person: string | undefined) =>
	(apps: string[]): string[] => {
		const own = apps.filter((id) =>
			people.some((one) => one.app === id && one.person === person),
		);
		return own.length ? own : apps;
	};

/** An app to use, as the hub takes it, and what it is called as far as that is known already. */
export interface Meant {
	which: Which;
	name?: string;
}

/** The app to use of some that fit, given what someone called them. Whose they are comes first. */
export function meant(apps: string[], panel: Panel, called?: string): Meant {
	const [first, ...others] = panel.theirs(apps);
	return others.length
		? { which: { among: [first!, ...others] }, name: called }
		: { which: { configured: first! }, name: panel.nameOf(first!) ?? called };
}

/** The app that a request is about, by what it has for it: of several, all may be meant. */
export function meantBy(
	id: unknown,
	panel: Panel,
	apps: readonly VoiceApp[] = panel.state.apps ?? [],
): Meant {
	const named = namedApps(apps).find((one) => one.id === id);
	return named
		? meant(named.apps, panel, named.names[0])
		: { which: { configured: String(id) } };
}

/** The apps that find things of a kind: of those that do, the ones that are most for it. */
export function finding(kind: unknown, apps: readonly VoiceApp[]): string[] {
	const rank = ({ finds = [] }: VoiceApp) => finds.indexOf(kind as PlayingKind);
	const may = apps.filter((app) => rank(app) >= 0);
	const best = Math.min(...may.map(rank));
	return may.filter((app) => rank(app) === best).map(({ id }) => id);
}

export const ofType = (type: string) => (app: VoiceApp) => app.type === type;

/** An app that shows something of its own, not the same as another under the type's name. */
export const isApart = ({ sameAs }: VoiceApp) => sameAs === undefined;

/**
 * The app of a type that a request is about: the first that is offered, or the household's own that
 * shows the same.
 */
export function appFor(apps: readonly VoiceApp[] = [], type: string) {
	const first = apps.find(ofType(type));
	const app = apps.find(({ id }) => id === first?.sameAs) ?? first;
	return { id: app?.id ?? type, name: app?.names[0] ?? type };
}
