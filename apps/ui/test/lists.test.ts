import { inProcessLauncher } from "@skyhold/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeListsPlugin } from "../src/dev/fake-lists";
import { buttonByText, mountApp, settle, selectElement } from "./helpers";

afterEach(() => {
	vi.useRealTimers();
	document.body.innerHTML = "";
});

const ui = { channel: "ui", source: "ui" } as const;

async function openLists(readOnly = false) {
	const app = await mountApp({
		pluginLauncher: inProcessLauncher({
			"dev-lists": () => fakeListsPlugin({ readOnly }),
		}),
	});
	app.core.plugins.add({
		instanceId: "dev",
		pluginId: "dev-lists",
		entry: "in-process",
		settings: {},
		credentials: {},
		grants: [],
		dataDir: "",
	});
	await settle();
	await app.core.invoke(
		"widget.open",
		{ type: "lists", target: { zone: "adult" } },
		ui,
	);
	await settle();
	return { ...app, frame: () => app.wrapper.get('[data-widget-type="lists"]') };
}

describe("Lists widget", () => {
	it("groups unchecked items and hides ticked ones behind a count", async () => {
		const { frame, core } = await openLists();
		const text = frame().text();
		expect(text).toContain("Fruit and veg");
		expect(text.indexOf("Leeks")).toBeLessThan(text.indexOf("Milk"));
		expect(text.indexOf("Milk")).toBeLessThan(text.indexOf("Bin bags"));
		expect(text).toContain("1 ticked");
		expect(text).not.toContain("Butter");
		core.stop();
	});

	it("ticks, adds and removes items through the provider", async () => {
		const { frame, core, wrapper } = await openLists();
		const milk = frame()
			.findAll('[role="checkbox"]')
			.find((b) => b.text().includes("Milk"))!;
		await milk.trigger("click");
		await settle();
		expect(frame().text()).toContain("2 ticked");

		await frame().get("input").setValue("Eggs");
		await buttonByText(wrapper, "Add").trigger("click");
		await settle();
		expect(frame().text()).toContain("Eggs");

		await frame().get('button[aria-label="Remove Leeks"]').trigger("click");
		await settle();
		expect(frame().text()).not.toContain("Leeks");
		core.stop();
	});

	it("is on the list that is chosen, by touch or by voice", async () => {
		const { frame, core } = await openLists();
		const title = () => frame().get(".lists__title").text();
		expect(title()).toBe("Shopping");
		const tab = frame()
			.findAll('[role="tab"]')
			.find((b) => b.text() === "Jobs")!;
		await tab.trigger("click");
		await settle();
		expect(title()).toBe("Jobs");
		await core.widgets.openWithArgs(
			{ type: "lists", list: "dev/shopping" },
			{ channel: "voice", source: "voice:test" },
		);
		await settle();
		expect(title()).toBe("Shopping");
		core.stop();
	});

	it("shows a read-only list without editing controls", async () => {
		const { frame, core } = await openLists(true);
		await buttonByText(frame() as never, "Jobs").trigger("click");
		await settle();
		expect(frame().text()).toContain("can only be changed where it comes from");
		expect(frame().find("input").exists()).toBe(false);
		core.stop();
	});
});

