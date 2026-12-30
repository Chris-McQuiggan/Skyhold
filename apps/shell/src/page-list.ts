/**
 * What a web app's page lists (ADR-050), read as a screen reader has it: the browser describes a page as
 * headings, links and text, in the order that they are read out. That follows what a person is told, so
 * it changes less than how the page is built.
 *
 * An item is a link in a heading, to the address of an item. Other links to one are something else: an
 * advert, a moment of a video, a picture beside its title. What a row keeps out of sight at the side is
 * left out too, so that "the second one" is the one that a person counts. What is further down is not:
 * it comes later, as it does on the page.
 *
 * Describing a page takes the browser some work, so a page is read only while the core asks for it: often
 * until it lists something, then less and less, and not at all once it is left alone.
 */
import { aboutItem, type WebItemPages, type WebLink } from "@skyhold/core";
import type { Debugger, WebContents } from "electron";

/** A page that has nothing yet, or was just touched, is read this soon. */
const SOON_MS = 500;
/** It is left alone this long after it was last touched or changed. */
const REST_MS = 15_000;
/** The part of the time that reading takes at most: one in this many. */
const SHARE = 6;
/** A page that does not answer by then is not waited for. */
const GIVE_UP_MS = 5_000;

/** One entry of the browser's description, as the DevTools protocol has it. */
export interface AXNode {
	nodeId: string;
	parentId?: string;
	childIds?: string[];
	ignored?: boolean;
	backendDOMNodeId?: number;
	role?: { value?: unknown };
	name?: { value?: unknown };
	properties?: Array<{ name: string; value?: { value?: unknown } }>;
}

const nameOf = (node: AXNode) => String(node.name?.value ?? "");
const urlOf = (node: AXNode) =>
	String(node.properties?.find((p) => p.name === "url")?.value?.value ?? "");

/** The links to items in a page's description, in the order that they are read, each with its node. */
export function itemLinks(
	nodes: AXNode[],
	isItem: (url: string) => boolean,
): Array<WebLink & { node?: number }> {
	const byId = new Map(nodes.map((node) => [node.nodeId, node]));
	const childrenOf = ({ childIds = [] }: AXNode) =>
		childIds.flatMap((id) => byId.get(id) ?? []);
	// A link may be named by more than it shows, such as how long the video is.
	const textIn = (node: AXNode): string[] =>
		node.role?.value === "StaticText"
			? [nameOf(node)]
			: childrenOf(node).flatMap(textIn);
	const found: Array<WebLink & { node?: number }> = [];
	const visit = (node: AXNode, heading: boolean): void => {
		if (node.role?.value === "link" && !node.ignored) {
			const url = urlOf(node);
			if (heading && isItem(url))
				found.push({
					url,
					name: textIn(node).join(" ").trim() || nameOf(node),
					node: node.backendDOMNodeId,
				});
			return;
		}
		const under = heading || node.role?.value === "heading";
		for (const child of childrenOf(node)) visit(child, under);
	};
	for (const node of nodes) if (node.parentId === undefined) visit(node, false);
	return found;
}

/** Whether at least half of something is within the page's width. */
async function isInSight(
	page: Debugger,
	node: number | undefined,
	width: number,
): Promise<boolean> {
	try {
		const { quads } = (await page.sendCommand("DOM.getContentQuads", {
			backendNodeId: node,
		})) as { quads: number[][] };
		const across = (quads[0] ?? []).filter((_, i) => i % 2 === 0);
		if (!across.length) return false;
		const [left, right] = [Math.min(...across), Math.max(...across)];
		const shown = Math.min(right, width) - Math.max(left, 0);
		return shown > 0 && shown >= (right - left) / 2;
	} catch {
		// It has no place in the page, or has gone from it.
		return false;
	}
}

/** The items that a page lists, from the top. Throws when it cannot be read now. */
export async function readList(
	wc: WebContents,
	pages: WebItemPages,
): Promise<WebLink[]> {
	const page = wc.debugger;
	const site = wc.getURL();
	page.attach("1.3");
	// What was asked of the page is then refused.
	const late = setTimeout(() => page.detach(), GIVE_UP_MS);
	try {
		const { nodes } = (await page.sendCommand(
			"Accessibility.getFullAXTree",
		)) as { nodes: AXNode[] };
		const links = itemLinks(
			nodes,
			(url) => aboutItem(url, site, pages) !== undefined,
		);
		if (!links.length) return [];
		const { cssLayoutViewport } = (await page.sendCommand(
			"Page.getLayoutMetrics",
		)) as { cssLayoutViewport: { clientWidth: number } };
		const inSight = await Promise.all(
			links.map(({ node }) =>
				isInSight(page, node, cssLayoutViewport.clientWidth),
			),
		);
		return links.flatMap(({ url, name }, i) =>
			inSight[i] ? [{ url, name }] : [],
		);
	} finally {
		clearTimeout(late);
		if (page.isAttached()) page.detach();
	}
}

export interface ListReaderOptions {
	wc: WebContents;
	/** What to look for now; nothing while nobody wants to know. */
	wanted: () => WebItemPages | undefined;
	/** What the page at this address lists. */
	onRead: (page: string, links: WebLink[]) => void;
}

/** Keeps what a page lists up to date, for as long as that is wanted. */
export class ListReader {
	private timer: ReturnType<typeof setTimeout> | undefined;
	private reading = false;
	private stirredAt = 0;

	constructor(private readonly o: ListReaderOptions) {}

	/** The page may list something else now: it is another one, was touched, or is on the screen again. */
	stir(): void {
		this.stirredAt = Date.now();
		if (!this.reading) this.readIn(SOON_MS);
	}

	stop(): void {
		clearTimeout(this.timer);
		this.stirredAt = -Infinity;
	}

	private readIn(ms: number): void {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => void this.read(), ms);
	}

	private async read(): Promise<void> {
		const { wc, wanted, onRead } = this.o;
		const pages = wanted();
		if (!pages || wc.isDestroyed() || wc.isCrashed()) return;
		const began = Date.now();
		const page = wc.getURL();
		let links: WebLink[] = [];
		this.reading = true;
		try {
			links = await readList(wc, pages);
			onRead(page, links);
		} catch {
			// It is between two pages, or someone looks into it with the developer tools.
		}
		this.reading = false;
		const now = Date.now();
		const quiet = now - this.stirredAt;
		if (quiet < REST_MS)
			this.readIn(
				Math.max(
					SOON_MS,
					(now - began) * (SHARE - 1),
					links.length ? quiet : 0,
				),
			);
	}
}
