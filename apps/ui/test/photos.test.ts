import { inProcessLauncher } from "@skyhold/core";
import type { DeckItem, PhotoDetail, PluginDefinition } from "@skyhold/sdk";
import { afterEach, describe, expect, it } from "vitest";
import {
	caption,
	cameraLine,
	coordinates,
	focusPosition,
	whenTaken,
} from "../src/widgets/photos/format";
import { buttonByText, mountApp, settle, selectElement } from "./helpers";

afterEach(() => {
	document.body.innerHTML = "";
});

const ui = { channel: "ui", source: "ui" } as const;

const item = (id: string, n: number): PhotoDetail => ({
	id,
	kind: "image",
	takenAt: `2024-08-${10 + n}T13:32:00Z`,
	timeZone: "Europe/London",
	width: 4000,
	height: 3000,
	image: { small: `${id}:s`, screen: `${id}:m`, full: `${id}:l` },
	place: { city: "Keswick", country: "United Kingdom" },
	people: [{ id: "p1", name: "Gran" }],
	tags: [],
	albums: [{ id: "a1", name: "Summer 2024" }],
});
const ITEMS: PhotoDetail[] = [item("x1", 1), item("x2", 2)];

function fakePhotos(): PluginDefinition {
	return {
		pluginId: "dev-photos",
		version: "0",
		provides: ["photos"],
		queries: {
			"photos.deck": () => ({
				items: ITEMS.map(({ id, kind, width, height, takenAt }): DeckItem => ({
					id,
					kind,
					width,
					height,
					takenAt,
				})),
				truncated: false,
			}),
			"photos.get": (p) =>
				ITEMS.find((i) => i.id === (p as { id: string }).id)!,
			"photos.list": () => {
				listCalls++;
				return { assets: ITEMS };
			},
			"photos.timeline": () => ({
				months: [
					{ month: "2024-08", count: 2 },
					{ month: "2023-05", count: 1 },
				],
			}),
			"photos.places": () => ({ places: [] }),
		},
		start(ctx) {
			ctx.publish("photos", {
				version: 1,
				features: {
					people: true,
					tags: false,
					folders: false,
					places: true,
					markers: false,
					textSearch: false,
					memories: false,
					video: true,
				},
				sources: [
					{ id: "favourites", kind: "favourites", name: "Favourites" },
					{ id: "a1", kind: "album", name: "Summer 2024", count: 2 },
				],
				updatedAt: "2026-11-23T08:00:00Z",
			});
		},
	};
}

let listCalls = 0;

async function mount() {
	await import("../src/widgets/photos/PhotosWidget.vue");
	const app = await mountApp({
		pluginLauncher: inProcessLauncher({ "dev-photos": () => fakePhotos() }),
	});
	app.core.plugins.add({
		instanceId: "dev",
		pluginId: "dev-photos",
		entry: "in-process",
		settings: {},
		credentials: {},
		grants: [],
		dataDir: "",
	});
	await new Promise((r) => setTimeout(r, 200));
	await settle();
	return app;
}

