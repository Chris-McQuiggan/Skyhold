import {
	createCore,
	inProcessLauncher,
	MemoryDocumentStore,
	type Core,
} from "@skyhold/core";
import type {
	SpokenDetail,
	SpokenHistoryEntry,
	SpokenItem,
	SpokenLibraryState,
	SpokenShelf,
} from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createAudiobookshelfPlugin,
	type AudiobookshelfDeps,
} from "../src/plugin";
import {
	ADMIN_KEY,
	AUDIO_A,
	AUDIO_B,
	BASE,
	expiringKey,
	fakeAbs,
	KEY,
	REVOKED_KEY,
	type FakeAbs,
} from "./fake-abs";

let cleanup: Array<() => void> = [];
afterEach(() => {
	cleanup.forEach((f) => f());
	cleanup = [];
});
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const ui = { channel: "ui", source: "ui" } as const;

interface Instance {
	id: string;
	key?: string;
	settings?: Record<string, unknown>;
}

async function start(
	options: {
		fake?: FakeAbs;
		instances?: Instance[];
		deps?: AudiobookshelfDeps;
		store?: MemoryDocumentStore;
	} = {},
) {
	const fake = options.fake ?? fakeAbs();
	const intervals: Array<() => void> = [];
	const logs: string[] = [];
	const core = createCore({
		persistDelayMs: 1,
		...(options.store ? { store: options.store } : {}),
		logSink: (line) => void logs.push(JSON.stringify(line)),
		pluginLauncher: inProcessLauncher(
			{
				audiobookshelf: () =>
					createAudiobookshelfPlugin({
						fetch: fake.fetch,
						setInterval: (fn) => {
							intervals.push(fn);
							return intervals.length;
						},
						clearInterval: () => {},
						disk: false,
						...options.deps,
					}),
			},
			{ media: true },
		),
	});
	core.start();
	for (const i of options.instances ?? [{ id: "sam" }])
		core.plugins.add({
			instanceId: i.id,
			pluginId: "audiobookshelf",
			entry: "in-process",
			settings: { url: BASE, widgetName: "Sam's books", ...i.settings },
			credentials: { apiKey: i.key ?? KEY },
			grants: [],
			dataDir: "",
		});
	cleanup.push(() => core.stop());
	await settle();
	return { core, fake, intervals, logs };
}

const entry = <T>(core: Core, instance: string, capability: string) =>
	(
		core.state.get(`plugins.byInstance.${instance}.${capability}`) as
			{ data: T } | undefined
	)?.data;
const status = (core: Core, instance = "sam") =>
	core.state.get(`plugins.instances.${instance}`) as {
		status: string;
		reason?: string;
	};
const query = async <T>(core: Core, name: string, params: unknown) => {
	const r = await core.queries.query("spoken.library", name, params);
	if (!r.ok)
		throw new Error(`${name}: ${r.error.code} ${r.error.reason ?? ""}`);
	return r.result as T;
};
const fetchMedia = async (core: Core, url: string, range?: string) => {
	const res = await core.media.fetch({
		path: url,
		method: "GET",
		...(range ? { range } : {}),
	});
	const out: number[] = [];
	for await (const c of res.body ?? []) out.push(...c);
	return { res, bytes: Uint8Array.from(out) };
};

