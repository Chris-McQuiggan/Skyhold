import {
	nullPlatform,
	type PlatformAdapter,
	SPECIAL_THEMES,
} from "@skyhold/core";
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import ThemeDecor from "../src/overlay/ThemeDecor.vue";
import { particles, THEME_DECOR } from "../src/overlay/themeDecor";
import { mountApp, settle } from "./helpers";

const base = {
	widthPx: 1080,
	heightPx: 1920,
	dockPx: 184,
	dark: false,
	still: false,
	paused: false,
	editing: false,
};

describe("special theme decorations", () => {
	it("each look has its own trim and shapes, and none can be touched", () => {
		const trims = new Set<string>();
		for (const look of SPECIAL_THEMES) {
			const w = mount(ThemeDecor, { props: { ...base, look } });
			const decor = THEME_DECOR[look];
			expect(w.get("[data-decor]").attributes("aria-hidden")).toBe("true");
			expect(w.findAll("[data-decor-shape]")).toHaveLength(decor.count);
			const trim = w.get("[data-decor-trim]");
			expect(trim.attributes("data-decor-trim")).toBe(decor.trim);
			expect(
				trim.findAll("path, polygon, ellipse, circle").length,
			).toBeGreaterThan(0);
			trims.add(decor.trim);
			w.unmount();
		}
		expect(trims.size).toBe(SPECIAL_THEMES.length);
	});

	it("frames the screen for special occasions only, within the layout's margins", () => {
		for (const look of SPECIAL_THEMES) {
			const w = mount(ThemeDecor, { props: { ...base, look } });
			const frame = w.find("[data-decor-frame]");
			expect(frame.exists()).toBe(!!THEME_DECOR[look].frame);
			if (frame.exists()) {
				// Over the layout, but only down to the dock.
				expect(frame.attributes("height")).toBe("1736");
				for (const el of frame.findAll("ellipse, circle")) {
					const cx = Number(el.attributes("cx") ?? 0);
					const transform = el.element.parentElement?.getAttribute("transform");
					// Shapes centred on a side margin's middle (12 px from an edge) or the top.
					if (!transform) {
						const cy = Number(el.attributes("cy"));
						const inSide = cx <= 24 || cx >= 1080 - 24;
						expect(inSide || cy <= 8).toBe(true);
					}
				}
			}
			w.unmount();
		}
		expect(THEME_DECOR.christmas.frame).toBe("lights");
		expect(THEME_DECOR.easter.frame).toBe("vine");
	});

	it("gives the frame's margins back to the zone rail and grips in edit mode", () => {
		const w = mount(ThemeDecor, {
			props: { ...base, look: "christmas", editing: true },
		});
		expect(w.find("[data-decor-frame]").exists()).toBe(false);
		expect(w.find("[data-decor-trim]").exists()).toBe(true);
	});

	it("is busier for special occasions, and mixes shapes", () => {
		const { christmas, easter, winter } = THEME_DECOR;
		expect(christmas.count).toBeGreaterThan(winter.count);
		expect(easter.count).toBeGreaterThan(winter.count);
		expect(new Set(particles(christmas, 1).map((p) => p.shape))).toEqual(
			new Set(["snowflake", "bethlehem", "angel", "star"]),
		);
		expect(new Set(particles(easter, 1).map((p) => p.shape))).toEqual(
			new Set(["petal", "egg", "cross", "dove"]),
		);
	});

	it("keeps the Christian symbols in their own colours, and frames with them", () => {
		const shapes = (look: "christmas" | "easter", dark: boolean) => {
			const w = mount(ThemeDecor, { props: { ...base, look, dark } });
			return w;
		};
		const christmas = shapes("christmas", false);
		expect(christmas.findAll("[data-decor-bethlehem]")).toHaveLength(2);
		const easter = shapes("easter", true);
		expect(easter.findAll("[data-decor-cross]").length).toBeGreaterThan(4);
		// Every dove is white on the dark theme, whatever the turn.
		const doves = particles(THEME_DECOR.easter, 1)
			.map((p, i) => [p, i] as const)
			.filter(([p]) => p.shape === "dove");
		const styles = easter.findAll("[data-decor-shape]");
		for (const [, i] of doves)
			expect(styles[i]!.attributes("style")).toMatch(
				/#ffffff|rgb\(255, 255, 255\)/,
			);
	});

	it("stands each look's own scenery in the bottom corners, never in edit mode", () => {
		const scenes = new Set<string>();
		for (const look of SPECIAL_THEMES) {
			const w = mount(ThemeDecor, { props: { ...base, look } });
			const scenery = w.get("[data-decor-scenery]");
			expect(scenery.attributes("data-decor-scenery")).toBe(
				THEME_DECOR[look].scenery,
			);
			// Down to the dock's trim, where it stands.
			expect(scenery.attributes("height")).toBe(String(1736 + 8));
			// Two pieces, one at each corner (the palms are drawn as two trees).
			const pieces = scenery.findAll("[data-scene-piece]");
			if (look === "summer") {
				expect(scenery.findAll(":scope > g")).toHaveLength(2);
			} else {
				expect(pieces).toHaveLength(2);
				const [left, right] = pieces.map((p) =>
					Number(/translate\((\d+)/.exec(p.attributes("transform") ?? "")?.[1]),
				);
				expect(left).toBeLessThan(40);
				expect(right).toBeGreaterThan(1080 / 2);
			}
			scenes.add(scenery.attributes("data-decor-scenery")!);
			w.unmount();
		}
		expect(scenes.size).toBe(SPECIAL_THEMES.length);
		// The Christian festivals keep their Christian scenes.
		expect(THEME_DECOR.christmas.scenery).toBe("nativity");
		expect(THEME_DECOR.easter.scenery).toBe("calvary");
		const editing = mount(ThemeDecor, {
			props: { ...base, look: "summer", editing: true },
		});
		expect(editing.find("[data-decor-scenery]").exists()).toBe(false);
	});

	it("keeps moving while a display that only reports being off is still seen, and stops under full software dimming", async () => {
		// Like the windowed dev shell: the platform "turns the display off", but the window stays.
		const platform: PlatformAdapter = {
			...nullPlatform,
			display: { setPower: async () => {}, setBrightness: async () => {} },
		};
		const { wrapper, core } = await mountApp({ platform });
		core.settings.update({ specialTheme: { theme: "winter" } });
		const sleep = { channel: "ui", source: "ui" } as const;
		await core.invoke("display.sleep", {}, sleep);
		await settle();
		expect(core.state.get("display")).toMatchObject({
			power: "off",
			path: "platform",
		});
		expect(wrapper.get("[data-decor]").classes()).not.toContain(
			"decor--paused",
		);
		core.stop();

		// Software dimming draws the black itself: nothing behind it needs to move.
		const soft = await mountApp();
		soft.core.settings.update({ specialTheme: { theme: "winter" } });
		await soft.core.invoke("display.sleep", {}, sleep);
		await settle();
		expect(soft.core.state.get("display")).toMatchObject({ softwareDim: 1 });
		expect(soft.wrapper.get("[data-decor]").classes()).toContain(
			"decor--paused",
		);
		await soft.core.invoke("display.wake", {}, sleep);
		await settle();
		expect(soft.wrapper.get("[data-decor]").classes()).not.toContain(
			"decor--paused",
		);
		soft.core.stop();
	});

	it("puts opened apps over the scenery, and leaves glance elements under it", async () => {
		const { wrapper, core } = await mountApp();
		core.settings.update({ specialTheme: { theme: "summer" } });
		await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "shared" } },
			{ channel: "ui", source: "ui" },
		);
		await settle();
		expect(wrapper.find("[data-decor-scenery]").exists()).toBe(true);
		const apps = wrapper.findAll(".slot--app");
		expect(apps).toHaveLength(1);
		expect(apps[0]!.find('[data-widget-type="recipes"]').exists()).toBe(true);
		// The clock is a glance element: not lifted.
		const clock = wrapper.get('[data-widget-type="clock"]');
		expect(
			clock.element.closest(".slot")?.classList.contains("slot--app"),
		).toBe(false);
		core.stop();
	});

	it("sits 8 px over the dock's top edge, in the layout's margin, and no higher", () => {
		const w = mount(ThemeDecor, { props: { ...base, look: "winter" } });
		const trim = w.get("[data-decor-trim]");
		expect(trim.attributes("height")).toBe("20");
		// 12 px of it inside the dock's top padding.
		expect(trim.attributes("style")).toContain("inset-block-end: 172px");
		// The drifting shapes stay above the dock.
		expect(w.get("[data-decor-sky]").attributes("style")).toContain(
			"block-size: 1736px",
		);
	});

	it("holds still with reduced motion, and stops while the display is off", () => {
		const still = mount(ThemeDecor, {
			props: { ...base, look: "autumn", still: true },
		});
		expect(still.get("[data-decor]").classes()).toContain("decor--still");
		const off = mount(ThemeDecor, {
			props: { ...base, look: "autumn", paused: true },
		});
		expect(off.get("[data-decor]").classes()).toContain("decor--paused");
	});

	it("uses the dark colours on the dark theme", () => {
		const w = mount(ThemeDecor, {
			props: { ...base, look: "summer", dark: true },
		});
		const colour = w.get("[data-decor-shape]").attributes("style");
		// The DOM may keep the colour as written or as rgb().
		const forms = (c: string) => [
			c,
			`rgb(${[1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)).join(", ")})`,
		];
		const { light, dark } = THEME_DECOR.summer.colours;
		expect(dark.flatMap(forms).some((c) => colour?.includes(c))).toBe(true);
		expect(light.flatMap(forms).some((c) => colour?.includes(c))).toBe(false);
	});

	it("scatters the same way every time, spread across, and gently", () => {
		const a = particles(THEME_DECOR.winter, 42);
		expect(particles(THEME_DECOR.winter, 42)).toEqual(a);
		for (const [i, p] of a.entries()) {
			expect(p.x).toBeGreaterThanOrEqual(i / a.length);
			expect(p.x).toBeLessThan((i + 1) / a.length);
			// Gentle: no pass quicker than 18 s, and the flutter no quicker than 3 s.
			expect(p.durationS).toBeGreaterThanOrEqual(18);
			expect(p.durationS).toBeLessThanOrEqual(64);
			expect(p.swayS).toBeGreaterThanOrEqual(3);
			expect(p.delayS).toBeLessThanOrEqual(0);
		}
	});

	it("moves each shape at its own speed, nearer (bigger) ones faster, and lets them flutter", () => {
		const all = particles(THEME_DECOR.christmas, 7);
		const bySize = [...all].sort((a, b) => a.sizePx - b.sizePx);
		const small = bySize.slice(0, 6);
		const big = bySize.slice(-6);
		const mean = (ps: typeof all) =>
			ps.reduce((sum, p) => sum + p.durationS, 0) / ps.length;
		expect(mean(big)).toBeLessThan(mean(small) - 10);
		expect(new Set(all.map((p) => p.durationS)).size).toBeGreaterThan(10);
		expect(new Set(all.map((p) => p.swayS)).size).toBeGreaterThan(10);
		// Bubbles sway but hold their shape; leaves tumble.
		for (const p of particles(THEME_DECOR.summer, 7)) expect(p.rockDeg).toBe(0);
		for (const p of particles(THEME_DECOR.autumn, 7))
			expect(p.rockDeg).toBeGreaterThanOrEqual(27);
		const w = mount(ThemeDecor, { props: { ...base, look: "autumn" } });
		const shape = w.get("[data-decor-shape]");
		expect(shape.attributes("style")).toContain("--sway:");
		expect(shape.get(".decor__sway").attributes("style")).toContain(
			"animation-duration",
		);
	});

	it("shows with the look unless the admin turned them off", async () => {
		const { wrapper, core } = await mountApp();
		const decor = () => wrapper.find("[data-decor]");
		expect(decor().exists()).toBe(false);
		core.settings.update({ specialTheme: { theme: "spring" } });
		await settle();
		expect(decor().attributes("data-decor")).toBe("spring");
		core.settings.update({
			specialTheme: { theme: "spring", decorations: false },
		});
		await settle();
		expect(decor().exists()).toBe(false);
		expect(document.documentElement.dataset.look).toBe("spring");
		core.settings.update({
			specialTheme: { theme: "spring" },
			highContrast: true,
		});
		await settle();
		expect(decor().exists()).toBe(false);
		core.stop();
	});
});