describe("Photos element and widget", () => {
	it("shows the slideshow with a caption, and opens the widget on the photo when tapped", async () => {
		const { wrapper, core } = await mount();
		const element = wrapper.get('[data-widget-type="photos"]');
		const src = element.find("img").attributes("src")!;
		expect(src).toMatch(/^\/_media\/dev\/x[12]:m$/);
		const shownId = /dev\/x[12]/.exec(src)![0];
		expect(element.text()).toContain("Keswick · August 2024");
		await element.get('[role="button"]').trigger("click");
		await new Promise((r) => setTimeout(r, 50));
		await settle();
		const opened = Object.values(
			core.state.get("widgets.instances") as Record<
				string,
				{ type: string; element: boolean; snapshot?: unknown }
			>,
		).find((w) => w.type === "photos" && !w.element)!;
		expect(opened.snapshot).toMatchObject({ view: "photo", photo: shownId });
		const frame = wrapper.findAll('[data-widget-type="photos"]').at(-1)!;
		await buttonByText(frame as never, "Details").trigger("click");
		await settle();
		expect(frame.text()).toContain("Gran");
		expect(frame.text()).toContain("Summer 2024");
		core.stop();
	});

	it("browses albums and opens one", async () => {
		const { wrapper, core } = await mount();
		await core.invoke(
			"widget.open",
			{ type: "photos", target: { zone: "adult" } },
			ui,
		);
		await new Promise((r) => setTimeout(r, 50));
		await settle();
		const frame = () => wrapper.findAll('[data-widget-type="photos"]').at(-1)!;
		// Favourites is an entry in the list of tabs, after Timeline.
		const tabNames = frame()
			.findAll('.side-nav__nav [role="tab"]')
			.map((tab) => tab.text());
		expect(tabNames.slice(0, 3)).toEqual(["Timeline", "Favourites", "Albums"]);
		await buttonByText(frame() as never, "Albums").trigger("click");
		await settle();
		await buttonByText(frame() as never, "Summer 2024").trigger("click");
		await settle();
		expect(frame().text()).toContain("August 2024");
		expect(frame().findAll(".photos__thumb")).toHaveLength(2);
		// A tap focuses the widget, which updates its state: the list must not reload under the
		// finger, or the tapped thumbnail is replaced before its click lands.
		const before = listCalls;
		const widgetId = frame().attributes("data-widget-id")!;
		await core.invoke("widget.focus", { widgetId }, ui);
		await settle();
		expect(listCalls).toBe(before);
		// A photo opens large, without its details until asked.
		await frame().get(".photos__thumb").trigger("click");
		await new Promise((r) => setTimeout(r, 50));
		await settle();
		expect(frame().find("[data-photo-stage]").exists()).toBe(true);
		expect(frame().find(".photos__info").exists()).toBe(false);
		await buttonByText(frame() as never, "Details").trigger("click");
		await settle();
		expect(frame().get(".photos__info").text()).toContain("When");
		core.stop();
	});
});

describe("Photos widget slideshow and photo frame", () => {
	it("plays a browsed album as its own slideshow, and puts it on the photo frame", async () => {
		const { wrapper, core } = await mount();
		const element = Object.values(
			core.state.get("widgets.instances") as Record<
				string,
				{ id: string; type: string; element?: boolean }
			>,
		).find((w) => w.type === "photos" && w.element)!;
		await core.invoke(
			"widget.open",
			{ type: "photos", target: { zone: "shared" } },
			ui,
		);
		await new Promise((r) => setTimeout(r, 50));
		await settle();
		const frame = () =>
			wrapper
				.findAll('[data-widget-type="photos"]')
				.find((f) => f.find(".photos").exists())!;
		await buttonByText(frame() as never, "Albums").trigger("click");
		await settle();
		await buttonByText(frame() as never, "Summer 2024").trigger("click");
		await settle();

		await buttonByText(frame() as never, "Show on the photo frame").trigger(
			"click",
		);
		await settle();
		// A toast through the notification system, not text in the widget.
		expect(frame().text()).not.toContain("The photo frame now shows");
		expect(wrapper.text()).toContain("The photo frame now shows Summer 2024");

		await buttonByText(frame() as never, "Slideshow").trigger("click");
		await new Promise((r) => setTimeout(r, 50));
		await settle();
		const widgetId = frame().attributes("data-widget-id")!;
		expect(core.state.get(`widgets.slideshows.${widgetId}`)).toBeTruthy();
		expect(frame().find(".slideshow").exists()).toBe(true);
		expect(core.state.get(`widgets.instances.${widgetId}.holds`)).toBe(true);
		// Pausing it releases the hold; Back returns to the album.
		await frame().get('button[aria-label="Pause slideshow"]').trigger("click");
		await settle();
		expect(core.state.get(`widgets.instances.${widgetId}.holds`)).toBe(false);
		await buttonByText(frame() as never, "Back").trigger("click");
		await settle();
		expect(frame().findAll(".photos__thumb")).toHaveLength(2);
		expect(core.state.get(`widgets.slideshows.${widgetId}`)).toBeUndefined();
		// Closing it shows the photo frame again, with the album chosen.
		await core.invoke("widget.close", { widgetId }, ui);
		await new Promise((r) => setTimeout(r, 50));
		await settle();
		expect(
			(
				core.state.get(`widgets.slideshows.${element.id}`) as {
					settings: { sources: unknown };
				}
			).settings.sources,
		).toEqual([{ kind: "album", id: "dev/a1" }]);
		core.stop();
	});
});

