import type {
	DeckItem,
	PhotoDetail,
	PhotoFilter,
	PluginDefinition,
} from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inProcessLauncher } from "../src/plugins/in-process";
import type { ReachZones } from "../src/layout/zones";
import type { SlideshowState } from "../src/services/photos";
import { makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const ELEMENT = "el-ambient-photos-photos";

const item = (
	id: string,
	shape: "landscape" | "portrait",
	takenAt = "2024-08-17T12:00:00Z",
): DeckItem => ({
	id,
	kind: "image",
	width: shape === "landscape" ? 4000 : 3000,
	height: shape === "landscape" ? 3000 : 4000,
	takenAt,
});

const detail = ({ motion: _, ...d }: DeckItem): PhotoDetail => ({
	...d,
	image: { small: `${d.id}:s`, screen: `${d.id}:m`, full: `${d.id}:l` },
	people: [],
	tags: [],
	albums: [],
});

/** The fake provider's reachability, and the photos it has cached. */
const provider = { away: false, cached: new Set<string>() };

function plugin(deck: DeckItem[], filters: PhotoFilter[]): PluginDefinition {
	return {
		pluginId: "photos-test",
		version: "1.0.0",
		provides: ["photos"],
		queries: {
			"photos.deck": (p) => {
				const filter = (p as { filter: PhotoFilter }).filter;
				filters.push(filter);
				const person = filter.sources?.[0]?.kind === "person";
				return {
					items: person ? deck.filter((d) => d.id.startsWith("gran")) : deck,
					truncated: false,
				};
			},
			"photos.get": (p) => {
				const id = (p as { id: string }).id;
				// Away, the provider answers only for photos it has cached, as Immich's plugin does.
				if (provider.away && !provider.cached.has(id))
					throw new Error("Immich cannot be reached");
				const d = deck.find((x) => x.id === id);
				if (!d) throw new Error("gone");
				provider.cached.add(id);
				return detail(d);
			},
			"photos.places": () => ({
				places: [
					{
						country: "United Kingdom",
						region: "Cumbria",
						city: "Keswick",
						count: 3,
					},
				],
			}),
		},
		start(ctx) {
			ctx.publish("photos", {
				version: 1,
				features: {
					people: true,
					tags: true,
					folders: true,
					places: true,
					markers: false,
					textSearch: false,
					memories: true,
					video: true,
				},
				sources: [
					{ id: "p1", kind: "person", name: "Granné" },
					{ id: "p2", kind: "person", name: "Grandad" },
					{ id: "a1", kind: "album", name: "Summer 2024" },
				],
				updatedAt: "2026-11-23T08:00:00Z",
			});
		},
	};
}

async function setup(deck: DeckItem[], reachZones?: ReachZones) {
	const filters: PhotoFilter[] = [];
	const core = makeCore({
		pluginLauncher: inProcessLauncher({
			"photos-test": () => plugin(deck, filters),
		}),
	});
	if (reachZones) await core.invoke("settings.update", { reachZones }, ui);
	core.photos.setRandom(() => 0.99); // shuffle keeps the order
	core.plugins.add({
		instanceId: "immich",
		pluginId: "photos-test",
		entry: "in-process",
		settings: {},
		credentials: {},
		grants: [],
		dataDir: "",
	});
	await vi.advanceTimersByTimeAsync(10);
	const slideshow = () =>
		core.state.get(`widgets.slideshows.${ELEMENT}`) as SlideshowState;
	const shown = () => slideshow().slide?.items.map((i) => i.id) ?? [];
	return { core, slideshow, shown, filters };
}

describe("photo slideshow (core)", () => {
	afterEach(() => {
		provider.away = false;
		provider.cached.clear();
	});

	it("takes new sources while a widget covers the element, and shows them when it returns", async () => {
		const deck = ["a", "b"].map((id) => item(id, "landscape"));
		const { core, filters } = await setup(deck);
		const opened = await core.invoke(
			"widget.open",
			{ type: "photos", target: { zone: "adult" }, fresh: true },
			ui,
		);
		const widgetId = (opened as { value: { widgetId: string } }).value.widgetId;
		await vi.advanceTimersByTimeAsync(10);
		expect(core.widgets.covered(ELEMENT)).toBe(true);
		const configured = await core.invoke(
			"photos.configure",
			{
				element: ELEMENT,
				settings: { sources: [{ kind: "album", id: "immich/al1" }] },
			},
			ui,
		);
		expect(configured).toMatchObject({ status: "ok" });
		await core.invoke("widget.close", { widgetId }, ui);
		await vi.advanceTimersByTimeAsync(10);
		expect(filters.at(-1)).toEqual({
			sources: [{ kind: "album", id: "al1" }],
			kinds: ["image"],
		});
		core.stop();
	});

	it("plays an opened widget's own slideshow of what it browses, leaving the element alone", async () => {
		const deck = ["a", "b", "c"].map((id) => item(id, "landscape"));
		const { core, shown, filters } = await setup(deck);
		const opened = await core.invoke(
			"widget.open",
			{ type: "photos", target: { zone: "shared" } },
			ui,
		);
		const widgetId = (opened as { value: { widgetId: string } }).value.widgetId;
		const album = { sources: [{ kind: "album" as const, id: "immich/al1" }] };
		await core.invoke(
			"widget.snapshot",
			{ widgetId, snapshot: { view: "slideshow", filter: album } },
			ui,
		);
		await vi.advanceTimersByTimeAsync(10);
		const own = () =>
			core.state.get(`widgets.slideshows.${widgetId}`) as SlideshowState;
		// The provider sees its own ids (ADR-020).
		expect(filters.at(-1)).toEqual({
			sources: [{ kind: "album", id: "al1" }],
			kinds: ["image"],
		});
		expect(own().slide!.items[0]!.id).toBe("immich/a");
		// A command that names no element still means the ambient element.
		await core.invoke("photos.next", {}, mqtt);
		await vi.advanceTimersByTimeAsync(0);
		expect(shown()).toEqual(["immich/b"]);
		expect(own().slide!.items[0]!.id).toBe("immich/a");
		await core.invoke("photos.next", { element: widgetId }, ui);
		await vi.advanceTimersByTimeAsync(0);
		expect(own().slide!.items[0]!.id).toBe("immich/b");
		// Its settings cannot be changed, and leaving the view stops it.
		expect(
			await core.invoke(
				"photos.configure",
				{ element: widgetId, settings: { intervalSec: 60 } },
				ui,
			),
		).toMatchObject({ code: "unknown-element" });
		await core.invoke(
			"widget.snapshot",
			{ widgetId, snapshot: { view: "list", filter: album } },
			ui,
		);
		await vi.advanceTimersByTimeAsync(0);
		expect(core.state.get(`widgets.slideshows.${widgetId}`)).toBeUndefined();
		core.stop();
	});

	it("shows the deck in order with media URLs, and advances on the interval", async () => {
		const deck = ["a", "b", "c"].map((id) => item(id, "landscape"));
		const { core, slideshow, shown, filters } = await setup(deck);
		expect(filters[0]).toEqual({
			sources: [{ kind: "favourites" }],
			kinds: ["image"],
		});
		expect(shown()).toEqual(["immich/a"]);
		expect(slideshow().slide!.items[0]!.image.screen).toBe(
			"/_media/immich/a:m",
		);
		await vi.advanceTimersByTimeAsync(30_000);
		expect(shown()).toEqual(["immich/b"]);
		await core.invoke("photos.next", {}, mqtt);
		await vi.advanceTimersByTimeAsync(0);
		expect(shown()).toEqual(["immich/c"]);
		await core.invoke("photos.previous", {}, mqtt);
		await vi.advanceTimersByTimeAsync(0);
		expect(shown()).toEqual(["immich/b"]);
		// After the last photo, the deck starts a new cycle.
		await core.invoke("photos.next", {}, ui);
		await core.invoke("photos.next", {}, ui);
		await vi.advanceTimersByTimeAsync(0);
		expect(shown()).toEqual(["immich/a"]);
		core.stop();
	});

	it("keeps the shuffled cycle across the hourly reload, so no photo repeats before all are shown", async () => {
		const deck = Array.from({ length: 200 }, (_, i) =>
			item(`p${String(i).padStart(3, "0")}`, "landscape"),
		);
		const { core, shown, filters } = await setup(deck);
		let seed = 1;
		core.photos.setRandom(() => {
			seed = (seed * 16807) % 2147483647;
			return seed / 2147483647;
		});
		// Before the reload, one photo not shown yet leaves the library and a new one arrives.
		deck.splice(150, 1);
		deck.push(item("new", "landscape"));
		const seen = [shown()[0]!];
		for (let step = 0; step < 400 && seen.length < 200; step++) {
			await core.invoke("presence.activity", {}, ui); // someone about: the panel stays lit
			await vi.advanceTimersByTimeAsync(30_000);
			const id = shown()[0]!;
			if (id !== seen.at(-1)) seen.push(id);
		}
		expect(filters.length).toBeGreaterThan(1); // the deck was reloaded
		expect(seen).toHaveLength(200);
		expect(new Set(seen).size).toBe(200);
		expect(seen).toContain("immich/new");
		expect(seen).not.toContain("immich/p150");
		core.stop();
	});

	it("carries on with photos already shown while the provider is away, then picks up the deck", async () => {
		const deck = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"].map((id) =>
			item(id, "landscape"),
		);
		const { core, slideshow, shown } = await setup(deck);
		await vi.advanceTimersByTimeAsync(30_000);
		expect(shown()).toEqual(["immich/b"]);
		provider.away = true;
		// c was read ahead of time, so it is cached; after it the deck cannot be read.
		await vi.advanceTimersByTimeAsync(30_000);
		expect(shown()).toEqual(["immich/c"]);
		const seen = new Set<string>();
		for (let i = 0; i < 4; i++) {
			await vi.advanceTimersByTimeAsync(30_000);
			expect(slideshow().problem).toBeUndefined();
			seen.add(shown()[0]!);
		}
		expect(
			[...seen].every((id) =>
				["immich/a", "immich/b", "immich/c"].includes(id),
			),
		).toBe(true);
		expect(seen.size).toBeGreaterThan(1);
		// Back again: the deck carries on where it stopped.
		provider.away = false;
		await vi.advanceTimersByTimeAsync(30_000);
		expect(shown()).toEqual(["immich/d"]);
		core.stop();
	});

	it("pauses and resumes", async () => {
		const deck = ["a", "b"].map((id) => item(id, "landscape"));
		const { core, slideshow, shown } = await setup(deck);
		await core.invoke("photos.pause", {}, mqtt);
		await vi.advanceTimersByTimeAsync(120_000);
		expect(slideshow()).toMatchObject({ paused: true, pausedBy: "user" });
		expect(shown()).toEqual(["immich/a"]);
		await core.invoke("photos.resume", {}, mqtt);
		await vi.advanceTimersByTimeAsync(30_000);
		expect(shown()).toEqual(["immich/b"]);
		core.stop();
	});

	it("pairs portrait photos side by side in a landscape element, preferring the same day", async () => {
		const deck = [
			item("p1", "portrait", "2024-08-17T12:00:00Z"),
			item("l1", "landscape"),
			item("p2", "portrait", "2023-01-01T12:00:00Z"),
			item("p3", "portrait", "2024-08-17T15:00:00Z"),
		];
		// A landscape element: an adult zone wider than it is tall.
		const { core, slideshow, shown } = await setup(deck, {
			mode: "custom",
			stretchBottomPx: 480,
			adultBottomPx: 1350,
		});
		expect(slideshow().slide!.arrangement).toBe("row");
		expect(shown()).toEqual(["immich/p1", "immich/p3"]);
		await core.invoke("photos.next", {}, ui);
		await vi.advanceTimersByTimeAsync(0);
		expect(shown()).toEqual(["immich/l1"]);
		core.stop();
	});

	it("shows a person by name for a while without changing settings, then restores", async () => {
		const deck = [
			item("a", "landscape"),
			item("gran1", "landscape"),
			item("gran2", "landscape"),
		];
		const { core, slideshow, shown, filters } = await setup(deck);
		const result = await core.invoke(
			"photos.show",
			{ person: "granne", minutes: 5 },
			mqtt,
		);
		expect(result).toMatchObject({ status: "ok" });
		await vi.advanceTimersByTimeAsync(0);
		expect(filters.at(-1)).toEqual({ sources: [{ kind: "person", id: "p1" }] });
		expect(shown()).toEqual(["immich/gran1"]);
		expect(slideshow().override?.label).toBe("Granné");
		expect(slideshow().settings.sources).toEqual([{ kind: "favourites" }]);
		await vi.advanceTimersByTimeAsync(5 * 60_000 + 30_000);
		expect(slideshow().override).toBeUndefined();
		expect(filters.at(-1)).toEqual({
			sources: [{ kind: "favourites" }],
			kinds: ["image"],
		});
		core.stop();
	});

	it("fails with candidates for an ambiguous name and does nothing", async () => {
		const { core, slideshow } = await setup([item("a", "landscape")]);
		const result = await core.invoke("photos.show", { person: "gran" }, mqtt);
		expect(result).toMatchObject({ status: "failed", code: "ambiguous" });
		expect((result as { message: string }).message).toContain("Grandad");
		expect(
			await core.invoke("photos.show", { album: "winter" }, mqtt),
		).toMatchObject({ status: "failed", code: "not-found" });
		expect(slideshow().override).toBeUndefined();
		core.stop();
	});

	it("opens the Photos widget on a place", async () => {
		const { core } = await setup([item("a", "landscape")]);
		const result = await core.invoke(
			"photos.show",
			{ place: "keswick", target: "widget" },
			mqtt,
		);
		const { widgetId } = (result as { value: { widgetId: string } }).value;
		expect(core.state.get(`widgets.instances.${widgetId}`)).toMatchObject({
			type: "photos",
			snapshot: {
				view: "list",
				filter: { place: { city: "Keswick", country: "United Kingdom" } },
			},
		});
		core.stop();
	});

	it("keeps element settings and persists them", async () => {
		const { core, slideshow } = await setup([item("a", "landscape")]);
		await core.invoke(
			"photos.configure",
			{
				element: ELEMENT,
				settings: {
					intervalSec: 60,
					sources: [{ kind: "album", id: "immich/a1" }],
				},
			},
			ui,
		);
		expect(slideshow().settings).toMatchObject({ intervalSec: 60 });
		expect(
			await core.invoke(
				"photos.configure",
				{ element: ELEMENT, settings: {} },
				mqtt,
			),
		).toMatchObject({ status: "rejected", reason: "not-exposed" });
		core.stop();
	});
});