describe("Audiobookshelf plugin: connection and keys (D6)", () => {
	it("acts as the person with their key and publishes their library", async () => {
		const { core, fake, logs } = await start();
		expect(status(core).status).toBe("ok");
		expect(
			entry<SpokenLibraryState>(core, "sam", "spoken.library"),
		).toMatchObject({
			owner: "sam",
			categories: ["audiobook", "author", "series", "podcast"],
			features: { search: true },
		});
		expect(fake.auth.filter((a) => a).every((a) => a === `Bearer ${KEY}`)).toBe(
			true,
		);
		// The key, the legacy token in /api/me and titles never reach the logs.
		const all = logs.join("\n");
		expect(all).not.toContain(KEY);
		expect(all).not.toContain("legacy-token-not-real");
		expect(all).not.toContain("Hobbit");
		// A configured widget for the person (D3) and the web widget.
		const hello = core.state.get("plugins.instances.sam") as {
			widgets?: unknown[];
			webWidgets?: unknown[];
		};
		expect(hello.widgets).toEqual([
			expect.objectContaining({
				type: "listen",
				name: "Sam's books",
				capabilities: ["spoken.library"],
			}),
		]);
		expect(hello.webWidgets).toEqual([
			expect.objectContaining({
				key: "audiobookshelf",
				startUrl: `${BASE}/`,
				scope: { kind: "domain", host: "books.test" },
				media: true,
			}),
		]);
	});

	it("offers no web widget for a child's instance", async () => {
		const { core } = await start({
			instances: [{ id: "kid", settings: { child: true } }],
		});
		expect(
			(core.state.get("plugins.instances.kid") as { webWidgets?: unknown[] })
				.webWidgets ?? [],
		).toEqual([]);
	});

	it("warns about an administrator's key and a key that expires soon", async () => {
		const now = Date.parse("2026-11-27T12:00:00Z");
		const { core } = await start({
			instances: [
				{ id: "admin", key: ADMIN_KEY },
				{ id: "soon", key: expiringKey(now + 10 * 86_400_000) },
				{ id: "later", key: expiringKey(now + 90 * 86_400_000) },
				{ id: "both", key: expiringKey(now + 10 * 86_400_000, true) },
			],
			deps: { now: () => now },
		});
		expect(status(core, "admin")).toMatchObject({
			status: "ok",
			reason: expect.stringContaining(
				"administrator rights; the hub needs only listening access",
			),
			visibility: "admin",
		});
		expect(core.state.get("health.items")["plugin:admin"]).toMatchObject({
			status: "ok",
			reason: expect.stringContaining(
				"administrator rights; the hub needs only listening access",
			),
			visibility: "admin",
		});
		// An administrator's key that expires soon: the expiry shows on the panel, on its own.
		expect(status(core, "both")).toMatchObject({
			status: "degraded",
			reason: "sam's Audiobookshelf key expires on 2026-12-07",
			visibility: "display",
		});
		expect(status(core, "soon")).toMatchObject({
			status: "degraded",
			reason: "sam's Audiobookshelf key expires on 2026-12-07",
			visibility: "display",
		});
		expect(status(core, "later").status).toBe("ok");
		// Until then it works: a panel for two people keeps showing the same one's books.
		for (const id of ["admin", "soon", "later", "both"])
			expect(
				core.state.get(`plugins.byInstance.${id}.spoken.library`),
			).toMatchObject({ stale: false });
	});

	it("reports a rejected key as down for that person only", async () => {
		const { core, fake } = await start({
			instances: [{ id: "sam" }, { id: "alex", key: REVOKED_KEY }],
		});
		expect(status(core, "alex")).toMatchObject({
			status: "down",
			reason: expect.stringContaining("key no longer works"),
		});
		expect(status(core, "sam").status).toBe("ok");
		const before = fake.calls.length;
		await settle();
		expect(fake.calls.length).toBe(before);
	});

	it("refuses a server older than the minimum", async () => {
		const fake = fakeAbs();
		fake.version = "2.36.0";
		const { core } = await start({ fake });
		expect(status(core)).toMatchObject({
			status: "down",
			reason: expect.stringContaining("2.37.1"),
		});
	});

	it("is degraded while the server is unreachable and reconnects when it returns", async () => {
		const fake = fakeAbs();
		fake.offline = true;
		const { core, intervals } = await start({ fake });
		expect(status(core)).toMatchObject({
			status: "degraded",
			reason: "Audiobookshelf unavailable",
		});
		fake.offline = false;
		for (const f of intervals) f();
		await settle();
		expect(status(core).status).toBe("ok");
		expect(
			entry<SpokenLibraryState>(core, "sam", "spoken.library")?.owner,
		).toBe("sam");
	});
});

