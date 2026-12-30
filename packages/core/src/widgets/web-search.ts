/**
 * Searching a web app's own site (ADR-050). An app whose declaration says how (`search`) opens on the
 * page that lists what is found. While that is on the screen, the shell reads the list from it, so that
 * someone can ask for one of those by voice, which then plays.
 *
 * The list belongs to the page: it is kept in memory only, and is gone once the page is another one. It
 * is a page's text, so nothing in it is trusted (ADR-041): a name is only something to choose by, and an
 * address is followed only if it is that of an item at the site. None of it is logged.
 */
import {
	isSafeId,
	normaliseText,
	type VoiceNamed,
	type VoiceOpened,
	type WebAddress,
	type WebWidgetDecl,
} from "@skyhold/sdk";
import type { Clock } from "../clock";
import { CommandError } from "../commands/registry";
import { MAX_RESULTS } from "../services/results";
import { SLOW_SEARCH_MS } from "../services/search";
import type { Opening, OpenResolver } from "./model";
import type { WebReport, WebStatus } from "./web";

/** Someone who asked for the first thing found to play waits this long to hear what that is. */
export const SLOW_PLAY_MS = 3500;
/** What was asked for may still be found, and then plays, this long after. */
export const FOUND_LATE_MS = 15_000;
/** A page that lists nothing this long after it was loaded cannot be read. */
export const UNREAD_MS = 1000;

const MAX_NAME = 200;
const MAX_ID = 100;

/** A link that the shell read from a page. */
export interface WebLink {
	url: string;
	name: string;
}

/** What tells the links to the items of a site from its others. */
export type WebItemPages = Pick<
	NonNullable<WebWidgetDecl["search"]>,
	"item" | "itemPaths"
>;

/** One of the things that a page lists. The same one may be there twice, as a mix that begins with it. */
export interface WebItem extends VoiceNamed {
	/** Where it plays. */
	url: string;
	/** What that page is about. */
	about: string;
	/** It is the sort of thing to play unseen. */
	usual: boolean;
}

/** What came of a search, as far as the page tells. */
type Found = Pick<VoiceOpened, "playing" | "search"> & { name?: string };

/** Somebody who asked for a search waits for what the page lists. */
interface Look {
	/** The first of it is to play. */
	play: boolean;
	/** The page before was left. Until then it is what the shell may still read. */
	arrived: boolean;
	/** Whoever asked has had an answer, so that anything will do. */
	late: boolean;
	answer: (found: Found) => void;
	timer: unknown;
}

/** What a search needs of the web apps. */
export interface SearchedApps {
	declOf(configured: string): WebWidgetDecl | undefined;
	/** The open widget of an app. */
	openOf(configured: string): string | undefined;
	/** Go to one of the things a page lists, and play it. */
	play(widgetId: string, item: WebItem): void;
	/** The same, for one that the app has just been opened on. */
	start(widgetId: string, item: WebItem): void;
}

/** What the page at an address of a site is about: the words searched for, or which item it is. */
export function aboutOf(
	url: string | null | undefined,
	site: string,
	{ path, param }: WebAddress,
): string | undefined {
	try {
		const { origin, pathname, searchParams } = new URL(url ?? "");
		return origin === new URL(site).origin && pathname === path
			? searchParams.get(param)?.trim() || undefined
			: undefined;
	} catch {
		return undefined;
	}
}

/** The page of a site that is about something. */
function pageAbout(
	site: string,
	{ path, param }: WebAddress,
	about: string,
): string {
	const url = new URL(path, site);
	url.searchParams.set(param, about);
	return url.toString();
}

/** Whether an address is the page where a web app lists what a search found. */
export const listsAt = (
	{ search, startUrl }: WebWidgetDecl,
	url: string | undefined,
): boolean => !!search && aboutOf(url, startUrl, search.results) !== undefined;

/** Which item of a site an address is for; none when it is for something else. */
export function aboutItem(
	url: string | null | undefined,
	site: string,
	{ item, itemPaths = [] }: WebItemPages,
): string | undefined {
	const about = aboutOf(url, site, item);
	if (about !== undefined || !itemPaths.length) return about;
	try {
		const { origin, pathname } = new URL(url ?? "");
		const path = itemPaths.find((begin) => pathname.startsWith(begin));
		const rest = path && pathname.slice(path.length);
		return rest && !rest.includes("/") && origin === new URL(site).origin
			? rest
			: undefined;
	} catch {
		return undefined;
	}
}

/** Which of its items a web app's page shows; none when it shows something else. */
export const itemAt = (
	{ search, startUrl }: WebWidgetDecl,
	url: string | null | undefined,
): string | undefined => search && aboutItem(url, startUrl, search);

export class WebSearch implements OpenResolver {
	readonly takes = ["search", "item", "play"] as const;
	/** What an app lists for someone to choose from; nothing once its page is another one. */
	onListed: (widgetId: string, items: VoiceNamed[]) => void = () => {};
	private readonly listed = new Map<string, WebItem[]>();
	private readonly looks = new Map<string, Look>();
	/** When the page of an app was loaded; none while one loads. */
	private readonly loadedAt = new Map<string, number>();

	constructor(
		private readonly clock: Clock,
		private readonly apps: SearchedApps,
	) {}

	searchOffer(configured: string) {
		const search = this.apps.declOf(configured)?.search;
		return search && { finds: [search.finds], plays: true as const };
	}