describe("photo formatting", () => {
	const a = item("x", 7);
	it("formats the time in the photo's zone", () => {
		expect(whenTaken(a, "en-GB", "Europe/London")).toContain("14:32");
		expect(whenTaken(a, "en-GB", "Europe/London")).not.toMatch(/BST/);
		expect(whenTaken(a, "en-GB", "America/New_York")).toMatch(/BST|GMT\+1/);
	});
	it("builds captions, coordinates and camera lines", () => {
		expect(caption(a, "en-GB")).toBe("Keswick · August 2024");
		expect(coordinates({ latitude: 54.6, longitude: -3.13 }, "en-GB")).toBe(
			"54.60° N, 3.13° W",
		);
		expect(
			cameraLine(
				{
					make: "Google",
					model: "Pixel 8",
					fNumber: 1.7,
					exposureTime: 0.002,
					iso: 50,
				},
				"en-GB",
			),
		).toBe("Google Pixel 8 · f/1.7 · 1/500 s · ISO 50");
		expect(
			focusPosition({ focus: [{ x: 0.2, y: 0.2, width: 0.2, height: 0.2 }] }),
		).toBe("30% 30%");
	});
});

describe("Photos element settings", () => {
	it("chooses an album and a longer interval in edit mode", async () => {
		const { wrapper, core } = await mount();
		await core.invoke("layout.edit", { active: true }, ui);
		await settle();
		await selectElement(wrapper, "photos");
		await wrapper.get('[data-element-settings="photos"]').trigger("click");
		await settle();
		const dialog = () =>
			wrapper.get('[role="dialog"][aria-label="Photos element"]');
		await buttonByText(dialog() as never, "Albums").trigger("click");
		await settle();
		await buttonByText(dialog() as never, "Summer 2024").trigger("click");
		await settle();
		await buttonByText(dialog() as never, "Slideshow").trigger("click");
		await settle();
		await dialog().get('button[aria-label="Longer"]').trigger("click");
		await settle();
		const show = core.state.get(
			"widgets.slideshows.el-ambient-photos-photos",
		) as {
			settings: { sources: unknown[]; intervalSec: number };
		};
		expect(show.settings.sources).toEqual([
			{ kind: "favourites" },
			{ kind: "album", id: "dev/a1" },
		]);
		expect(show.settings.intervalSec).toBe(45);
		core.stop();
	});

	it("shows every source as a chip, however many there are", async () => {
		const { wrapper, core } = await mount();
		const albums = Array.from({ length: 40 }, (_, i) => ({
			kind: "album",
			id: `dev/many${i}`,
			name: `Album ${i}`,
		}));
		const entry = core.state.get("plugins.capabilities.photos")!;
		core.state.set("plugins.capabilities.photos", {
			...entry,
			data: { ...(entry.data as object), sources: albums },
		});
		await core.invoke("layout.edit", { active: true }, ui);
		await settle();
		await selectElement(wrapper, "photos");
		await wrapper.get('[data-element-settings="photos"]').trigger("click");
		await settle();
		const chips = () => wrapper.findAll('[role="dialog"] .sky-chip');
		expect(chips()).toHaveLength(40);
		expect(chips()[39]!.text()).toBe("Album 39");
		expect(wrapper.get('[role="dialog"]').text()).not.toContain("Show all");
		await chips()[39]!.trigger("click");
		await settle();
		expect(chips()[39]!.attributes("aria-checked")).toBe("true");
		expect(wrapper.get('[role="dialog"]').text()).toContain("Albums (1)");
		core.stop();
	});
});