describe("Audiobookshelf plugin: browsing", () => {
	it("puts progress first on home, then next in series, newest episodes and recently added", async () => {
		const { core } = await start();
		const { shelves } = await query<{ shelves: SpokenShelf[] }>(
			core,
			"spoken.home",
			{},
		);
		expect(shelves.map((s) => s.kind)).toEqual([
			"continue",
			"next-in-series",
			"newest-episodes",
			"recently-added",
		]);
		expect(shelves[0]!.items[0]).toMatchObject({
			id: "sam/book-1",
			title: "The Hobbit",
			progress: { positionSec: 1200, finished: false },
		});
		// Next in series carries the series it continues.
		expect(shelves[1]!.items[0]!.series).toEqual([
			{ id: "sam/series:se-1", name: "Middle-earth", sequence: "2" },
		]);
		expect(shelves[1]!.items[0]!.title).toBe("The Two Towers");
		expect(shelves[2]!.items.map((i) => i.id)).toEqual([
			"sam/pod-1/ep-2",
			"sam/pod-1/ep-1",
		]);
		// Covers only through the media path: no server URL reaches a consumer.
		expect(JSON.stringify(shelves)).not.toContain("books.test");
		const cover = shelves[0]!.items[0]!.cover!.small;
		const { res, bytes } = await fetchMedia(core, cover);
		expect(res.status).toBe(200);
		expect(bytes[0]).toBe(0xff);
	});

	it("lists books, authors, series and podcasts, with finished as a filter", async () => {
		const { core } = await start();
		const books = await query<{ items: SpokenItem[] }>(core, "spoken.list", {
			kind: "audiobook",
			sort: "added",
		});
		expect(books.items.map((i) => i.title)).toEqual([
			"Lossless",
			"The Two Towers",
			"The Hobbit",
		]);
		const authors = await query<{ items: SpokenItem[] }>(core, "spoken.list", {
			kind: "author",
		});
		expect(authors.items[0]).toMatchObject({
			id: "sam/author:au-1",
			kind: "author",
			count: 2,
		});
		const series = await query<{ items: SpokenItem[] }>(core, "spoken.list", {
			kind: "series",
		});
		expect(series.items[0]).toMatchObject({
			id: "sam/series:se-1",
			count: 2,
			cover: expect.anything(),
		});
		const podcasts = await query<{ items: SpokenItem[] }>(core, "spoken.list", {
			kind: "podcast",
		});
		expect(podcasts.items[0]).toMatchObject({ kind: "podcast", count: 2 });
		const paged = await query<{ items: SpokenItem[]; next?: string }>(
			core,
			"spoken.list",
			{ kind: "audiobook", limit: 2 },
		);
		expect(paged.items).toHaveLength(2);
		expect(paged.next).toBe("sam/0.1");
		const rest = await query<{ items: SpokenItem[]; next?: string }>(
			core,
			"spoken.list",
			{ kind: "audiobook", limit: 2, cursor: paged.next },
		);
		expect(rest.items).toHaveLength(1);
		expect(rest.next).toBeUndefined();
	});

	it("opens a book with chapters, a series in order, an author, and a show's downloaded episodes", async () => {
		const { core } = await start();
		const book = await query<{ item: SpokenDetail; owner: string }>(
			core,
			"spoken.item",
			{ id: "sam/book-1" },
		);
		expect(book.owner).toBe("sam");
		expect(book.item).toMatchObject({
			authors: ["J. R. R. Tolkien"],
			narrators: ["Andy Serkis"],
			durationSec: 1800,
			chapters: [
				{ title: "An Unexpected Party", startSec: 0, endSec: 900 },
				{ title: "Roast Mutton", startSec: 900, endSec: 1800 },
			],
			description: [
				"In a hole in the ground there lived a hobbit.",
				"Not a nasty hole.",
			],
			playable: true,
		});
		const series = await query<{ item: SpokenItem; children: SpokenItem[] }>(
			core,
			"spoken.item",
			{ id: "sam/series:se-1" },
		);
		expect(series.item).toMatchObject({ title: "Middle-earth", count: 2 });
		expect(series.children.map((c) => c.series?.[0]?.sequence)).toEqual([
			"1",
			"2",
		]);
		const author = await query<{ item: SpokenItem; children: SpokenItem[] }>(
			core,
			"spoken.item",
			{ id: "sam/author:au-1" },
		);
		expect(author.children.map((c) => c.title)).toEqual([
			"The Hobbit",
			"The Two Towers",
		]);
		const show = await query<{ item: SpokenDetail; children: SpokenItem[] }>(
			core,
			"spoken.item",
			{ id: "sam/pod-1" },
		);
		expect(show.item.description).toEqual(["Cooking, mostly."]);
		expect(show.children.map((c) => c.title)).toEqual([
			"Episode 112",
			"Episode 111",
		]);
		expect(show.children[1]!.progress).toMatchObject({ finished: true });
		const episode = await query<{ item: SpokenDetail }>(core, "spoken.item", {
			id: "sam/pod-1/ep-1",
		});
		// Links are shown as text, never followed.
		expect(episode.item.description).toEqual(["Bread. Link"]);
	});

	it("searches books, authors, shows and episodes", async () => {
		const { core } = await start();
		const found = async (text: string) =>
			(await query<{ items: SpokenItem[] }>(core, "spoken.search", { text }))
				.items;
		expect((await found("episode 112"))[0]).toMatchObject({
			id: "sam/pod-1/ep-2",
			kind: "episode",
		});
		const [show] = await found("kitchen");
		expect(show).toMatchObject({ id: "sam/pod-1", kind: "podcast" });
		// The server does not say how many episodes it has.
		expect(show).not.toHaveProperty("count");
		expect(await found("something else")).toEqual([]);
	});

	it("finds an author's books, and what is written otherwise than it is said", async () => {
		const { core, fake } = await start();
		const found = async (text: string) => {
			fake.calls.length = 0;
			const r = await query<{ items: SpokenItem[] }>(core, "spoken.search", {
				text,
			});
			return r.items.map((i) => i.title);
		};
		const theirs = ["J. R. R. Tolkien", "The Hobbit", "The Two Towers"];
		expect(await found("tolkien")).toEqual(theirs);
		expect(await found("JRR Tolkien")).toEqual(theirs);
		// The title and the name are in two places.
		expect(await found("the hobbit by J.R.R. Tolkien")).toEqual(["The Hobbit"]);
		expect(await found("two tower")).toEqual(["The Two Towers"]);
		expect(await found("the hobbit by a writer")).toEqual([]);
		// One that is found as it was said is not looked for again.
		expect(await found("hobbit")).toEqual(["The Hobbit"]);
		expect(fake.calls.filter((c) => c.includes("/search"))).toHaveLength(2);
	});
});

