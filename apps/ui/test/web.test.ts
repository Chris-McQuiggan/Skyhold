import { inProcessLauncher } from "@skyhold/core";
import type { PluginDefinition } from "@skyhold/sdk";
import { SkySlider } from "@skyhold/ui-kit";
import { afterEach, describe, expect, it } from "vitest";
import { buttonByText, mountApp, settle } from "./helpers";

afterEach(() => {
	document.body.innerHTML = "";
});

const site: PluginDefinition = {
	pluginId: "dev-site",
	version: "0",
	provides: [],
	webWidgets: () => [
		{
			key: "site",
			name: "Media server",
			icon: "tv",
			startUrl: "https://media.example.lan/web/",
			scope: { kind: "domain", host: "media.example.lan" },
			media: true,
		},
	],
	start() {},
};

async function mount() {
	await import("../src/widgets/web/WebWidget.vue");
	const app = await mountApp({
		pluginLauncher: inProcessLauncher({ "dev-site": () => site }),
	});
	app.core.plugins.add({
		instanceId: "media",
		pluginId: "dev-site",
		entry: "x",
		settings: {},
		credentials: {},
		grants: [],
		dataDir: "",
	});
	await settle();
	return app;
}

describe("T3 web widgets in the renderer (ADR-033)", () => {
	it("lists the plugin's web widget under its own name and opens it", async () => {
		const { wrapper, core } = await mount();
		await wrapper.get('[data-dock="apps"]').trigger("click");
		await settle();
		expect(wrapper.text()).toContain("Media server");
		await core.invoke(
			"widget.open",
			{ configured: "web-media-site", target: { zone: "adult" } },
			{ channel: "ui", source: "ui" },
		);
		for (let i = 0; i < 10; i++) {
			await new Promise((r) => setTimeout(r, 20));
			await settle();
		}
		const frame = () => wrapper.get('[data-widget-type="web-media-site"]');
		expect(frame().find("[data-web-widget]").exists()).toBe(true);
		const views = core.state.get("widgets.web");
		const [view] = Object.values(views);
		expect(view).toMatchObject({
			partition: "persist:media",
			url: "https://media.example.lan/web/",
			// happy-dom lays nothing out, so there is nothing to show the page in.
			frame: null,
		});
		core.web.report(view!.widgetId, {
			blocked: { host: "tracker.example.com", at: Date.now() },
		});
		await settle();
		expect(frame().text()).toContain("tracker.example.com is outside this app");
		await frame().get('button[aria-label="Dismiss"]').trigger("click");
		expect(frame().text()).not.toContain("tracker.example.com");
		core.web.report(view!.widgetId, { crashed: true });
		await settle();
		expect(frame().get("[data-web-crashed]").text()).toContain(
			"Media server stopped working",
		);
		await buttonByText(frame() as never, "Try again").trigger("click");
		await settle();
		const after = core.state.get("widgets.web");
		expect(after[view!.widgetId]!.generation).toBeGreaterThan(view!.generation);
		core.stop();
	});
});

describe("Back and Forward on a web widget's frame (ADR-033)", () => {
	it("offers them as the page's history allows, and sends them to the page", async () => {
		const { wrapper, core } = await mount();
		const opened = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ configured: "web-media-site", target: { zone: "adult" } },
			{ channel: "ui", source: "ui" },
		);
		if (opened.status !== "ok") throw new Error("not opened");
		const id = opened.value.widgetId;
		for (let i = 0; i < 5; i++) {
			await new Promise((r) => setTimeout(r, 20));
			await settle();
		}
		const frame = () => wrapper.get('[data-widget-type="web-media-site"]');
		const back = () => frame().get("[data-web-back]");
		const forward = () => frame().get("[data-web-forward]");
		expect(back().attributes("disabled")).toBeDefined();
		expect(forward().attributes("disabled")).toBeDefined();
		core.web.report(id, { canGoBack: true, canGoForward: false });
		await settle();
		expect(back().attributes("disabled")).toBeUndefined();
		await back().trigger("click");
		await settle();
		expect(core.state.get("widgets.web")[id]?.nav).toMatchObject({
			action: "back",
		});
		// Reload page loads the page again in place, and looks unlike Start over.
		await frame().get("[data-web-reload]").trigger("click");
		await settle();
		expect(core.state.get("widgets.web")[id]?.nav).toMatchObject({
			action: "reload",
		});
		const drawn = (sel: string) =>
			frame()
				.get(sel)
				.findAll("path")
				.map((p) => p.attributes("d"))
				.join(" ");
		expect(drawn("[data-web-reload]")).not.toBe("");
		expect(drawn("[data-web-reload]")).not.toBe(
			drawn("[data-frame-start-over]"),
		);
		expect(frame().get("[data-web-reload]").attributes("aria-label")).toBe(
			"Reload page",
		);
		// Native apps have no Back or Forward on their frame.
		await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "adult" } },
			{ channel: "ui", source: "ui" },
		);
		await settle();
		expect(
			wrapper.find('[data-widget-type="recipes"] [data-web-back]').exists(),
		).toBe(false);
		core.stop();
	});
});