	resolve({
		configured,
		search,
		item,
		play,
	}: Parameters<OpenResolver["resolve"]>[0]): Opening {
		if (item) {
			const at = this.apps.openOf(configured);
			const chosen = this.listed
				.get(at ?? "")
				?.find(({ id }) => id === item.id);
			if (!chosen)
				throw new CommandError("not-listed", "That is not on the screen");
			return {
				name: chosen.name,
				playing: true,
				restart: true,
				snapshot: () => ({ url: chosen.url }),
				after: (widgetId) => {
					this.apps.start(widgetId, chosen);
					return Promise.resolve({});
				},
			};
		}
		const decl = this.apps.declOf(configured);
		const words = search?.trim();
		if (!words || !decl?.search)
			throw new CommandError("unsupported-args", "It cannot be searched");
		const url = pageAbout(decl.startUrl, decl.search.results, words);
		return {
			name: words,
			restart: true,
			snapshot: () => ({ url }),
			after: (widgetId) => this.look(widgetId, play === true),
		};
	}

	/** Wait for what the page lists, for as long as someone who asked by voice does. */
	private look(widgetId: string, play: boolean): Promise<Found> {
		this.settle(widgetId, { search: "running" });
		this.list(widgetId, []);
		this.loadedAt.delete(widgetId);
		return new Promise((answer) => {
			const late = () => {
				look.late = true;
				if (this.found(widgetId)) return;
				const loadedAt = this.loadedAt.get(widgetId) ?? Infinity;
				const unread = this.clock.now() - loadedAt >= UNREAD_MS;
				answer({ search: unread ? "unread" : "running" });
				if (!play) this.looks.delete(widgetId);
				else
					look.timer = this.clock.setTimeout(
						() => this.looks.delete(widgetId),
						FOUND_LATE_MS - SLOW_PLAY_MS,
					);
			};
			const look: Look = {
				play,
				arrived: false,
				late: false,
				answer,
				timer: this.clock.setTimeout(
					late,
					play ? SLOW_PLAY_MS : SLOW_SEARCH_MS,
				),
			};
			this.looks.set(widgetId, look);
		});
	}

	/** Nobody waits for a page's list any more. Whoever has had no answer gets this one. */
	private settle(widgetId: string, found: Found): void {
		const look = this.looks.get(widgetId);
		if (!look) return;
		this.looks.delete(widgetId);
		this.clock.clearTimeout(look.timer);
		look.answer(found);
	}

	/** What the shell read of the page an app shows, from the top. */
	read(widgetId: string, decl: WebWidgetDecl, links: WebLink[]): void {
		const items = itemsOf(decl, links);
		const before = this.listed.get(widgetId) ?? [];
		if (JSON.stringify(items) !== JSON.stringify(before))
			this.list(widgetId, items);
		this.found(widgetId);
	}

	/** Whether what the page lists now is what somebody waits for. They get it. */
	private found(widgetId: string): boolean {
		const look = this.looks.get(widgetId);
		const items = this.listed.get(widgetId) ?? [];
		const first =
			look?.play && !look.late ? items.find(({ usual }) => usual) : items[0];
		if (!look?.arrived || !first) return false;
		if (look.play) {
			this.settle(widgetId, { name: first.name, playing: true });
			this.apps.play(widgetId, first);
		} else this.settle(widgetId, {});
		return true;
	}

	private list(widgetId: string, items: WebItem[]): void {
		if (items.length) this.listed.set(widgetId, items);
		else this.listed.delete(widgetId);
		this.onListed(
			widgetId,
			items.map(({ id, name }) => ({ id, name })),
		);
	}

	/** What the shell says of an app's page: another page, or one that was loaded or could not be. */
	seen(
		widgetId: string,
		decl: WebWidgetDecl,
		{ url, loading, failed, crashed }: WebReport,
		before: WebStatus,
	): void {
		if (loading === true) this.loadedAt.delete(widgetId);
		if (loading === false) this.loadedAt.set(widgetId, this.clock.now());
		if (failed || crashed) this.settle(widgetId, { search: "failed" });
		if (url === undefined) return;
		const look = this.looks.get(widgetId);
		if (look) look.arrived = true;
		// Someone has chosen one by touch before the hub could.
		if (itemAt(decl, url)) this.settle(widgetId, {});
		if (url !== before.url && this.listed.has(widgetId))
			this.list(widgetId, []);
	}

	/** The apps that are open, with a page: what any other one listed is gone. */
	keep(isOpen: (widgetId: string) => boolean): void {
		for (const id of [...this.looks.keys()])
			if (!isOpen(id)) this.settle(id, { search: "running" });
		for (const id of [...this.listed.keys()])
			if (!isOpen(id)) this.list(id, []);
		for (const id of [...this.loadedAt.keys()])
			if (!isOpen(id)) this.loadedAt.delete(id);
	}
}

/** The items among a page's links, each with its name as text of one line. */
function itemsOf(decl: WebWidgetDecl, links: WebLink[]): WebItem[] {
	const { startUrl, search } = decl;
	if (!search) return [];
	const times = new Map<string, number>();
	return links
		.flatMap(({ url, name }): WebItem[] => {
			const about = itemAt(decl, url);
			const called = normaliseText(name, "text", MAX_NAME)
				.replace(/\s+/g, " ")
				.trim();
			if (!about || !isSafeId(about, MAX_ID) || !called) return [];
			const time = (times.get(about) ?? 0) + 1;
			times.set(about, time);
			const usual = aboutOf(url, startUrl, search.item) !== undefined;
			return [
				{
					id: time > 1 ? `${about}/${time}` : about,
					name: called,
					// The page's own link to one also says what comes after it, such as a mix.
					url: usual ? url : pageAbout(startUrl, search.item, about),
					about,
					usual,
				},
			];
		})
		.slice(0, MAX_RESULTS);
}