describe("Audiobookshelf plugin: listening on the hub (D4, D5)", () => {
	const hp = (core: Core) => core.state.get("media.hubPlayer");
	const report = (core: Core, event: string, positionSec: number) =>
		core.invoke(
			"media.report",
			{ generation: hp(core).src!.generation, event, positionSec },
			ui,
		);

	it("plays a two-file book from the server's place, serves its files by range, and syncs", async () => {
		const { core, fake } = await start();
		expect(
			await core.invoke(
				"media.enqueue",
				{ player: "hub", item: "sam/book-1" },
				ui,
			),
		).toMatchObject({ status: "ok" });
		expect(fake.plays[0]).toMatchObject({
			path: "/api/items/book-1/play",
			body: {
				mediaPlayer: "skyhold",
				deviceInfo: { deviceId: "skyhold-sam", clientName: "Skyhold" },
				supportedMimeTypes: expect.arrayContaining(["audio/mpeg", "audio/mp4"]),
			},
		});
		expect(fake.plays[0]!.body.forceDirectPlay).toBeUndefined();
		// The server's place is in the second file.
		expect(hp(core)).toMatchObject({
			positionSec: 1200,
			src: { startSec: 1200, offsetSec: 1000 },
		});
		expect(hp(core).queue[0]).toMatchObject({ owner: "sam", spoken: true });
		const second = await fetchMedia(core, hp(core).src!.url, "bytes=10-19");
		expect(second.res.status).toBe(206);
		expect([...second.bytes]).toEqual([...AUDIO_B.slice(10, 20)]);
		expect(fake.lastRange).toBe("bytes=10-19");
		// The first file is reachable while the session is open.
		await core.invoke("media.seek", { player: "hub", seconds: 30 }, ui);
		const first = await fetchMedia(core, hp(core).src!.url);
		expect(first.bytes.length).toBe(AUDIO_A.length);
		expect(JSON.stringify(hp(core))).not.toContain("books.test");
		// Pause closes the session with its place, and the paused element can still buffer;
		// stop forgets the refs.
		await report(core, "playing", 30);
		await core.invoke("media.pause", {}, ui);
		await settle();
		expect(fake.closes).toEqual([
			{
				session: "ses-1",
				body: expect.objectContaining({ currentTime: 30, duration: 1800 }),
			},
		]);
		const url = hp(core).src!.url;
		expect((await core.media.fetch({ path: url, method: "GET" })).status).toBe(
			200,
		);
		await core.invoke("media.stop", {}, ui);
		await settle();
		expect(fake.closes).toHaveLength(1);
		expect((await core.media.fetch({ path: url, method: "GET" })).status).toBe(
			404,
		);
	});

	const saved = (fake: FakeAbs) =>
		fake.progress.find((p) => p.libraryItemId === "book-1")!;
	/** The person listens on their phone. */
	const phone = (fake: FakeAbs, currentTime: number, more = {}) =>
		Object.assign(saved(fake), {
			currentTime,
			lastUpdate: Date.now() + 1,
			...more,
		});
	/** Sam's book, played to 1300 on the hub and paused there. */
	async function paused(options: Parameters<typeof start>[0] = {}) {
		const s = await start(options);
		await s.core.invoke(
			"media.enqueue",
			{ player: "hub", item: "sam/book-1" },
			ui,
		);
		await report(s.core, "playing", 1300);
		await s.core.invoke("media.pause", {}, ui);
		await settle();
		return s;
	}
	const play = (core: Core) => core.invoke("media.play", {}, ui);
	const startsAt = (core: Core) =>
		hp(core).seek?.seconds ?? hp(core).src?.startSec;

	it("sends exactly where it paused at once, so a phone carries on from there", async () => {
		const { core, fake } = await paused();
		expect(saved(fake).currentTime).toBe(1300);
		await play(core);
		await report(core, "playing", 1400);
		await core.invoke("media.pause", {}, ui);
		// The element's own place, a few seconds after its last report.
		await report(core, "paused", 1404.2);
		await settle();
		expect(saved(fake).currentTime).toBe(1404.2);
	});

	it.each([
		["further on", 1700, {}, 1700],
		["further back", 300, {}, 300],
		["and finished", 1800, { isFinished: true }, 0],
	])(
		"plays on from where the phone got to, %s, and keeps it",
		async (_, at, more, expected) => {
			const { core, fake } = await paused();
			phone(fake, at, more);
			await play(core);
			expect(hp(core).desired).toBe("playing");
			expect(startsAt(core)).toBe(expected);
			expect(fake.syncs.filter((s) => s.body.currentTime === 1295)).toEqual([]);
		},
	);

	it("plays on from the hub's place when nobody listened elsewhere", async () => {
		const { core, fake } = await paused();
		const syncs = fake.syncs.length;
		await play(core);
		expect(startsAt(core)).toBe(1200);
		expect(hp(core).positionSec).toBe(1300);
		// The pause ended the session; playing on opens another, and writes nothing yet.
		await report(core, "playing", 1300);
		await settle();
		expect(fake.plays).toHaveLength(2);
		expect(fake.syncs).toHaveLength(syncs);
	});

	it.each([
		[
			"another book starts",
			(core: Core) =>
				core.invoke(
					"media.enqueue",
					{ player: "hub", item: "sam/pod-1/ep-2" },
					ui,
				),
		],
		["it is stopped", (core: Core) => core.invoke("media.stop", {}, ui)],
		["the plugin stops", (core: Core) => core.plugins.stopAll()],
		["its place is repeated", (core: Core) => report(core, "paused", 1300)],
	])("never overwrites the phone's place when %s", async (_, act) => {
		const { core, fake } = await paused();
		phone(fake, 1700);
		await act(core);
		await settle();
		expect(saved(fake).currentTime).toBe(1700);
	});

	it("moves a paused book to the phone's place when Listen looks, and writes nothing", async () => {
		const { core, fake } = await paused();
		// Past the time a pause made here is trusted for.
		const real = Date.now();
		const later = vi.spyOn(Date, "now").mockReturnValue(real + 20_000);
		phone(fake, 1700);
		await core.invoke("media.catch-up", {}, ui);
		expect(hp(core)).toMatchObject({ desired: "paused", positionSec: 1700 });
		await settle();
		expect(saved(fake).currentTime).toBe(1700);
		later.mockRestore();
	});

	it("does not queue a timeout for every skip while the server is away", async () => {
		const fake = fakeAbs();
		const real = fake.fetch;
		let tried = 0;
		const { core } = await paused({
			fake,
			deps: {
				fetch: ((...args: Parameters<typeof fetch>) => {
					if (fake.offline && String(args[0]).includes("/api/")) tried++;
					return real(...args);
				}) as typeof fetch,
			},
		});
		fake.offline = true;
		for (const seconds of [1310, 1320, 1330, 1340, 1350]) {
			await core.invoke(
				"media.seek",
				{ player: "hub", seconds, exact: true },
				ui,
			);
			await settle();
		}
		expect(hp(core).positionSec).toBe(1350);
		// The first finds the server away; the rest wait for it.
		expect(tried).toBeGreaterThan(0);
		expect(tried).toBeLessThanOrEqual(2);
		expect(saved(fake).currentTime).toBe(1300);
	});

	it("does not depend on the server's clock agreeing with the hub's", async () => {
		const { core, fake } = await paused();
		phone(fake, 1700, { lastUpdate: Date.now() - 3_600_000 });
		await play(core);
		expect(startsAt(core)).toBe(1700);
		await core.invoke("media.pause", {}, ui);
		await settle();
		phone(fake, 1750, { lastUpdate: Date.now() - 3_600_000 });
		await core.invoke("media.stop", {}, ui);
		await settle();
		expect(saved(fake).currentTime).toBe(1750);
	});

	it("starts the same book afresh from the phone's place", async () => {
		const { core, fake } = await paused();
		phone(fake, 1700);
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "sam/book-1" },
			ui,
		);
		expect(hp(core).positionSec).toBe(1700);
		expect(saved(fake).currentTime).toBe(1700);
	});

	it("a stop between syncs sends where it stopped, so a phone carries on from there", async () => {
		const { core, fake } = await paused();
		await play(core);
		await report(core, "playing", 1400);
		// Seconds later, before the next 15 s sync.
		await report(core, "playing", 1408.5);
		await core.invoke("media.stop", {}, ui);
		await settle();
		expect(saved(fake).currentTime).toBe(1408.5);
	});

	it("after a stop, keeps its place and still checks", async () => {
		const { core, fake } = await paused();
		await core.invoke("media.stop", {}, ui);
		await settle();
		expect(hp(core).positionSec).toBe(1300);
		phone(fake, 1650);
		await play(core);
		expect(hp(core).positionSec).toBe(1650);
	});

	it("checks after a restart, from what was saved", async () => {
		const fake = fakeAbs();
		const store = new MemoryDocumentStore(() => Date.now());
		const first = await paused({ fake, store });
		first.core.stop();
		await settle();
		phone(fake, 1600);
		const { core } = await start({ fake, store });
		expect(hp(core)).toMatchObject({ desired: "paused", positionSec: 1300 });
		await play(core);
		expect(hp(core).positionSec).toBe(1600);
		expect(saved(fake).currentTime).toBe(1600);
	});

	it("a place chosen on the hub wins over the phone's", async () => {
		const { core, fake } = await paused();
		phone(fake, 1700);
		await settle(5);
		await core.invoke("media.seek", { player: "hub", seconds: 100 }, ui);
		await settle();
		await play(core);
		expect(hp(core).positionSec).toBe(100);
	});

	it("a pause while the server was away is sent when it returns", async () => {
		const { core, fake, intervals } = await start();
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "sam/book-1" },
			ui,
		);
		await report(core, "playing", 1300);
		fake.offline = true;
		await core.invoke("media.pause", {}, ui);
		await settle();
		expect(saved(fake).currentTime).toBe(1200);
		fake.offline = false;
		for (const f of intervals) f();
		await settle();
		expect(saved(fake).currentTime).toBe(1300);
	});

	it.each(["media.pause", "media.stop"])(
		"a %s that waited does not undo later listening on the phone",
		async (command) => {
			const { core, fake, intervals } = await start();
			await core.invoke(
				"media.enqueue",
				{ player: "hub", item: "sam/book-1" },
				ui,
			);
			await report(core, "playing", 1300);
			fake.offline = true;
			await core.invoke(command, {}, ui);
			await settle();
			phone(fake, 1700);
			fake.offline = false;
			for (const f of intervals) f();
			await settle();
			expect(saved(fake).currentTime).toBe(1700);
			await play(core);
			expect(startsAt(core)).toBe(1700);
		},
	);

	it("plays from the hub's place while the server cannot be asked", async () => {
		const { core, fake } = await paused();
		fake.offline = true;
		await play(core);
		expect(hp(core)).toMatchObject({ desired: "playing", positionSec: 1300 });
	});

	it("starting another person's book syncs and closes the first", async () => {
		const { core, fake } = await start({
			instances: [{ id: "sam" }, { id: "alex" }],
		});
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "sam/book-1" },
			ui,
		);
		await report(core, "playing", 1250);
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "alex/pod-1/ep-2" },
			ui,
		);
		await settle();
		expect(fake.closes[0]).toMatchObject({
			session: "ses-1",
			body: { currentTime: 1250 },
		});
		expect(fake.plays.at(-1)!.path).toBe("/api/items/pod-1/play/ep-2");
		expect(hp(core).queue[0]).toMatchObject({ title: "Episode 112" });
	});

	it("marks the item finished when its last chapter ends", async () => {
		const { core, fake } = await start();
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "sam/pod-1/ep-2" },
			ui,
		);
		await report(core, "playing", 10);
		await report(core, "ended", 1800);
		await settle();
		expect(fake.closes).toHaveLength(1);
		expect(fake.patches.at(-1)).toMatchObject({
			path: "/api/me/progress/pod-1/ep-2",
			body: { isFinished: true },
		});
	});

	it("shows 'cannot play' for an item that would need a transcode, without a stuck session", async () => {
		const { core, fake } = await start();
		expect(
			await core.invoke(
				"media.enqueue",
				{ player: "hub", item: "sam/book-3" },
				ui,
			),
		).toMatchObject({ status: "failed", code: "cannot-play" });
		expect(fake.closes).toHaveLength(1);
		expect(fake.plays).toHaveLength(1);
	});

	it("ends the session on pause, and playing on opens another that syncs as usual", async () => {
		const { core, fake } = await start({ deps: { now: () => Date.now() } });
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "sam/book-1" },
			ui,
		);
		await report(core, "playing", 1210);
		await core.invoke("media.pause", {}, ui);
		await settle();
		// Nothing is left open on the server while it is paused.
		expect(fake.closes.map((c) => c.session)).toEqual(["ses-1"]);
		await play(core);
		await report(core, "playing", hp(core).positionSec);
		await settle();
		expect(fake.plays).toHaveLength(2);
		// Fifteen seconds on, the new session is synced.
		const clock = vi.spyOn(Date, "now");
		clock.mockReturnValue(Date.now() + 16_000);
		await report(core, "playing", hp(core).positionSec + 16);
		await settle();
		clock.mockRestore();
		expect(fake.syncs.at(-1)?.session).toBe("ses-2");
	});

	it("ends the book when its Listen widget closes, but not when it is minimised", async () => {
		const { core, fake } = await start();
		const open = async () => {
			const r = await core.invoke<{ widgetId: string }>(
				"widget.open",
				{ type: "listen" },
				ui,
			);
			return r.status === "ok" ? r.value.widgetId : "";
		};
		let widgetId = await open();
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "sam/book-1" },
			ui,
		);
		await report(core, "playing", 1260);
		await core.invoke("widget.minimise", { widgetId }, ui);
		await settle();
		expect(hp(core).desired).toBe("playing");
		widgetId = await open();
		await core.invoke("widget.close", { widgetId }, ui);
		await settle();
		// The book ends: its place is saved and its session closed, and the hub forgets it.
		expect(hp(core)).toMatchObject({ queue: [], state: "idle" });
		expect(saved(fake).currentTime).toBe(1260);
		expect(fake.closes).toHaveLength(1);
	});

	it("ends a paused book cleared from Now playing; the server keeps its place", async () => {
		const { core, fake } = await start();
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "sam/book-1" },
			ui,
		);
		await report(core, "playing", 1270);
		await core.invoke("media.pause", {}, ui);
		await settle();
		expect(
			await core.invoke("media.clear", { source: "hub" }, ui),
		).toMatchObject({ status: "ok" });
		await settle();
		expect(hp(core)).toMatchObject({ queue: [], state: "idle" });
		expect(saved(fake).currentTime).toBe(1270);
	});

	it("is not kept by a Listen widget for another person's library", async () => {
		const { core } = await start();
		core.settings.update({
			widgets: [
				{
					id: "alex-books",
					type: "listen",
					name: "Alex's books",
					sources: {
						"spoken.library": { mode: "prefer", instances: ["alex"] },
					},
				},
			],
		});
		await core.invoke("widget.open", { configured: "alex-books" }, ui);
		const r = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ type: "listen" },
			ui,
		);
		const widgetId = r.status === "ok" ? r.value.widgetId : "";
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "sam/book-1" },
			ui,
		);
		await report(core, "playing", 1280);
		await core.invoke("widget.close", { widgetId }, ui);
		await settle();
		expect(hp(core)).toMatchObject({ queue: [], state: "idle" });
	});

	it("closes the session with its place when the hub shuts down", async () => {
		const { core, fake } = await start();
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "sam/book-1" },
			ui,
		);
		await report(core, "playing", 1290);
		await core.shutdown();
		expect(fake.closes).toEqual([
			{
				session: "ses-1",
				body: expect.objectContaining({ currentTime: 1290 }),
			},
		]);
	});

	it("keeps the place of a stop after the plugin lost its session", async () => {
		const { core, fake } = await start();
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "sam/book-1" },
			ui,
		);
		await report(core, "playing", 1250);
		core.plugins.restart("sam");
		await settle(100);
		await core.invoke("media.stop", {}, ui);
		await settle();
		expect(saved(fake).currentTime).toBe(1250);
	});

	it("keeps the place when the server has forgotten the session", async () => {
		const { core, fake } = await start();
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "sam/book-1" },
			ui,
		);
		await report(core, "playing", 1210);
		fake.forget();
		await core.invoke("media.pause", {}, ui);
		await settle();
		expect(fake.plays).toHaveLength(1);
		expect(saved(fake).currentTime).toBe(1210);
	});

	it("keeps a close that failed while the server was away and sends it on reconnect", async () => {
		const { core, fake, intervals } = await start();
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "sam/book-1" },
			ui,
		);
		await report(core, "playing", 1300);
		fake.offline = true;
		await core.invoke("media.stop", {}, ui);
		await settle();
		expect(status(core).status).toBe("degraded");
		fake.offline = false;
		for (const f of intervals) f();
		await settle();
		expect(fake.closes.at(-1)).toMatchObject({ body: { currentTime: 1300 } });
		expect(status(core).status).toBe("ok");
	});
	describe("history (D10)", () => {
		const entries = async (core: Core, item = "sam/book-1") =>
			(
				await query<{ entries: SpokenHistoryEntry[]; partial?: boolean }>(
					core,
					"spoken.history",
					{ id: item },
				)
			).entries;
		const changes = async (core: Core, item?: string) =>
			(await entries(core, item))
				.filter((e) => e.reason)
				.map((e) => [e.reason, e.fromSec, e.toSec]);
		const put = (core: Core, positionSec: number, channel = ui as object) =>
			core.invoke(
				"plugin.audiobookshelf.set-position",
				{ instanceId: "sam", item: "sam/book-1", positionSec },
				channel as typeof ui,
			);
		const seek = (core: Core, seconds: number) =>
			core.invoke("media.seek", { player: "hub", seconds, exact: true }, ui);

		/** Paused at 1300 without having jumped there. */
		const paused1300 = () => {
			const fake = fakeAbs();
			saved(fake).currentTime = 1300;
			return paused({ fake, deps: { now: () => Date.now() } });
		};

		it("lists sessions on every device, newest first", async () => {
			const { core, fake } = await start();
			const at = Date.parse("2026-11-30T10:00:00Z");
			fake.listening["book-1"] = [
				{
					startTime: 100,
					currentTime: 900,
					timeListening: 750,
					updatedAt: at - 1000,
					deviceInfo: { deviceId: "skyhold-sam", model: "Skyhold" },
				},
				{
					startTime: 900,
					currentTime: 3000,
					timeListening: "2100",
					updatedAt: at,
					deviceInfo: { deviceId: "x", model: "Pixel 8", clientName: "Abs" },
				},
				{
					startTime: 0,
					currentTime: 100,
					updatedAt: at - 9000,
					deviceInfo: { browserName: "Firefox", osName: "Linux" },
				},
				// Not usable: skipped.
				{ startTime: 1, deviceInfo: null },
			];
			expect(await entries(core)).toEqual([
				{
					at: "2026-11-30T10:00:00.000Z",
					fromSec: 900,
					toSec: 3000,
					device: "Pixel 8",
					listenedSec: 2100,
				},
				{
					at: "2026-11-30T09:59:59.000Z",
					fromSec: 100,
					toSec: 900,
					here: true,
					listenedSec: 750,
				},
				{
					at: "2026-11-30T09:59:51.000Z",
					fromSec: 0,
					toSec: 100,
					device: "Firefox (Linux)",
				},
			]);
		});

		it("reads an episode's own sessions", async () => {
			const { core, fake } = await start();
			fake.listening["pod-1/ep-2"] = [
				{ startTime: 0, currentTime: 60, updatedAt: 1_790_000_000_000 },
			];
			expect(await entries(core, "sam/pod-1/ep-2")).toHaveLength(1);
			expect(await entries(core)).toHaveLength(0);
		});

		it("notes a jump, and several skips in a row as one", async () => {
			const { core } = await paused1300();
			for (const s of [1330, 1360, 1390, 1420]) await seek(core, s);
			await settle();
			expect(await changes(core)).toEqual([["jump", 1300, 1420]]);
		});

		it("does not note listening, or small skips", async () => {
			const { core } = await start({
				deps: { now: () => Date.now() },
			});
			await core.invoke(
				"media.enqueue",
				{ player: "hub", item: "sam/book-1" },
				ui,
			);
			const real = Date.now();
			const clock = vi.spyOn(Date, "now");
			for (let i = 1; i <= 20; i++) {
				clock.mockReturnValue(real + i * 15_000);
				await report(core, "position", 1200 + i * 25);
				await settle(2);
			}
			await core.invoke("media.pause", {}, ui);
			await seek(core, 1670);
			await settle();
			clock.mockRestore();
			expect(await changes(core)).toEqual([]);
		});

		it("notes where the hub was when it moved to the phone's place, once", async () => {
			const { core, fake } = await paused1300();
			phone(fake, 1700);
			await play(core);
			await report(core, "playing", 1700);
			await core.invoke("media.pause", {}, ui);
			await settle();
			expect(await changes(core)).toEqual([["elsewhere", 1300, 1700]]);
		});

		it("notes the phone's place when an action during an outage replaces it", async () => {
			const { core, fake, intervals } = await paused1300();
			fake.offline = true;
			phone(fake, 1700);
			await settle(5);
			await seek(core, 1310);
			await settle();
			fake.offline = false;
			for (const f of intervals) f();
			await settle();
			expect(saved(fake).currentTime).toBe(1310);
			expect(await changes(core)).toContainEqual(["replaced", 1700, 1310]);
		});

		it("notes the place Play from the start leaves, and one that is cleared", async () => {
			const { core } = await start();
			await core.invoke(
				"media.enqueue",
				{ player: "hub", item: "sam/book-1", startSec: 0 },
				ui,
			);
			expect(await changes(core)).toEqual([["jump", 1200, 0]]);
			const second = await start();
			await second.core.invoke(
				"plugin.audiobookshelf.set-finished",
				{ instanceId: "sam", item: "sam/book-1", finished: false },
				ui,
			);
			expect(await changes(second.core)).toEqual([["cleared", 1200, 0]]);
		});

		it("puts a place back for every device, and notes what that replaced", async () => {
			const { core, fake } = await start();
			expect(await put(core, 500)).toMatchObject({ status: "ok" });
			expect(saved(fake)).toMatchObject({
				currentTime: 500,
				progress: 500 / 1800,
			});
			expect(hp(core).desired).toBe("paused");
			expect(await changes(core)).toEqual([["restored", 1200, 500]]);
			await put(core, 1200);
			expect(saved(fake).currentTime).toBe(1200);
			expect(await changes(core)).toHaveLength(2);
		});

		it("puts a finished item back without losing the place", async () => {
			const { core, fake } = await start();
			Object.assign(saved(fake), { isFinished: true, currentTime: 1800 });
			await put(core, 900);
			expect(saved(fake)).toMatchObject({
				currentTime: 900,
				isFinished: false,
			});
		});

		it.each([
			["paused", false],
			["playing", true],
		])("a place put back stays when the hub has it %s", async (_, playing) => {
			const { core, fake } = await paused1300();
			if (playing) {
				await play(core);
				await report(core, "playing", 1300);
				// As the widget does: the hub first while it plays.
				await seek(core, 600);
				await put(core, 600);
				await report(core, "position", 601);
			} else {
				await put(core, 600);
				await seek(core, 600);
			}
			await core.invoke("media.pause", {}, ui);
			await core.invoke("media.stop", {}, ui);
			await settle();
			expect(Math.round(saved(fake).currentTime!)).toBe(playing ? 601 : 600);
			expect(await changes(core)).toHaveLength(1);
			expect((await changes(core))[0]!.slice(1)).toEqual([1300, 600]);
		});

		it("is Play's place too, when the hub has it paused but was not moved", async () => {
			const { core } = await paused1300();
			await put(core, 600);
			await play(core);
			expect(startsAt(core)).toBe(600);
		});

		it("a place that waited to be sent does not undo one put back", async () => {
			const { core, fake, intervals } = await paused1300();
			fake.offline = true;
			await seek(core, 1500);
			await core.invoke("media.stop", {}, ui);
			await settle();
			fake.offline = false;
			await put(core, 700);
			for (const f of intervals) f();
			await settle();
			expect(saved(fake).currentTime).toBe(700);
		});

		it.each([
			["stopped", true],
			["paused", false],
		])(
			"a place put back stays though the server's clock is behind (%s while away)",
			async (_, stop) => {
				const { core, fake, intervals } = await paused1300();
				fake.clockMs = -3_600_000;
				fake.offline = true;
				await seek(core, 1500);
				if (stop) await core.invoke("media.stop", {}, ui);
				await settle();
				fake.offline = false;
				await put(core, 700);
				for (const f of intervals) f();
				await settle();
				expect(saved(fake).currentTime).toBe(700);
			},
		);

		it("is from the screen only, for this person's own items", async () => {
			const { core, fake } = await start({
				instances: [{ id: "sam" }, { id: "alex" }],
			});
			expect(
				await put(core, 1, { channel: "mqtt", source: "mqtt" }),
			).toMatchObject({ status: "rejected" });
			for (const item of ["alex/book-1", "sam/series:se-1"])
				expect(
					await core.invoke(
						"plugin.audiobookshelf.set-position",
						{ instanceId: "sam", item, positionSec: 1 },
						ui,
					),
				).not.toMatchObject({ status: "ok" });
			expect(fake.patches).toEqual([]);
		});

		it("shows what moved here while the server is away, and changes nothing then", async () => {
			const { core, fake } = await paused1300();
			await seek(core, 100);
			await settle();
			fake.offline = true;
			expect(
				await query(core, "spoken.history", { id: "sam/book-1" }),
			).toMatchObject({
				partial: true,
				entries: [{ reason: "jump", fromSec: 1300, toSec: 100 }],
			});
			expect(await put(core, 1300)).toMatchObject({ status: "failed" });
			expect(await changes(core)).toHaveLength(1);
		});
	});
});

describe("Audiobookshelf plugin: set-finished (D9)", () => {
	it("marks a book finished, or not started", async () => {
		const { core, fake } = await start();
		expect(
			await core.invoke(
				"plugin.audiobookshelf.set-finished",
				{ instanceId: "sam", item: "sam/book-2", finished: true },
				ui,
			),
		).toMatchObject({ status: "ok" });
		expect(fake.patches.at(-1)).toEqual({
			path: "/api/me/progress/book-2",
			body: { isFinished: true },
		});
		await core.invoke(
			"plugin.audiobookshelf.set-finished",
			{ instanceId: "sam", item: "sam/book-1", finished: false },
			ui,
		);
		expect(fake.patches.at(-1)).toEqual({
			path: "/api/me/progress/book-1",
			body: { isFinished: false, currentTime: 0, progress: 0 },
		});
		expect(
			await core.invoke(
				"plugin.audiobookshelf.set-finished",
				{ instanceId: "sam", item: "sam/book-1", finished: false },
				{ channel: "mqtt", source: "mqtt" },
			),
		).toMatchObject({ status: "rejected" });
	});
});
