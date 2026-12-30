import type { WebContents } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { itemLinks, ListReader, readList, type AXNode } from "../src/page-list";

const SITE = "https://www.tube.example";
const PAGE = `${SITE}/results?q=bikes`;
const PAGES = {
	item: { path: "/watch", param: "v" },
	itemPaths: ["/shorts/"],
};

/** Something on a page, as it is written here: its role, its name, what it links to and what is in it. */
interface Part {
	role: string;
	name?: string;
	url?: string;
	/** Where it is across the page, from its left to its right; without a place when it has none. */
	at?: [left: number, right: number];
	ignored?: boolean;
	in?: Part[];
}
const text = (name: string): Part => ({ role: "StaticText", name });
const link = (path: string, name: string, more: Partial<Part> = {}): Part => ({
	role: "link",
	name: `${name} 12 minutes`,
	url: SITE + path,
	at: [100, 600],
	in: [text(name)],
	...more,
});
const heading = (...parts: Part[]): Part => ({
	role: "heading",
	name: "A heading",
	in: parts,
});

/** The browser's description of a page: every node by itself, in no order, with its place by its number. */
function described(...parts: Part[]) {
	const nodes: AXNode[] = [];
	const places = new Map<number, Part["at"]>();
	const add = (part: Part, parentId?: string): string => {
		const backendDOMNodeId = nodes.length + 1;
		const node: AXNode = {
			nodeId: `n${backendDOMNodeId}`,
			parentId,
			backendDOMNodeId,
			ignored: part.ignored ?? false,
			role: { value: part.role },
			name: { value: part.name },
			properties: [
				{ name: "focusable", value: { value: true } },
				...(part.url ? [{ name: "url", value: { value: part.url } }] : []),
			],
		};
		nodes.push(node);
		places.set(backendDOMNodeId, part.at);
		node.childIds = (part.in ?? []).map((child) => add(child, node.nodeId));
		return node.nodeId;
	};
	add({ role: "RootWebArea", name: "Tube", in: parts });
	return { nodes: nodes.reverse(), places };
}

const RESULTS = [
	link("/", "Home"),
	// An advert leads elsewhere, and a channel is no video.
	heading(link("/ads?to=/watch?v=x", "Buy a bike")),
	heading(link("/@bikes", "Bikes")),
	{
		role: "generic",
		ignored: true,
		in: [
			// The picture and a moment of a video are links to it as well.
			link("/watch?v=v1", "A picture"),
			heading(link("/watch?v=v1&pp=x", "Fix a puncture")),
			link("/watch?v=v1&t=60", "At one minute"),
		],
	},
	{
		role: "generic",
		in: [
			heading(link("/watch?v=v2", "Brakes")),
			// A row that goes on to the side.
			heading(link("/watch?v=v3", "Half to be seen", { at: [800, 1200] })),
			heading(link("/watch?v=v4", "Hardly to be seen", { at: [900, 1400] })),
			heading(link("/watch?v=v5", "Not to be seen", { at: [1400, 1900] })),
			heading(link("/watch?v=v6", "Gone", { at: undefined })),
		],
	},
	heading(link("/watch?v=v7", "", { name: "Only named", in: [] })),
	heading(link("/shorts/v8", "A short one")),
];