describe("looking at one photo", () => {
	const stage = async (props: object = {}) => {
		const { mount: mountOne } = await import("@vue/test-utils");
		const PhotoStage = (await import("../src/widgets/photos/PhotoStage.vue"))
			.default;
		const steps: number[] = [];
		const w = mountOne(PhotoStage, {
			attachTo: document.body,
			props: {
				screen: "s.jpg",
				full: "f.jpg",
				scale: 1,
				"onUpdate:scale": (scale: number) => w.setProps({ scale }),
				onStep: (d: number) => steps.push(d),
				...props,
			},
		});
		const fire = async (
			type: string,
			clientX: number,
			clientY = 0,
			pointerId = 1,
		) => {
			w.element.dispatchEvent(
				new PointerEvent(type, { clientX, clientY, pointerId }),
			);
			await w.vm.$nextTick();
		};
		return { w, steps, fire, scale: () => w.props("scale") as number };
	};

	it("steps on a sideways swipe, but not on a drag up, a tap, or while zoomed", async () => {
		const { w, steps, fire } = await stage();
		const drag = async (dx: number, dy = 0) => {
			await fire("pointerdown", 200, 200);
			await fire("pointermove", 200 + dx, 200 + dy);
			await fire("pointerup", 200 + dx, 200 + dy);
		};
		await drag(-120);
		await drag(120);
		await drag(0, 150);
		await drag(70, 70);
		await drag(3);
		expect(steps).toEqual([1, -1]);
		await w.setProps({ scale: 2 });
		await drag(-120);
		expect(steps).toEqual([1, -1]);
	});

	it("zooms with two fingers within limits, and a pinch is no swipe", async () => {
		const { steps, fire, scale } = await stage();
		await fire("pointerdown", 100, 0, 1);
		await fire("pointerdown", 200, 0, 2);
		await fire("pointermove", 400, 0, 2);
		expect(scale()).toBe(3);
		await fire("pointermove", 4000, 0, 2);
		expect(scale()).toBe(5);
		await fire("pointermove", 101, 0, 2);
		expect(scale()).toBe(1);
		await fire("pointerup", 101, 0, 2);
		await fire("pointermove", 400, 0, 1);
		await fire("pointerup", 400, 0, 1);
		expect(steps).toEqual([]);
	});

	it("zooms on a double tap and back on the next, and a new photo starts whole", async () => {
		const { w, fire, scale } = await stage();
		const tap = async () => {
			await fire("pointerdown", 50, 50);
			await fire("pointerup", 50, 50);
		};
		await tap();
		expect(scale()).toBe(1);
		await tap();
		expect(scale()).toBe(2.5);
		await w.setProps({ screen: "t.jpg", full: "u.jpg" });
		expect(scale()).toBe(1);
	});

	it("plays a live photo's motion while it is held, muted, or while Live is on", async () => {
		const { w, fire } = await stage({ motion: "m.mp4" });
		const motion = () => w.find("[data-photo-motion]");
		await fire("pointerdown", 50, 50);
		expect(motion().exists()).toBe(false);
		await new Promise((r) => setTimeout(r, 450));
		expect(motion().attributes("src")).toBe("m.mp4");
		expect((motion().element as HTMLVideoElement).muted).toBe(true);
		await fire("pointerup", 50, 50);
		expect(motion().exists()).toBe(false);
		await w.setProps({ live: true });
		expect(motion().exists()).toBe(true);
	});
});

describe("photos that move, and the timeline", () => {
	it("plays a video as the hub's session, without photo details in its title, and ends it when leaving", async () => {
		ITEMS.push({
			...item("v1", 3),
			kind: "video",
			video: "v1:video",
			durationMs: 9000,
		});
		const { wrapper, core } = await mount();
		await core.invoke(
			"widget.open",
			{ type: "photos", target: { zone: "adult" } },
			ui,
		);
		await new Promise((r) => setTimeout(r, 50));
		await settle();
		const frame = () => wrapper.findAll('[data-widget-type="photos"]').at(-1)!;
		await frame().findAll(".photos__thumb")[2]!.trigger("click");
		await new Promise((r) => setTimeout(r, 50));
		await settle();
		// A video has no zoom: the buttons keep their place, but cannot be used.
		expect(
			frame().get("[data-photo-zoom-in]").attributes("disabled"),
		).toBeDefined();
		await frame().get("[data-photo-play]").trigger("click");
		await settle();
		expect(core.state.get("media.video")).toMatchObject({
			id: "dev/v1",
			title: "Video",
			desired: "playing",
		});
		await frame().get("[data-media-mute]").trigger("click");
		await settle();
		expect(core.state.get("media.video.muted")).toBe(true);
		await frame().get('button[aria-label="Previous photo"]').trigger("click");
		await new Promise((r) => setTimeout(r, 50));
		await settle();
		expect(core.state.get("media.video.desired")).toBe("stopped");
		ITEMS.pop();
		core.stop();
	});

	it("jumps to a month with the scrubber", async () => {
		const { wrapper, core } = await mount();
		await core.invoke(
			"widget.open",
			{ type: "photos", target: { zone: "adult" } },
			ui,
		);
		await new Promise((r) => setTimeout(r, 50));
		await settle();
		const frame = () => wrapper.findAll('[data-widget-type="photos"]').at(-1)!;
		const go = () => frame().get("[data-photo-go-to]");
		expect(go().text()).toContain("August 2024");
		await frame().get("[data-photo-scrub]").setValue("0");
		expect(go().text()).toContain("May 2023");
		await go().trigger("click");
		await settle();
		expect(frame().text()).toContain("May 2023");
		const widgetId = frame().attributes("data-widget-id")!;
		expect(
			core.state.get(`widgets.instances.${widgetId}.snapshot`),
		).toMatchObject({ filter: { from: "2023-05-01", to: "2023-05-31" } });
		core.stop();
	});
});
