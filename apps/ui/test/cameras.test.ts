import { inProcessLauncher } from "@skyhold/core";
import type { CameraInfo, PluginDefinition } from "@skyhold/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountApp, selectElement, settle } from "./helpers";

const ui = { channel: "ui", source: "ui" } as const;
let fetched: string[] = [];
let failing = false;

beforeEach(() => {
	fetched = [];
	failing = false;
	let n = 0;
	vi.stubGlobal("fetch", async (url: string) => {
		fetched.push(url);
		return failing
			? new Response(null, { status: 502 })
			: new Response(new Uint8Array([1]));
	});
	vi.stubGlobal(
		"URL",
		Object.assign(URL, {
			createObjectURL: () => `blob:${++n}`,
			revokeObjectURL: () => {},
		}),
	);
});
afterEach(() => {
	vi.unstubAllGlobals();
	document.body.innerHTML = "";
});

const camera = (id: string, rest: Partial<CameraInfo> = {}): CameraInfo => ({
	id,
	name: id,
	available: true,
	still: `${id}:still`,
	...rest,
});
const fakeCameras = (): PluginDefinition => ({
	pluginId: "dev-ha",
	version: "0",
	provides: ["camera.stream"],
	media: async () => null,
	start(ctx) {
		ctx.publish("camera.stream", {
			version: 1,
			cameras: [
				camera("garden"),
				camera("door", {
					stillHigh: "door:high",
					stillSmall: "door:small",
				}),
				camera("drive", { available: false }),
			],
			updatedAt: "2026-01-01T08:00:00Z",
		});
	},
});

async function open() {
	const app = await mountApp({
		pluginLauncher: inProcessLauncher(
			{ "dev-ha": () => fakeCameras() },
			{ media: true },
		),
	});
	app.core.plugins.add({
		instanceId: "ha",
		pluginId: "dev-ha",
		entry: "x",
		settings: {},
		credentials: {},
		grants: [],
		dataDir: "",
	});
	await settle();
	return app;
}

async function openGlance(options: Record<string, unknown> = {}) {
	const app = await open();
	const { core, wrapper } = app;
	const bandId = core.widgets
		.currentLayout()
		.bands.find((b) => b.slots.some((s) => s.element === "agenda"))!.id;
	await core.invoke("layout.edit", { active: true }, ui);
	await core.invoke(
		"layout.insert",
		{ type: "cameras", into: { bandId: bandId, index: 3 } },
		ui,
	);
	const configure = async (patch: Record<string, unknown>) => {
		await core.invoke("layout.edit", { active: true }, ui);
		const slot = core.widgets
			.currentLayout()
			.bands.flatMap((b) => b.slots)
			.find((s) => s.element === "cameras")!;
		const result = await core.invoke(
			"layout.configure",
			{ bandId, slotId: slot.id, options: patch },
			ui,
		);
		expect(result.status).toBe("ok");
		await core.invoke("layout.edit", { active: false }, ui);
		await settle();
	};
	await configure({ rotate: false, ...options });
	const glance = () => wrapper.get(".cameras-glance");
	const current = () =>
		glance().get("[data-glance-camera]").attributes("data-glance-camera");
	return { ...app, configure, glance, current };
}

describe("cameras glance", () => {
	it("goes round every camera, refreshing only the one in view", async () => {
		const { core, glance, current } = await openGlance();
		expect(current()).toBe("ha/garden");
		fetched = [];
		await new Promise((r) => setTimeout(r, 1200));
		expect(fetched.length).toBeGreaterThan(0);
		expect(new Set(fetched)).toEqual(new Set(["/_media/ha/garden:still"]));
		await glance().get("[data-glance-previous]").trigger("click");
		expect(current()).toBe("ha/drive");
		await glance().get("[data-glance-next]").trigger("click");
		await glance().get("[data-glance-next]").trigger("click");
		expect(current()).toBe("ha/door");
		core.stop();
	});

	it("shows exactly the chosen cameras, and says so when there are none", async () => {
		const { core, configure, glance, current } = await openGlance({
			allCameras: false,
			cameras: ["ha/door"],
		});
		expect(new Set(fetched.filter((u) => u.includes("/door:")))).toEqual(
			new Set(["/_media/ha/door:small"]),
		);
		expect(current()).toBe("ha/door");
		expect(glance().find("[data-glance-next]").exists()).toBe(false);
		await configure({ cameras: [] });
		expect(glance().text()).toContain("No cameras are chosen");
		await configure({ cameras: ["ha/gone"] });
		expect(glance().text()).toContain("not available right now");
		core.stop();
	});

	it("opens the app on the camera shown", async () => {
		const { core, glance, wrapper } = await openGlance();
		await glance().get("[data-glance-next]").trigger("click");
		expect(wrapper.find("[data-camera-main]").exists()).toBe(false);
		await glance().get("[data-glance-camera]").trigger("click");
		await settle();
		expect(wrapper.get("[data-camera-main]").attributes("data-camera")).toBe(
			"ha/door",
		);
		core.stop();
	});
});