/** A page whose browser answers for it. */
function fakePage(...parts: Part[]) {
	const { nodes, places } = described(...parts);
	let attached = false;
	const page = {
		url: PAGE,
		gone: false,
		nodes,
		/** What asking for the description waits for. */
		slow: undefined as Promise<void> | undefined,
		debugger: {
			isAttached: () => attached,
			attach: vi.fn(() => {
				if (attached) throw new Error("Another debugger is there");
				attached = true;
			}),
			detach: vi.fn(() => {
				attached = false;
				page.refuse?.(new Error("detached"));
			}),
			sendCommand: vi.fn(async (method: string, params?: object) => {
				switch (method) {
					case "Accessibility.getFullAXTree":
						if (page.slow)
							await Promise.race([
								page.slow,
								new Promise((_, reject) => (page.refuse = reject)),
							]);
						return { nodes: page.nodes };
					case "Page.getLayoutMetrics":
						return { cssLayoutViewport: { clientWidth: 1000 } };
					case "DOM.getContentQuads": {
						const { backendNodeId } = params as { backendNodeId: number };
						const at = places.get(backendNodeId);
						if (!at) throw new Error("Could not compute content quads.");
						const [left, right] = at;
						return { quads: [[left, 5, right, 5, right, 9, left, 9]] };
					}
					default:
						throw new Error(method);
				}
			}),
		},
		refuse: undefined as ((e: Error) => void) | undefined,
		getURL: () => page.url,
		isDestroyed: () => page.gone,
		isCrashed: () => false,
	};
	return { page, wc: page as unknown as WebContents };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("what a page lists (ADR-050)", () => {
	it("is its headings that are links to an item, as they are read out", () => {
		const { nodes } = described(...RESULTS);
		const found = itemLinks(nodes, (url) => /watch.v=|shorts/.test(url));
		expect(
			found.map(({ url, name }) => [url.slice(SITE.length), name]),
		).toEqual([
			["/ads?to=/watch?v=x", "Buy a bike"],
			["/watch?v=v1&pp=x", "Fix a puncture"],
			["/watch?v=v2", "Brakes"],
			["/watch?v=v3", "Half to be seen"],
			["/watch?v=v4", "Hardly to be seen"],
			["/watch?v=v5", "Not to be seen"],
			["/watch?v=v6", "Gone"],
			["/watch?v=v7", "Only named"],
			["/shorts/v8", "A short one"],
		]);
		expect(itemLinks([], () => true)).toEqual([]);
	});

	it("leaves out what leads elsewhere, and what a row keeps out of sight at the side", async () => {
		const { page, wc } = fakePage(...RESULTS);
		expect((await readList(wc, PAGES)).map(({ name }) => name)).toEqual([
			"Fix a puncture",
			"Brakes",
			"Half to be seen",
			"Only named",
			"A short one",
		]);
		expect(page.debugger.isAttached()).toBe(false);
	});

	it("asks for no more than the description of a page that lists nothing", async () => {
		const { page, wc } = fakePage(link("/", "Home"));
		expect(await readList(wc, PAGES)).toEqual([]);
		expect(page.debugger.sendCommand.mock.calls).toEqual([
			["Accessibility.getFullAXTree"],
		]);
		expect(page.debugger.isAttached()).toBe(false);
	});

	it("lets go of a page that does not answer, or that fails", async () => {
		const { page, wc } = fakePage(...RESULTS);
		page.slow = new Promise(() => {});
		const never = readList(wc, PAGES).catch((e: Error) => e.message);
		await vi.advanceTimersByTimeAsync(5000);
		expect(await never).toBe("detached");
		expect(page.debugger.isAttached()).toBe(false);
		page.slow = Promise.reject(new Error("between two pages"));
		await expect(readList(wc, PAGES)).rejects.toThrow("between two pages");
		expect(page.debugger.isAttached()).toBe(false);
	});
});

describe("keeping up with what a page lists", () => {
	function reading(...parts: Part[]) {
		const { page, wc } = fakePage(...parts);
		let pages: typeof PAGES | undefined = PAGES;
		const onRead =
			vi.fn<(page: string, links: Array<{ name: string }>) => void>();
		const list = new ListReader({ wc, wanted: () => pages, onRead });
		return {
			page,
			list,
			onRead,
			want: (wanted: boolean) => (pages = wanted ? PAGES : undefined),
			/** How often it is read in this time. */
			reads: async (ms: number) => {
				page.debugger.attach.mockClear();
				await vi.advanceTimersByTimeAsync(ms);
				return page.debugger.attach.mock.calls.length;
			},
		};
	}

	it("reads it soon after it changed or was touched, and less and less until it rests", async () => {
		const { list, onRead, reads } = reading(...RESULTS);
		expect(await reads(20_000)).toBe(0);
		list.stir();
		expect(await reads(499)).toBe(0);
		expect(await reads(1)).toBe(1);
		expect(onRead).toHaveBeenCalledWith(
			PAGE,
			expect.arrayContaining([{ url: `${SITE}/watch?v=v2`, name: "Brakes" }]),
		);
		// After one second, two, four, eight and sixteen.
		expect(await reads(3500)).toBe(3);
		expect(await reads(12_000)).toBe(2);
		expect(await reads(60_000)).toBe(0);
		list.stir();
		expect(await reads(500)).toBe(1);
		list.stop();
		expect(await reads(20_000)).toBe(0);
	});

	it("keeps looking at a page that has nothing yet", async () => {
		const { page, list, reads } = reading(link("/", "Home"));
		list.stir();
		expect(await reads(10_000)).toBe(20);
		page.nodes = [];
		expect(await reads(60_000)).toBe(10);
	});

	it("reads only while that is wanted, and of a page that is there", async () => {
		const { page, list, want, reads } = reading(...RESULTS);
		want(false);
		list.stir();
		expect(await reads(5000)).toBe(0);
		want(true);
		list.stir();
		expect(await reads(600)).toBe(1);
		page.gone = true;
		expect(await reads(5000)).toBe(0);
	});

	it("takes only a part of the time, and forgets no change meanwhile", async () => {
		const { page, list, onRead, reads } = reading(...RESULTS);
		page.slow = new Promise((done) => setTimeout(done, 1500));
		list.stir();
		expect(await reads(600)).toBe(1);
		// While it is being read.
		list.stir();
		await vi.advanceTimersByTimeAsync(900);
		expect(onRead).toHaveBeenCalledTimes(1);
		page.slow = undefined;
		// It took a second, so the next five are not for this.
		expect(await reads(4900)).toBe(0);
		expect(await reads(200)).toBe(1);
		list.stop();
	});

	it("tries again when a page is between two addresses", async () => {
		const { page, list, onRead, reads } = reading(...RESULTS);
		page.debugger.attach.mockImplementationOnce(() => {
			throw new Error("Someone looks into it");
		});
		list.stir();
		expect(await reads(500)).toBe(1);
		expect(onRead).not.toHaveBeenCalled();
		expect(await reads(500)).toBe(1);
		expect(onRead).toHaveBeenCalledOnce();
		list.stop();
	});
});