describe("web media in Now playing (ADR-033)", () => {
	it("shows a minimised page playing in the background and controls it by id", async () => {
		const { wrapper, core } = await mount();
		const opened = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ configured: "web-media-site", target: { zone: "adult" } },
			{ channel: "ui", source: "ui" },
		);
		if (opened.status !== "ok") throw new Error("not opened");
		const id = opened.value.widgetId;
		core.web.report(id, {
			audible: true,
			media: "playing",
			title: "A film",
			artist: "A studio",
		});
		await core.invoke(
			"widget.minimise",
			{ widgetId: id },
			{ channel: "ui", source: "ui" },
		);
		for (let i = 0; i < 5; i++) {
			await new Promise((r) => setTimeout(r, 20));
			await settle();
		}
		const np = () => wrapper.get("[data-web-now-playing]");
		expect(np().text()).toContain("A film");
		expect(np().text()).toContain("A studio");
		expect(np().text()).toContain("Media server · playing in the background");
		const control = () => core.state.get("widgets.web")[id]?.control;
		await np().get('button[aria-label="Pause"]').trigger("click");
		await settle();
		expect(control()).toMatchObject({ action: "pause" });
		core.web.report(id, { audible: false, media: "paused" });
		await settle();
		await np().get('button[aria-label="Play"]').trigger("click");
		await settle();
		expect(control()).toMatchObject({ action: "play" });
		core.web.report(id, { audible: true, media: "playing" });
		await settle();
		// Tapping it opens the app again, in the same view.
		await np().get(".np").trigger("click");
		for (let i = 0; i < 5; i++) {
			await new Promise((r) => setTimeout(r, 20));
			await settle();
		}
		expect(core.state.get(`widgets.instances.${id}.status`)).toBe("open");
		// Stop ends it.
		await core.invoke(
			"widget.minimise",
			{ widgetId: id },
			{ channel: "ui", source: "ui" },
		);
		await settle();
		await np().get('button[aria-label="Stop"]').trigger("click");
		await settle();
		expect(core.state.get("widgets.web")[id]).toBeUndefined();
		expect(wrapper.find("[data-web-now-playing]").exists()).toBe(false);
		core.stop();
	});

	it("shows in the dock when another app covers the ambient view, and pauses from there", async () => {
		const { wrapper, core } = await mount();
		const ui = { channel: "ui" as const, source: "ui" };
		const opened = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ configured: "web-media-site", target: { zone: "adult" } },
			ui,
		);
		if (opened.status !== "ok") throw new Error("not opened");
		const id = opened.value.widgetId;
		core.web.report(id, { audible: true, media: "playing", title: "A film" });
		await core.invoke("widget.minimise", { widgetId: id }, ui);
		await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "shared" } },
			ui,
		);
		for (let i = 0; i < 5; i++) {
			await new Promise((r) => setTimeout(r, 20));
			await settle();
		}
		expect(core.state.get(`widgets.instances.${id}.status`)).toBe("kept");
		const chip = wrapper.get('[data-dock="now-playing"]');
		expect(chip.text()).toContain("A film");
		expect(chip.text()).toContain("Media server");
		await chip.get('button[aria-label="Pause"]').trigger("click");
		await settle();
		expect(core.state.get("widgets.web")[id]?.control).toMatchObject({
			action: "pause",
		});
		core.stop();
	});
});

