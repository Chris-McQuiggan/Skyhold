/**
 * Searching an app by voice (ADR-047): how long someone waits for what is found, and opening Music and
 * Listen on a search, or on one of the things that they list.
 *
 * Those two open at once and search their library themselves. The core asks it the same, to know
 * whether there is anything: one answer does for both (`QueryService`).
 */
import type { PlayingKind } from "@skyhold/sdk";
import type { Clock } from "../clock";
import { CommandError } from "../commands/registry";
import type { CapabilityStore } from "../plugins/capability-store";
import type { QueryService } from "../plugins/queries";
import type { Opening, OpenResolver, SearchOffer } from "../widgets/model";

/** Someone who asked by voice waits this long for what is found. After that it is for the app to show. */
export const SLOW_SEARCH_MS = 2500;

/** An answer, or nothing when it takes too long to wait for. */
export function soon<T>(
	clock: Clock,
	answer: Promise<T>,
): Promise<T | undefined> {
	let late: unknown;
	const slow = new Promise<undefined>((resolve) => {
		late = clock.setTimeout(() => resolve(undefined), SLOW_SEARCH_MS);
	});
	return Promise.race([answer, slow]).finally(() => clock.clearTimeout(late));
}

/** The libraries that an app shows and searches, each with the query that does. */
export const LIBRARY_SEARCH = {
	"media.library": "media.search",
	"spoken.library": "spoken.search",
} as const;
export type SearchedLibrary = keyof typeof LIBRARY_SEARCH;

/** The search that both the app and the core make. */
export const searchFor = (text: string) => ({ text, limit: 25 });

/** What Music and Listen restore from (their resume snapshot), as far as opening them goes. */
export interface LibrarySnapshot {
	tab?: string;
	/** What is open, by its id. */
	item?: string;
	/** What was last searched for, shown on the tab `search`. */
	search?: string;
	/** Goes up with each search, so that the same words can be searched for again. */
	searches?: number;
	/** Music: Now playing is open. */
	now?: boolean;
}

export class LibraryOpener implements OpenResolver {
	readonly takes = ["search", "item"] as const;

	constructor(
		private readonly library: SearchedLibrary,
		/** What there is in it, what the app is most for first. */
		private readonly finds: PlayingKind[],
		private readonly capabilities: CapabilityStore,
		private readonly queries: QueryService,
		private readonly clock: Clock,
		/** The instances that an app takes a capability from, when it is not the default. */
		private readonly sourcesOf: (
			configured: string,
		) => Record<string, string[]> | undefined,
	) {}

	/** Not every library has a search; one without says so. */
	searchOffer(configured: string): SearchOffer | undefined {
		return this.features(configured)?.search
			? { finds: this.finds }
			: undefined;
	}

	resolve({
		configured,
		search,
		item,
	}: Parameters<OpenResolver["resolve"]>[0]): Opening {
		if (item)
			return { name: item.name, snapshot: (at) => on(at, { item: item.id }) };
		const features = this.features(configured);
		if (!features)
			throw new CommandError("unavailable", "It cannot be read right now", {
				app: configured,
			});
		const text = search?.trim();
		if (!text || !features.search)
			throw new CommandError("unsupported-args", "It cannot be searched");
		return {
			name: text,
			snapshot: (at) =>
				on(at, {
					tab: "search",
					search: text,
					searches: ((at as LibrarySnapshot | undefined)?.searches ?? 0) + 1,
				}),
			after: () => this.found(configured, text),
		};
	}

	/** How a search goes that the app has begun. */
	private async found(configured: string, text: string) {
		const answer = await soon(
			this.clock,
			this.queries.query(
				this.library,
				LIBRARY_SEARCH[this.library],
				searchFor(text),
				undefined,
				this.sourcesOf(configured)?.[this.library],
			),
		);
		if (!answer) return { search: "running" as const };
		if (!answer.ok) return { search: "failed" as const };
		const { items } = answer.result as { items: unknown[] };
		return items.length ? {} : { search: "nothing" as const };
	}

	/** What the library of an app can do; nothing while there is none. */
	private features(configured: string): { search: boolean } | undefined {
		const sources = this.sourcesOf(configured)?.[this.library];
		const from = sources
			? sources[0]
			: this.capabilities.selectedProvider(this.library);
		const entry = from && this.capabilities.publicEntry(this.library, from);
		if (!entry) return undefined;
		const { features } = entry.data as { features?: { search?: boolean } };
		return { search: features?.search !== false };
	}
}

/** On something else, with what the app keeps besides: the speaker someone chose. */
function on(at: unknown, to: LibrarySnapshot): LibrarySnapshot {
	const { item: _item, now: _now, ...rest } = (at ?? {}) as LibrarySnapshot;
	return { ...rest, ...to };
}