describe("cameras element settings", () => {
	it("shows its text, not keys, and chooses cameras", async () => {
		const { core, wrapper } = await openGlance({
			allCameras: false,
			cameras: ["ha/door", "ha/gone"],
			rotate: true,
		});
		await core.invoke("layout.edit", { active: true }, ui);
		await settle();
		await selectElement(wrapper, "cameras");
		await wrapper
			.get('[data-placeholder="cameras"] [data-element-settings]')
			.trigger("click");
		await settle();
		const dialog = () => wrapper.get('[data-element-settings-for="cameras"]');
		const text = dialog().text();
		expect(text).not.toContain("elementSettings");
		expect(text).toContain("Show every camera");
		expect(text).toContain("1 chosen camera is not available right now");
		expect(text).toContain("Turn to the next camera by itself");
		expect(text).toContain("Show each camera for");
		await dialog().get('[data-cameras-choice="ha/garden"]').trigger("click");
		await settle();
		await dialog().get("[data-cameras-forget]").trigger("click");
		await settle();
		expect(
			core.widgets
				.currentLayout()
				.bands.flatMap((b) => b.slots)
				.find((s) => s.element === "cameras"),
		).toMatchObject({ options: { cameras: ["ha/door", "ha/garden"] } });
		core.stop();
	});
});

describe("cameras app", () => {
	const openApp = async () => {
		const app = await open();
		await app.core.invoke(
			"widget.open",
			{ type: "cameras", target: { zone: "adult" } },
			ui,
		);
		await settle();
		const main = () => app.wrapper.get("[data-camera-main]");
		return { ...app, main };
	};

	it("offers every camera, and shows the better still after the first", async () => {
		const { core, wrapper, main } = await openApp();
		expect(wrapper.findAll("[data-camera-choice]")).toHaveLength(3);
		expect(main().attributes("data-camera")).toBe("ha/garden");
		fetched = [];
		await wrapper.get('[data-camera-choice="ha/door"]').trigger("click");
		await settle();
		expect(main().attributes("data-camera")).toBe("ha/door");
		// The better still is asked for once the first has been read, however long that takes.
		await vi.waitFor(
			() => {
				expect(fetched.slice(0, 2)).toEqual([
					"/_media/ha/door:small",
					"/_media/ha/door:high",
				]);
				expect(main().find("img").exists()).toBe(true);
			},
			{ timeout: 3000, interval: 10 },
		);
		core.stop();
	});

	it("says when a camera has no picture", async () => {
		failing = true;
		const { core, wrapper, main } = await openApp();
		await wrapper.get('[data-camera-choice="ha/drive"]').trigger("click");
		await settle();
		expect(main().text()).toContain("Camera unavailable");
		core.stop();
	});

	it("expands like any other app", async () => {
		const { core, wrapper } = await openApp();
		await wrapper
			.get('.frame--app[data-widget-type="cameras"] [aria-label="Expand"]')
			.trigger("click");
		await settle();
		expect(wrapper.find(".frame--expanded [data-camera-main]").exists()).toBe(
			true,
		);
		core.stop();
	});

	it("marks a picture that has stopped updating, and keeps it", async () => {
		const { core, main } = await openApp();
		failing = true;
		const real = Date.now;
		await new Promise((r) => setTimeout(r, 1100));
		vi.spyOn(Date, "now").mockImplementation(() => real() + 20_000);
		vi.spyOn(Temporal.Now, "instant").mockImplementation(() =>
			Temporal.Instant.fromEpochMilliseconds(Date.now()),
		);
		await new Promise((r) => setTimeout(r, 1200));
		await settle();
		expect(main().find("img").exists()).toBe(true);
		expect(main().get("[data-camera-note]").text()).toContain("Not updating");
		vi.restoreAllMocks();
		core.stop();
	});
});