describe("the Media volume for a web page's sound (ADR-036)", () => {
	it("shows a page playing in its frame in the dock, with a Media slider that sets the volume", async () => {
		const { wrapper, core } = await mount();
		const ui = { channel: "ui" as const, source: "ui" };
		const opened = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ configured: "web-media-site", target: { zone: "adult" } },
			ui,
		);
		if (opened.status !== "ok") throw new Error("not opened");
		const id = opened.value.widgetId;
		core.web.report(id, { audible: true, media: "playing", title: "A film" });
		// Another app beside it covers the ambient view's Now playing element.
		await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "shared" } },
			ui,
		);
		for (let i = 0; i < 5; i++) {
			await new Promise((r) => setTimeout(r, 20));
			await settle();
		}
		expect(core.state.get(`widgets.instances.${id}.status`)).toBe("open");
		// Open in its frame, not in the background: the dock still shows it, not a paused source.
		const chip = wrapper.get('[data-dock="now-playing"]');
		expect(chip.text()).toContain("A film");
		await chip.get("[data-dock-volume]").trigger("click");
		await settle();
		const panel = wrapper.get("[data-dock-volume-panel]");
		panel.getComponent(SkySlider).vm.$emit("change", 40);
		await settle();
		expect(core.state.get("settings.audio").volumes.media).toBe(40);
		core.stop();
	});

	it("offers the Media slider in the Now playing element too", async () => {
		const { wrapper, core } = await mount();
		const ui = { channel: "ui" as const, source: "ui" };
		const opened = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ configured: "web-media-site", target: { zone: "adult" } },
			ui,
		);
		if (opened.status !== "ok") throw new Error("not opened");
		const id = opened.value.widgetId;
		core.web.report(id, { audible: true, media: "playing", title: "A film" });
		await core.invoke("widget.minimise", { widgetId: id }, ui);
		for (let i = 0; i < 5; i++) {
			await new Promise((r) => setTimeout(r, 20));
			await settle();
		}
		const np = wrapper.get("[data-web-now-playing]");
		await np.get("[data-now-playing-volume]").trigger("click");
		await settle();
		const panel = wrapper.get("[data-now-playing-volume-panel]");
		panel.getComponent(SkySlider).vm.$emit("change", 55);
		await settle();
		expect(core.state.get("settings.audio").volumes.media).toBe(55);
		// Setting the volume does not open the app.
		expect(core.state.get(`widgets.instances.${id}.status`)).toBe("kept");
		core.stop();
	});
});

describe("the frame's keyboard for a web page (design 4.2)", () => {
	it("opens when the page wants text, types into it, and closes with it", async () => {
		const { wrapper, core } = await mount();
		const opened = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ configured: "web-media-site", target: { zone: "adult" } },
			{ channel: "ui", source: "ui" },
		);
		if (opened.status !== "ok") throw new Error("not opened");
		const id = opened.value.widgetId;
		for (let i = 0; i < 5; i++) {
			await new Promise((r) => setTimeout(r, 20));
			await settle();
		}
		await core.invoke(
			"web.frame",
			{ widgetId: id, frame: { x: 0, y: 0, width: 9, height: 9, zoom: 1 } },
			{ channel: "ui", source: "ui" },
		);
		const typed: unknown[] = [];
		core.web.onType = (_id, t) => typed.push(t);
		const frame = () => wrapper.get('[data-widget-type="web-media-site"]');
		const keyboard = () => frame().find(".sky-kb");
		expect(keyboard().exists()).toBe(false);
		core.web.report(id, { typing: 1 });
		await settle();
		const press = (label: string) =>
			buttonByText(frame() as never, label).trigger("click");
		await press("a");
		await press("123");
		await press("#+=");
		await press("_");
		await press("Enter");
		await frame().get('button[aria-label="Delete"]').trigger("click");
		await settle();
		expect(typed).toEqual([
			{ text: "a" },
			{ text: "_" },
			{ key: "Enter" },
			{ key: "Backspace" },
		]);
		// Put away by hand, it comes back when the field is pressed again.
		await frame().get('button[aria-label="Hide keyboard"]').trigger("click");
		expect(keyboard().exists()).toBe(false);
		core.web.report(id, { typing: 2 });
		await settle();
		expect(keyboard().exists()).toBe(true);
		core.web.report(id, { typing: null });
		await settle();
		expect(keyboard().exists()).toBe(false);
		// For a field the shell cannot see, such as one in another site's frame.
		await frame().get("[data-web-keyboard]").trigger("click");
		expect(keyboard().exists()).toBe(true);
		core.stop();
	});
});

describe("room for a web page while typing", () => {
	it("hides the frame's bar while the keyboard is open, and never expands the app", async () => {
		const { wrapper, core } = await mount();
		const ui = { channel: "ui", source: "ui" } as const;
		const opened = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ configured: "web-media-site", target: { zone: "shared" } },
			ui,
		);
		if (opened.status !== "ok") throw new Error("not opened");
		const id = opened.value.widgetId;
		for (let i = 0; i < 5; i++) {
			await new Promise((r) => setTimeout(r, 20));
			await settle();
		}
		const frame = () => wrapper.get('[data-widget-type="web-media-site"]');
		expect(frame().find(".frame__bar").exists()).toBe(true);
		core.web.report(id, { typing: 1 });
		await settle();
		expect(frame().find(".sky-kb").exists()).toBe(true);
		expect(frame().find(".frame__bar").exists()).toBe(false);
		expect(core.widgets.instance(id)?.expanded).not.toBe(true);
		await frame().get('button[aria-label="Hide keyboard"]').trigger("click");
		await settle();
		expect(frame().find(".frame__bar").exists()).toBe(true);
		core.stop();
	});
});