describe("on-screen keyboard", () => {
	it("types into a widget's field from its own keyboard and adds the item with Done", async () => {
		const { frame, core } = await openLists();
		const input = frame().get("input");
		await input.trigger("focus");
		await settle();
		const keyboard = () => frame().get(".sky-kb");
		const key = (k: string) =>
			keyboard()
				.findAll("button")
				.find((b) => b.text() === k)!;
		for (const k of ["e", "g", "g", "s"]) await key(k).trigger("click");
		await settle();
		expect((input.element as HTMLInputElement).value).toBe("eggs");
		await keyboard().get('button[aria-label="Delete"]').trigger("click");
		await key("Add").trigger("click");
		await settle();
		expect(frame().find(".sky-kb").exists()).toBe(false);
		expect(frame().text()).toContain("egg");
		core.stop();
	});

	/** Every observed box measures `width` by `height` px. */
	function measureFramesAs(width: number, height: number) {
		vi.stubGlobal(
			"ResizeObserver",
			class {
				constructor(private readonly report: ResizeObserverCallback) {}
				observe(target: Element) {
					this.report(
						[
							{
								target,
								contentRect: { width, height },
							} as unknown as ResizeObserverEntry,
						],
						this as unknown as ResizeObserver,
					);
				}
				unobserve() {}
				disconnect() {}
			},
		);
	}

	it("in a short, wide frame, puts its tabs and the frame's controls beside the content, and types on three rows", async () => {
		measureFramesAs(1048, 300);
		try {
			const { frame, core } = await openLists();
			expect(frame().classes()).toContain("frame--short");
			expect(frame().get(".lists").classes()).toContain("side-nav");
			expect(
				frame().get('[role="tablist"]').attributes("aria-orientation"),
			).toBe("vertical");
			// In the rail Close is an icon, named by its label.
			const close = frame().get("[data-frame-close]");
			expect(close.text()).toBe("");
			expect(close.attributes("aria-label")).toBe("Close");
			await frame().get("input").trigger("focus");
			await settle();
			// The rail steps aside for the keyboard, which folds into three rows.
			expect(frame().find(".frame__bar").exists()).toBe(false);
			expect(frame().get(".sky-kb").classes()).toContain("sky-kb--compact");
			expect(frame().findAll(".sky-kb__row")).toHaveLength(3);
			await frame()
				.get('.sky-kb button[aria-label="Hide keyboard"]')
				.trigger("click");
			await settle();
			expect(frame().find(".frame__bar").exists()).toBe(true);
			core.stop();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("in a tall frame, keeps its tabs beside the content and the labelled bar below", async () => {
		measureFramesAs(720, 900);
		try {
			const { frame, core } = await openLists();
			expect(frame().classes()).not.toContain("frame--short");
			expect(frame().get(".lists").classes()).toContain("side-nav");
			expect(
				frame().get('[role="tablist"]').attributes("aria-orientation"),
			).toBe("vertical");
			expect(frame().get("[data-frame-close]").text()).toContain("Close");
			core.stop();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("in a narrow frame, keeps its tabs in a strip at the bottom", async () => {
		measureFramesAs(400, 900);
		try {
			const { frame, core } = await openLists();
			expect(frame().get(".lists").classes()).not.toContain("side-nav");
			expect(
				frame().get('[role="tablist"]').attributes("aria-orientation"),
			).toBeUndefined();
			core.stop();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("uses the locale's layout", async () => {
		const { frame, core } = await openLists();
		await core.invoke("settings.update", { locale: "de-DE" }, ui);
		await settle();
		await frame().get("input").trigger("focus");
		await settle();
		expect(frame().get(".sky-kb").text()).toContain("ü");
		expect(frame().get(".sky-kb").text()).toContain("Leerzeichen");
		core.stop();
	});
});

describe("Lists glance", () => {
	async function openGlance(options: Record<string, unknown> = {}) {
		const app = await mountApp({
			pluginLauncher: inProcessLauncher({
				"dev-lists": () => fakeListsPlugin(),
			}),
		});
		const { core, wrapper } = app;
		core.plugins.add({
			instanceId: "dev",
			pluginId: "dev-lists",
			entry: "in-process",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: "",
		});
		await settle();
		const band = core.widgets
			.currentLayout()
			.bands.find((b) => b.slots.some((s) => s.element === "agenda"))!;
		await core.invoke("layout.edit", { active: true }, ui);
		await core.invoke(
			"layout.insert",
			{ type: "lists", into: { bandId: band.id, index: 3 } },
			ui,
		);
		const slot = () =>
			core.widgets
				.currentLayout()
				.bands.flatMap((b) => b.slots)
				.find((s) => s.element === "lists")!;
		const configure = async (patch: Record<string, unknown>) => {
			await core.invoke("layout.edit", { active: true }, ui);
			const result = await core.invoke(
				"layout.configure",
				{ bandId: band.id, slotId: slot().id, options: patch },
				ui,
			);
			expect(result.status).toBe("ok");
			await core.invoke("layout.edit", { active: false }, ui);
			await settle();
		};
		await configure({ rotate: false, ...options });
		const glance = () => wrapper.get(".glance");
		const current = () =>
			glance().get("[data-glance-list]").attributes("data-glance-list");
		const swipe = async (dx: number, dy = 0) => {
			const el = wrapper.get(".glance__viewport").element;
			const fire = (type: string, x: number, y: number) =>
				el.dispatchEvent(
					new PointerEvent(type, {
						bubbles: true,
						pointerId: 1,
						isPrimary: true,
						button: 0,
						clientX: x,
						clientY: y,
					}),
				);
			fire("pointerdown", 200, 200);
			fire("pointermove", 200 + dx / 2, 200 + dy / 2);
			fire("pointermove", 200 + dx, 200 + dy);
			fire("pointerup", 200 + dx, 200 + dy);
			el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
			await settle();
		};
		return { ...app, slot, configure, glance, current, swipe };
	}

	it("turns with a swipe or its buttons, round past both ends", async () => {
		const { core, current, swipe, glance } = await openGlance();
		expect(current()).toBe("dev/shopping");
		await swipe(-150);
		expect(current()).toBe("dev/jobs");
		await swipe(-150);
		expect(current()).toBe("dev/shopping");
		await swipe(150);
		expect(current()).toBe("dev/jobs");
		await glance().get("[data-glance-next]").trigger("click");
		expect(current()).toBe("dev/shopping");
		await glance().get("[data-glance-previous]").trigger("click");
		expect(current()).toBe("dev/jobs");
		// A vertical drag scrolls, and neither it nor a swipe's click opened the app.
		await glance().get("[data-glance-next]").trigger("click");
		await swipe(-20, 150);
		expect(current()).toBe("dev/shopping");
		await swipe(-150);
		core.stop();
	});

	it("does not open the app from a swipe, and opens it on the list shown from a tap", async () => {
		const { core, swipe, glance, wrapper } = await openGlance();
		await swipe(-150);
		expect(wrapper.findAll(".lists")).toHaveLength(0);
		await glance().get("[data-glance-list] h2").trigger("pointerdown");
		await glance().get("[data-glance-list] h2").trigger("click");
		await settle();
		expect(wrapper.get(".lists .lists__title").text()).toBe("Jobs");
		core.stop();
	});

	it("ticks without opening the app", async () => {
		const { core, glance, wrapper } = await openGlance();
		await glance().get('[data-glance-list] [role="checkbox"]').trigger("click");
		await settle();
		expect(glance().get("[data-glance-list]").text()).not.toContain("Leeks");
		expect(wrapper.findAll(".lists")).toHaveLength(0);
		core.stop();
	});

	it("shows exactly the chosen lists, and says so when there are none", async () => {
		const { core, configure, current, glance } = await openGlance({
			allLists: false,
			lists: ["dev/jobs"],
		});
		expect(current()).toBe("dev/jobs");
		expect(glance().find("[data-glance-next]").exists()).toBe(false);
		expect(glance().text()).not.toContain("Leeks");
		await configure({ lists: [] });
		expect(glance().text()).toContain("No lists are chosen");
		await configure({ lists: ["dev/gone"] });
		expect(glance().text()).toContain("not available right now");
		core.stop();
	});

	it("keeps its place when the lists before it change", async () => {
		const { core, configure, current, swipe } = await openGlance();
		await swipe(-150);
		await configure({ allLists: false, lists: ["dev/jobs"] });
		expect(current()).toBe("dev/jobs");
		await configure({ allLists: true });
		expect(current()).toBe("dev/jobs");
		core.stop();
	});

	it("turns by itself, and rests after a touch", async () => {
		const { core, configure, current, swipe } = await openGlance();
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		// settle() waits on real timers; the configure's own invocations need only microtasks.
		const flush = () => vi.advanceTimersByTimeAsync(50);
		const run = async (p: Promise<void>) => {
			let done = false;
			void p.then(() => (done = true));
			while (!done) await vi.advanceTimersByTimeAsync(1);
		};
		await run(configure({ rotate: true, rotateSec: 5 }));
		await flush();
		expect(current()).toBe("dev/shopping");
		await vi.advanceTimersByTimeAsync(5000);
		expect(current()).toBe("dev/jobs");
		await vi.advanceTimersByTimeAsync(5000);
		expect(current()).toBe("dev/shopping");
		await run(swipe(-150));
		expect(current()).toBe("dev/jobs");
		await vi.advanceTimersByTimeAsync(50_000);
		expect(current()).toBe("dev/jobs");
		await vi.advanceTimersByTimeAsync(11_000);
		expect(current()).toBe("dev/shopping");
		core.stop();
	});

	it("is set up from its settings in edit mode", async () => {
		const { core, wrapper, slot, configure } = await openGlance();
		await configure({ allLists: true });
		await core.invoke("layout.edit", { active: true }, ui);
		await settle();
		await selectElement(wrapper, "lists");
		await wrapper
			.get('[data-placeholder="lists"] [data-element-settings]')
			.trigger("click");
		await settle();
		const dialog = () => wrapper.get('[data-element-settings-for="lists"]');
		await dialog().get("[data-lists-all] button").trigger("click");
		await settle();
		// Starts from what was shown.
		expect(slot().options).toMatchObject({
			allLists: false,
			lists: ["dev/shopping", "dev/jobs"],
		});
		await dialog().get('[data-lists-choice="dev/shopping"]').trigger("click");
		await settle();
		expect(slot().options?.lists).toEqual(["dev/jobs"]);
		const checked = (id: string) =>
			dialog().get(`[data-lists-choice="${id}"]`).attributes("aria-checked");
		expect(checked("dev/shopping")).toBe("false");
		expect(checked("dev/jobs")).toBe("true");
		await dialog().get("[data-lists-rotate] button").trigger("click");
		await settle();
		expect(slot().options?.rotate).toBe(true);
		await dialog().get('button[aria-label="Longer"]').trigger("click");
		await settle();
		expect(slot().options?.rotateSec).toBe(20);
		// An id whose list is gone stays until it is removed here.
		await core.invoke(
			"layout.configure",
			{
				bandId: core.widgets
					.currentLayout()
					.bands.find((b) => b.slots.some((s) => s.element === "lists"))!.id,
				slotId: slot().id,
				options: { lists: ["dev/jobs", "dev/gone"] },
			},
			ui,
		);
		await settle();
		await dialog().get("[data-lists-forget]").trigger("click");
		await settle();
		expect(slot().options?.lists).toEqual(["dev/jobs"]);
		core.stop();
	});
});
