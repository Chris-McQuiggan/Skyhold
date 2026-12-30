import { afterEach, describe, expect, it, vi } from "vitest";
import { forcedFailures } from "../src/layout/failures";
import {
	buttonByText,
	mountApp,
	settle,
	tapApp,
	selectElement,
} from "./helpers";

afterEach(() => {
	forcedFailures.clear();
	vi.useRealTimers();
	document.body.innerHTML = "";
});

describe("ambient view", () => {
	it("renders the clock and the dock", async () => {
		const { wrapper, core } = await mountApp();
		expect(wrapper.find('[data-widget-type="clock"]').exists()).toBe(true);
		expect(wrapper.find("nav").text()).toContain("Home");
		core.stop();
	});
});

describe("special theme", () => {
	it("shows on its days, not before, and gives way to high contrast", async () => {
		const { core } = await mountApp();
		const root = document.documentElement;
		const today = Temporal.Now.zonedDateTimeISO(
			core.settings.get().timeZone,
		).toPlainDate();
		const day = (n: number) => today.add({ days: n }).toString();
		expect(root.dataset.look).toBeUndefined();

		core.settings.update({
			specialTheme: { theme: "christmas", from: day(-1), to: day(1) },
		});
		await settle();
		expect(root.dataset.look).toBe("christmas");

		core.settings.update({ highContrast: true });
		await settle();
		expect(root.dataset.look).toBeUndefined();

		core.settings.update({
			highContrast: false,
			specialTheme: { theme: "christmas", from: day(5) },
		});
		await settle();
		expect(root.dataset.look).toBeUndefined();

		core.settings.update({ specialTheme: { theme: "christmas" } });
		await settle();
		expect(root.dataset.look).toBe("christmas");
		core.settings.update({ specialTheme: null });
		await settle();
		expect(root.dataset.look).toBeUndefined();
		core.stop();
	});

	it("shows a yearly one around its occasion, unless a one-off overrides it", async () => {
		const { core } = await mountApp();
		const root = document.documentElement;
		const today = Temporal.Now.zonedDateTimeISO(
			core.settings.get().timeZone,
		).toPlainDate();
		// Today's month and day as the occasion: on from today, and never on again until next year.
		const on = today.toString().slice(5);
		core.settings.update({
			specialThemeYearly: [{ theme: "space", on, before: 0, after: 2 }],
		});
		await settle();
		expect(root.dataset.look).toBe("space");
		// A one-off gives way to it, unless it overrides.
		core.settings.update({ specialTheme: { theme: "medieval" } });
		await settle();
		expect(root.dataset.look).toBe("space");
		core.settings.update({
			specialTheme: { theme: "medieval", override: true },
		});
		await settle();
		expect(root.dataset.look).toBe("medieval");
		core.settings.update({
			specialTheme: null,
			specialThemeYearly: [
				{
					theme: "space",
					on: today.add({ days: 10 }).toString().slice(5),
					before: 3,
					after: 2,
				},
			],
		});
		await settle();
		expect(root.dataset.look).toBeUndefined();
		core.stop();
	});
});

describe("locale switching (M1 exit check)", () => {
	it("swaps scaffold strings when the locale setting changes", async () => {
		const { wrapper, core } = await mountApp();
		expect(wrapper.find("nav").text()).toContain("Home");
		await core.invoke(
			"settings.update",
			{ locale: "de-DE" },
			{ channel: "ui", source: "ui" },
		);
		await settle();
		expect(wrapper.find("nav").text()).toContain("Start");
		expect(wrapper.find("nav").text()).not.toContain("Home");
		expect(document.documentElement.lang).toBe("de-DE");
		core.stop();
	});
});

describe("fail-soft widget frames (M1 exit check)", () => {
	it("shows an unavailable tile for a failing widget without affecting the others", async () => {
		forcedFailures.add("weather");
		const { wrapper, core } = await mountApp();
		const weather = wrapper.get('[data-widget-type="weather"]');
		expect(weather.find('[role="alert"]').text()).toContain(
			"Weather isn't working right now",
		);
		expect(
			wrapper.get('[data-widget-type="clock"]').find('[role="alert"]').exists(),
		).toBe(false);
		expect(
			wrapper
				.get('[data-widget-type="photos"]')
				.find('[role="alert"]')
				.exists(),
		).toBe(false);

		forcedFailures.delete("weather");
		await weather.get("button").trigger("click");
		await settle();
		expect(
			wrapper
				.get('[data-widget-type="weather"]')
				.find('[role="alert"]')
				.exists(),
		).toBe(false);
		core.stop();
	});

	it("keeps close available on a failed app widget", async () => {
		forcedFailures.add("recipes");
		const { wrapper, core } = await mountApp();
		await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "adult" } },
			{ channel: "ui", source: "ui" },
		);
		await settle();
		const frame = wrapper.get('[data-widget-type="recipes"]');
		expect(frame.find('[role="alert"]').exists()).toBe(true);
		await frame.get("[data-frame-close]").trigger("click");
		await settle();
		expect(wrapper.find('[data-widget-type="recipes"]').exists()).toBe(false);
		core.stop();
	});
});

describe("tap-to-target placement", () => {
	it("shows labelled targets, then opens into the chosen zone", async () => {
		const { wrapper, core } = await mountApp();
		await tapApp(wrapper, "recipes");
		expect(wrapper.text()).toContain("Where should Recipes open? Tap a target");
		const adult = wrapper.get('[data-target-id="zone:adult"]');
		expect(adult.text()).toContain("Open here");
		expect(wrapper.get('[data-target-id="zone:shared"]').text()).toContain(
			"takes the place of the home screen items here",
		);

		await adult.trigger("click");
		await settle();
		expect(core.widgets.isAmbient()).toBe(false);
		expect(wrapper.find('[data-widget-type="recipes"]').exists()).toBe(true);
		expect(wrapper.find("[data-target-id]").exists()).toBe(false);
		core.stop();
	});

	it("cancels with the Cancel button and after 10 seconds", async () => {
		const { wrapper, core } = await mountApp();
		await tapApp(wrapper, "draw");
		await buttonByText(wrapper, "Cancel").trigger("click");
		await settle();
		expect(wrapper.find("[data-target-id]").exists()).toBe(false);

		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
		await tapApp(wrapper, "draw");
		vi.advanceTimersByTime(10_500);
		vi.useRealTimers();
		await settle();
		expect(wrapper.find("[data-target-id]").exists()).toBe(false);
		expect(core.state.get("layout.current.templateId")).toBe("ambient");
		core.stop();
	});
});

describe("timers", () => {
	it("starts a timer with two taps from the dock and shows it in the ambient view", async () => {
		const { wrapper, core } = await mountApp();
		await wrapper.get('[data-dock="timer"]').trigger("click");
		await settle();
		await buttonByText(wrapper, "5 min").trigger("click");
		await settle();
		const timers = Object.values(core.state.get("timers.items"));
		expect(timers).toMatchObject([{ durationMs: 300_000 }]);
		expect(wrapper.get('[data-widget-type="ambient-timers"]').text()).toMatch(
			/0[45]:\d\d/,
		);
		core.stop();
	});

	it("shows running timers in the dock when the layout does not", async () => {
		const { wrapper, core } = await mountApp();
		await core.invoke(
			"timer.start",
			{ durationMs: 120_000, label: "Pastry" },
			{ channel: "ui", source: "ui" },
		);
		await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "shared" } },
			{ channel: "ui", source: "ui" },
		);
		await settle();
		expect(wrapper.find("nav").text()).toContain("Pastry");
		core.stop();
	});

	it("shows a finished timer as Done in its own place, with Stop and +1 min, keeping others visible", async () => {
		const { wrapper, core } = await mountApp();
		await core.invoke(
			"timer.start",
			{ durationMs: 1000, label: "Eggs" },
			{ channel: "ui", source: "ui" },
		);
		await core.invoke(
			"timer.start",
			{ durationMs: 600_000, label: "Stock" },
			{ channel: "ui", source: "ui" },
		);
		await new Promise((r) => setTimeout(r, 1100));
		await settle();
		const element = wrapper.get('[data-widget-type="ambient-timers"]');
		const done = element.get(".timer--done");
		expect(done.text()).toContain("Eggs");
		expect(done.text()).toContain("Done");
		expect(element.text()).toContain("Stock");
		await done
			.findAll("button")
			.find((b) => b.text() === "+1 min")!
			.trigger("click");
		await settle();
		const timers = Object.values(core.state.get("timers.items"));
		expect(timers.find((x) => x.label === "Eggs")).toMatchObject({
			durationMs: 60_000,
			state: "running",
		});
		core.stop();
	});

	it("stops all done timers at once", async () => {
		const { wrapper, core } = await mountApp();
		for (const label of ["A", "B", "C"])
			await core.invoke(
				"timer.start",
				{ durationMs: 1000, label },
				{ channel: "ui", source: "ui" },
			);
		await core.invoke(
			"timer.start",
			{ durationMs: 600_000, label: "Running" },
			{ channel: "ui", source: "ui" },
		);
		await new Promise((r) => setTimeout(r, 1100));
		await settle();
		const element = wrapper.get('[data-widget-type="ambient-timers"]');
		expect(element.findAll(".chip--done").map((c) => c.text())).toEqual([
			"CDone",
		]);
		await buttonByText(wrapper, "Stop all done (3)").trigger("click");
		await settle();
		const left = Object.values(core.state.get("timers.items")).map(
			(x) => x.label,
		);
		expect(left).toEqual(["Running"]);
		core.stop();
	});
});

describe("notifications", () => {
	const ui = { channel: "ui", source: "ui" } as const;

	it("shows an interrupt above the layout with Dismiss in the shared zone, and never covers the dock", async () => {
		const { wrapper, core } = await mountApp();
		await core.invoke(
			"notify.raise",
			{ urgency: "interrupt", title: "Doorbell", content: { kind: "camera" } },
			ui,
		);
		await settle();
		const overlay = wrapper.get('[role="alertdialog"]');
		expect(overlay.text()).toContain("Doorbell");
		expect(overlay.get(".interrupt__controls").text()).toContain("Dismiss");
		// The dimmed area stops at the dock; the card is anchored to its bottom (see CSS).
		expect(wrapper.get(".interrupt").attributes("style")).toContain(
			"block-size: 1736px",
		);
		await buttonByText(wrapper, "Dismiss").trigger("click");
		await settle();
		expect(wrapper.find('[role="alertdialog"]').exists()).toBe(false);
		core.stop();
	});

	it("opens notices and the doorbell where the setting says, and just above the dock by default", async () => {
		const { wrapper, core } = await mountApp();
		const spacers = () =>
			wrapper.findAll(".place").map((p) => p.attributes("style"));
		await core.invoke("notify.raise", { urgency: "notice", title: "Post" }, ui);
		await core.invoke(
			"notify.raise",
			{ urgency: "interrupt", title: "Doorbell", content: { kind: "camera" } },
			ui,
		);
		await settle();
		// By default the spacer takes all the room above, so both sit just above the dock.
		expect(spacers()).toEqual([
			expect.stringContaining("flex-grow: 1; flex-shrink: 1; flex-basis: 0px"),
			expect.stringContaining("flex-grow: 1; flex-shrink: 1; flex-basis: 0px"),
		]);
		// A quarter of the way down a 1920 px screen: the spacer holds them at 480 px, and gives
		// way (it may shrink) when they would not fit above the dock.
		expect(
			(await core.invoke("settings.update", { noticeTopPct: 25 }, ui)).status,
		).toBe("ok");
		await settle();
		expect(spacers()).toEqual([
			expect.stringContaining(
				"flex-grow: 0; flex-shrink: 1; flex-basis: 480px",
			),
			expect.stringContaining(
				"flex-grow: 0; flex-shrink: 1; flex-basis: 480px",
			),
		]);
		expect(
			(await core.invoke("settings.update", { noticeTopPct: 101 }, ui)).status,
		).not.toBe("ok");
		await core.invoke("settings.update", { noticeTopPct: null }, ui);
		await settle();
		expect(spacers()[0]).toContain("flex-grow: 1");
		core.stop();
	});

	it("dismisses an alarm card with the same close button as any other card", async () => {
		const { wrapper, core } = await mountApp();
		await core.invoke(
			"notify.raise",
			{ urgency: "alarm", title: "Freezer door open" },
			ui,
		);
		await settle();
		const card = wrapper.get('article[role="alert"]');
		expect(card.text()).toContain("Freezer door open");
		await card.get('button[aria-label="Dismiss"]').trigger("click");
		await settle();
		expect(wrapper.find('article[role="alert"]').exists()).toBe(false);
		core.stop();
	});

	it("lists timed-out notifications in the center, with a badge on Apps until it opens", async () => {
		const { wrapper, core } = await mountApp({
			notificationPolicy: {
				defaultTimeoutMs: {
					info: 1000,
					notice: 300_000,
					alarm: 600_000,
					interrupt: 600_000,
				},
			},
		});
		// From outside (an automation over MQTT): kept, and unseen if nobody sees it.
		await core.invoke(
			"notify.raise",
			{ urgency: "info", title: "Washing done" },
			{ channel: "mqtt", source: "mqtt" },
		);
		// From the screen: a confirmation of what someone just did, never kept.
		await core.invoke(
			"notify.raise",
			{ urgency: "info", title: "Added to the queue" },
			ui,
		);
		await core.invoke(
			"notify.raise",
			{ urgency: "notice", title: "Bins tonight" },
			{ channel: "mqtt", source: "mqtt" },
		);
		await settle();
		expect(wrapper.text()).toContain("Washing done");
		expect(wrapper.text()).toContain("Added to the queue");
		await new Promise((r) => setTimeout(r, 1100));
		await settle();
		expect(wrapper.find('[data-dock="missed"]').exists()).toBe(false);
		expect(wrapper.get('[data-dock="unseen"]').text()).toBe("1");
		await wrapper.get('[data-dock="apps"]').trigger("click");
		await settle();
		const button = wrapper.get('[data-apps="notifications"]');
		expect(button.text()).toContain("1");
		await button.trigger("click");
		await settle();
		const center = wrapper.get('[role="dialog"]');
		expect(center.text()).toContain("Notifications");
		expect(center.get('[data-center="active"]').text()).toContain(
			"Bins tonight",
		);
		const ended = center.get('[data-center="ended"]');
		expect(ended.text()).toContain("Washing done");
		expect(ended.text()).toContain("Timed out");
		expect(center.text()).not.toContain("Added to the queue");
		// Opening the center marks it seen: the badges go, the entry stays until archived.
		expect(wrapper.find('[data-dock="unseen"]').exists()).toBe(false);
		await center
			.get('[data-center="active"]')
			.findAll("button")
			.find((b) => b.text() === "Dismiss")!
			.trigger("click");
		await settle();
		expect(
			wrapper.findAll('[data-center="ended"]').map((e) => e.text()),
		).toEqual([
			expect.stringContaining("Dismissed"),
			expect.stringContaining("Timed out"),
		]);
		expect(wrapper.find('[data-dock="unseen"]').exists()).toBe(false);
		await wrapper.get('[data-center="ended"] button').trigger("click");
		await settle();
		expect(wrapper.findAll('[data-center="ended"]')).toHaveLength(1);
		await wrapper.get('[data-center="archive-all"]').trigger("click");
		await settle();
		expect(wrapper.get('[role="dialog"]').text()).toContain("No notifications");
		core.stop();
	});
});

describe("return to the ambient view", () => {
	it("offers Resume in the dock after an automatic return, and restores the widget", async () => {
		const { wrapper, core } = await mountApp();
		await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "adult" } },
			{ channel: "ui", source: "ui" },
		);
		core.widgets.returnToAmbient(60_000);
		await settle();
		expect(wrapper.find('[data-widget-type="recipes"]').exists()).toBe(false);
		await wrapper.get('[data-dock="resume"]').trigger("click");
		await settle();
		expect(wrapper.find('[data-widget-type="recipes"]').exists()).toBe(true);
		expect(wrapper.find('[data-dock="resume"]').exists()).toBe(false);
		core.stop();
	});
});

describe("many timers", () => {
	const ui = { channel: "ui", source: "ui" } as const;
	async function startFive(core: Awaited<ReturnType<typeof mountApp>>["core"]) {
		for (const [label, minutes] of [
			["E", 5],
			["A", 1],
			["D", 4],
			["B", 2],
			["C", 3],
		] as const)
			await core.invoke(
				"timer.start",
				{ durationMs: minutes * 60_000, label },
				ui,
			);
	}

	it("shows every timer in the ambient view, the two soonest large and the rest as chips", async () => {
		const { wrapper, core } = await mountApp();
		await startFive(core);
		await settle();
		const element = wrapper.get('[data-widget-type="ambient-timers"]');
		expect(
			element.findAll(".timer .timer__label").map((l) => l.text()),
		).toEqual(["A", "B"]);
		expect(element.findAll(".chip .chip__label").map((l) => l.text())).toEqual([
			"C",
			"D",
			"E",
		]);
		await element.findAll(".chip")[0]!.trigger("click");
		await settle();
		expect(wrapper.get('[role="dialog"]').text()).toContain("Cancel timer");
		core.stop();
	});

	it("gives a timer a minute more each time that is pressed", async () => {
		const { wrapper, core } = await mountApp();
		await core.invoke("timer.start", { durationMs: 300_000, label: "Tea" }, ui);
		await settle();
		const timers = () => Object.values(core.state.get("timers.items"));
		const { id } = timers()[0]!;
		await wrapper
			.get('[data-widget-type="ambient-timers"] .timer__text')
			.trigger("click");
		await settle();
		const more = buttonByText(wrapper, "+1 min");
		await more.trigger("click");
		await buttonByText(wrapper, "Pause").trigger("click");
		await settle();
		await more.trigger("click");
		await settle();
		expect(timers()).toMatchObject([
			{ id, state: "paused", durationMs: 300_000, totalMs: 420_000 },
		]);
		// Its controls stay, with the time that it has now.
		expect(wrapper.get('[role="dialog"] output').text()).toMatch(/^0?7:00$/);
		core.stop();
	});

	it("shows two timers in the dock and the rest behind +n, which lists them all", async () => {
		const { wrapper, core } = await mountApp();
		await startFive(core);
		await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "shared" } },
			ui,
		);
		await settle();
		const dock = wrapper.get("nav");
		expect(dock.findAll(".dock__timer:not(.dock__timer--more)")).toHaveLength(
			2,
		);
		expect(dock.findAll('.dock__timer [role="progressbar"]')).toHaveLength(2);
		await dock.get('[data-dock="timer-list"]').trigger("click");
		await settle();
		const list = wrapper.get('[role="dialog"]');
		expect(list.findAll(".timer__label").map((l) => l.text())).toEqual([
			"A",
			"B",
			"C",
			"D",
			"E",
		]);
		const row = (label: string) =>
			list.findAll(".sheet__item").find((x) => x.text().includes(label))!;
		const states = () =>
			Object.fromEntries(
				Object.values(core.state.get("timers.items")).map((x) => [
					x.label,
					x.state,
				]),
			);
		await row("B").get('[aria-label="Pause"]').trigger("click");
		await row("C").get('[aria-label="Cancel timer"]').trigger("click");
		await settle();
		expect(states()).toEqual({
			A: "running",
			B: "paused",
			D: "running",
			E: "running",
		});
		expect(list.findAll(".sheet__item")).toHaveLength(4);
		await row("E").get(".timer__text").trigger("click");
		await settle();
		expect(wrapper.get('[role="dialog"]').text()).toContain("Cancel timer");
		core.stop();
	});
});

describe("idle timers element", () => {
	it("offers the latest timer and every preset, and Custom opens the number pad", async () => {
		const { wrapper, core } = await mountApp();
		const element = () => wrapper.get('[data-widget-type="ambient-timers"]');
		expect(
			element()
				.findAll("[data-starter]")
				.map((b) => b.text()),
		).toEqual(["1 min", "3 mins", "5 mins", "10 mins", "15 mins"]);
		await element().findAll("[data-starter]")[2]!.trigger("click");
		await settle();
		const first = Object.values(core.state.get("timers.items"));
		expect(first).toMatchObject([{ durationMs: 300_000 }]);
		await core.invoke(
			"timer.cancel",
			{ timerId: first[0]!.id },
			{ channel: "ui", source: "ui" },
		);
		for (const [label, ms] of [
			["Eggs", 240_000],
			["Pasta", 540_000],
		] as const) {
			const r = (await core.invoke(
				"timer.start",
				{ durationMs: ms, label },
				{ channel: "ui", source: "ui" },
			)) as { value: { timerId: string } };
			await core.invoke(
				"timer.cancel",
				{ timerId: r.value.timerId },
				{ channel: "ui", source: "ui" },
			);
		}
		await settle();
		expect(
			element()
				.findAll("[data-starter]")
				.map((b) => b.text()),
		).toEqual([
			"Pasta9 mins",
			"1 min",
			"3 mins",
			"5 mins",
			"10 mins",
			"15 mins",
		]);

		await buttonByText(wrapper, "Custom…").trigger("click");
		await settle();
		const sheet = wrapper.get('[role="dialog"]');
		expect(sheet.find('output[aria-label="Type the time"]').exists()).toBe(
			true,
		);
		core.stop();
	});

	it("never shows a new timer as longer than its duration", async () => {
		const { remaining } = await import("../src/timers");
		const timer = {
			id: "t",
			durationMs: 300_000,
			state: "running" as const,
			endsAt: 1_300_500,
			createdAt: 0,
			origin: { instanceId: "x" },
		};
		expect(remaining(timer, 1_000_000)).toBe(300_000);
	});
});

describe("calendar views", () => {
	const ui = { channel: "ui", source: "ui" } as const;
	function feed(core: Awaited<ReturnType<typeof mountApp>>["core"]) {
		const today = Temporal.Now.plainDateISO("Europe/London");
		const at = (days: number, time: string) =>
			`${today.add({ days }).toString()}T${time}:00Z`;
		core.capabilities.update("ha", "calendar.events", {
			calendars: [{ id: "calendar.family", name: "Family" }],
			events: [
				{
					id: "a",
					calendarId: "calendar.family",
					title: "Swimming",
					start: at(0, "23:00"),
					end: at(0, "23:30"),
					allDay: false,
				},
				{
					id: "b",
					calendarId: "calendar.family",
					title: "Bin day",
					start: today.add({ days: 1 }).toString(),
					end: today.add({ days: 2 }).toString(),
					allDay: true,
				},
			],
			rangeStart: at(-35, "00:00"),
			rangeEnd: at(62, "00:00"),
			updatedAt: at(0, "00:00"),
		});
	}

	/** Sets the ambient calendar element's own settings, as edit mode does (ADR-025). */
	async function configureAgenda(
		core: Awaited<ReturnType<typeof mountApp>>["core"],
		options: Record<string, unknown>,
	) {
		const band = core.widgets
			.currentLayout()
			.bands.find((b) => b.slots.some((s) => s.element === "agenda"))!;
		const slot = band.slots.find((s) => s.element === "agenda")!;
		await core.invoke("layout.edit", { active: true }, ui);
		const result = await core.invoke(
			"layout.configure",
			{ bandId: band.id, slotId: slot.id, options },
			ui,
		);
		expect(result.status).toBe("ok");
		await core.invoke("layout.edit", { active: false }, ui);
		await settle();
	}

	it("chooses the ambient calendar's view from its settings in edit mode", async () => {
		const { wrapper, core } = await mountApp();
		feed(core);
		await core.invoke("layout.edit", { active: true }, ui);
		await settle();
		await selectElement(wrapper, "agenda");
		const placeholder = wrapper.get('[data-placeholder="agenda"]');
		await placeholder.get("[data-element-settings]").trigger("click");
		await settle();
		const dialog = wrapper.get('[data-element-settings-for="agenda"]');
		// A choice of value is a row of buttons, not tabs.
		expect(dialog.find('[role="tab"]').exists()).toBe(false);
		await dialog.get('[data-choice="month"]').trigger("click");
		await settle();
		const slot = core.widgets
			.currentLayout()
			.bands.flatMap((b) => b.slots)
			.find((s) => s.element === "agenda")!;
		expect(slot.options).toEqual({ view: "month" });
		await core.invoke("layout.edit", { active: false }, ui);
		await settle();
		expect(
			wrapper.get('[data-widget-type="agenda"]').find(".month").exists(),
		).toBe(true);
		core.stop();
	});

	it("sets the weather element's default page from its settings in edit mode", async () => {
		const { wrapper, core } = await mountApp();
		await core.invoke("layout.edit", { active: true }, ui);
		await settle();
		await selectElement(wrapper, "weather");
		await wrapper.get('[data-element-settings="weather"]').trigger("click");
		await settle();
		const dialog = wrapper.get('[data-element-settings-for="weather"]');
		await dialog.get('[data-choice="days"]').trigger("click");
		await settle();
		const slot = core.widgets
			.currentLayout()
			.bands.flatMap((b) => b.slots)
			.find((s) => s.element === "weather")!;
		expect(slot.options).toEqual({ defaultPage: "days" });
		await dialog.get("[data-turn-pages]").trigger("click");
		await settle();
		expect(
			core.widgets
				.currentLayout()
				.bands.flatMap((b) => b.slots)
				.find((s) => s.element === "weather")!.options,
		).toEqual({ defaultPage: "days", turnPages: false });
		core.stop();
	});

	it("shows the configured view in the ambient element", async () => {
		const { wrapper, core } = await mountApp();
		feed(core);
		await configureAgenda(core, { view: "month" });
		const element = wrapper.get('[data-widget-type="agenda"]');
		expect(element.find(".month").exists()).toBe(true);
		await configureAgenda(core, { view: "week" });
		expect(
			wrapper.get('[data-widget-type="agenda"]').find(".week").exists(),
		).toBe(true);
		core.stop();
	});

	it("shows markers in the ambient month by default, and titles when turned on", async () => {
		const { wrapper, core } = await mountApp();
		feed(core);
		await configureAgenda(core, { view: "month" });
		const month = () => wrapper.get('[data-widget-type="agenda"] .month');
		expect(month().find(".month__markers .month__marker").text()).toBe("F");
		expect(month().text()).not.toContain("Swimming");
		await configureAgenda(core, { monthTitles: true, monthMinTitlePx: 14 });
		expect(month().find(".month__title").text()).toContain("Swimming");
		// Not measured in the test DOM, so titles start at the configured minimum.
		expect(month().attributes("style")).toContain("--title-size: 14px");
		core.stop();
	});

	it("moves a short month cell's events beside the date, as markers when there are several", async () => {
		// Every cell measures 36 px with an 18 px date: no room for an event line below it.
		vi.stubGlobal(
			"ResizeObserver",
			class {
				constructor(private readonly report: ResizeObserverCallback) {}
				observe(target: Element) {
					this.report(
						[
							{
								target,
								contentRect: { width: 0, height: 0 },
							} as unknown as ResizeObserverEntry,
						],
						this as unknown as ResizeObserver,
					);
				}
				unobserve() {}
				disconnect() {}
			},
		);
		const client = vi
			.spyOn(HTMLElement.prototype, "clientHeight", "get")
			.mockImplementation(function (this: HTMLElement) {
				return this.classList.contains("month__cell") ? 36 : 0;
			});
		const offset = vi
			.spyOn(HTMLElement.prototype, "offsetHeight", "get")
			.mockImplementation(function (this: HTMLElement) {
				return this.classList.contains("month__date") ? 18 : 0;
			});
		try {
			const { wrapper, core } = await mountApp();
			const today = Temporal.Now.plainDateISO("Europe/London").toString();
			core.capabilities.update("ha", "calendar.events", {
				calendars: [{ id: "calendar.family", name: "Family" }],
				events: ["Swimming", "Dentist", "Football", "Piano"].map(
					(title, n) => ({
						id: `e${n}`,
						calendarId: "calendar.family",
						title,
						start: today,
						end: Temporal.PlainDate.from(today).add({ days: 1 }).toString(),
						allDay: true,
					}),
				),
				rangeStart: `${today}T00:00:00Z`,
				rangeEnd: `${Temporal.PlainDate.from(today).add({ days: 60 })}T00:00:00Z`,
				updatedAt: `${today}T00:00:00Z`,
			});
			await core.invoke(
				"widget.open",
				{ type: "agenda", target: { zone: "adult" } },
				ui,
			);
			await settle();
			const widget = () =>
				wrapper
					.findAll('[data-widget-type="agenda"]')
					.find((w) => w.find(".calendar--app").exists())!;
			await widget()
				.findAll('[role="tab"]')
				.find((t) => t.text() === "Month")!
				.trigger("click");
			await settle();
			const cell = widget().get(".month__cell--today");
			expect(cell.classes()).toContain("month__cell--inline");
			// Four events: two markers, then "+2", with no event lines.
			expect(cell.findAll(".month__marker")).toHaveLength(2);
			expect(cell.get(".month__more").text()).toBe("+2");
			expect(cell.find(".month__event").exists()).toBe(false);
			core.stop();
		} finally {
			client.mockRestore();
			offset.mockRestore();
			vi.unstubAllGlobals();
		}
	});

	it("switches views, moves through time and shows event details in the full widget", async () => {
		const { wrapper, core } = await mountApp();
		feed(core);
		await core.invoke(
			"widget.open",
			{ type: "agenda", target: { zone: "adult" } },
			ui,
		);
		await settle();
		const widget = () =>
			wrapper
				.findAll('[data-widget-type="agenda"]')
				.find((w) => w.find(".calendar--app").exists())!;
		expect(widget().find(".agenda").exists()).toBe(true);

		await widget()
			.findAll('[role="tab"]')
			.find((t) => t.text() === "Week")!
			.trigger("click");
		await settle();
		expect(widget().find(".week").exists()).toBe(true);
		const firstDayBefore = widget().find(".week__date").text();
		await widget().get('button[aria-label="Next"]').trigger("click");
		await settle();
		expect(widget().find(".week__date").text()).not.toBe(firstDayBefore);
		await widget()
			.findAll("button")
			.find((b) => b.text() === "Now")!
			.trigger("click");
		await settle();

		await widget()
			.findAll('[role="tab"]')
			.find((t) => t.text() === "Month")!
			.trigger("click");
		await settle();
		await widget().get(".month__cell--today").trigger("click");
		await settle();
		expect(widget().find(".day").exists()).toBe(true);
		await widget()
			.findAll(".day__event")
			.find((e) => e.text().includes("Swimming"))!
			.trigger("click");
		await settle();
		expect(wrapper.get('[role="dialog"]').text()).toContain("Swimming");
		expect(
			core.widgets.instance(widget().attributes("data-widget-id")!)!.snapshot,
		).toMatchObject({ view: "day" });
		core.stop();
	});
});

describe("editing the layout (ADR-024)", () => {
	const ui = { channel: "ui", source: "ui" } as const;

	it("adds an element to a new band, recommending its zones, and removes it again", async () => {
		const { wrapper, core } = await mountApp();
		await core.invoke("layout.edit", { active: true }, ui);
		await settle();
		// The clock is already shown and allows only one; weather allows more.
		expect(wrapper.find('[data-element="clock"]').exists()).toBe(false);
		const chip = wrapper.get('[data-element="weather"]');
		await chip.trigger("keydown", { key: "Enter" });
		await settle();
		expect(chip.attributes("aria-pressed")).toBe("true");
		// The zones show where it suits, and so do the places.
		const fit = (zone: string) =>
			wrapper.get(`[data-zone-rail="${zone}"]`).attributes("data-zone-fit");
		expect([fit("stretch"), fit("adult"), fit("shared")]).toEqual([
			"good",
			"good",
			"poor",
		]);
		const place = wrapper.get('[data-place="new-shared-4"]');
		expect(place.classes()).toContain("place--poor");
		expect(place.attributes("aria-label")).toContain("Not recommended here");
		await place.trigger("click");
		await settle();
		const bands = () => core.widgets.currentLayout().bands;
		expect(bands()).toHaveLength(5);
		expect(bands()[4]).toMatchObject({
			zone: "shared",
			slots: [{ element: "weather" }],
		});
		expect(wrapper.find("[data-place]").exists()).toBe(false);

		// Its controls show when it is tapped. The band goes with its only element.
		const slotId = bands()[4]!.slots[0]!.id;
		expect(wrapper.find(`[data-remove="${slotId}"]`).exists()).toBe(false);
		wrapper
			.get(`[data-band-id="${bands()[4]!.id}"] .slot__edit`)
			.element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
		await settle();
		expect(
			wrapper
				.get(`[data-band-id="${bands()[4]!.id}"] [data-note="zone"]`)
				.text(),
		).toContain("Not recommended here");
		await wrapper.get(`[data-remove="${slotId}"]`).trigger("click");
		await settle();
		expect(bands()).toHaveLength(4);
		await wrapper.get('[data-dock="undo"]').trigger("click");
		await settle();
		expect(bands()).toHaveLength(5);
		core.stop();
	});

	it("drags an element between others, with a gap where it would go, and off to remove it", async () => {
		const { wrapper, core } = await mountApp();
		await core.invoke("layout.edit", { active: true }, ui);
		await settle();
		const elements = () =>
			core.widgets
				.currentLayout()
				.bands.map((b) => b.slots.map((s) => s.element).join());
		const before = elements();
		const root = wrapper.get(".bands").element;
		const scale = Math.min(window.innerWidth / 1080, window.innerHeight / 1920);
		let overDock = false;
		document.elementsFromPoint = () => [
			overDock ? wrapper.get("nav").element : root,
		];
		const at = (x: number, y: number) => ({
			bubbles: true,
			pointerId: 2,
			clientX: x * scale,
			clientY: y * scale,
		});
		const send = async (
			el: EventTarget,
			type: string,
			x: number,
			y: number,
		) => {
			el.dispatchEvent(new PointerEvent(type, at(x, y)));
			await settle();
		};
		const timers = () =>
			wrapper
				.get('[data-placeholder="ambient-timers"]')
				.element.closest("[data-slot-id]")!
				.querySelector(".slot__edit")!;
		// Between the calendar and commute.
		await send(timers(), "pointerdown", 200, 1500);
		await send(window, "pointermove", 640, 1130);
		expect(
			wrapper.find('[data-band-id="agenda"] [data-gap="row"]').exists(),
		).toBe(true);
		expect(wrapper.find("[data-edit-ghost]").exists()).toBe(true);
		expect(elements()).toEqual(before);
		await send(window, "pointerup", 640, 1130);
		expect(elements()).toEqual([
			"clock,weather,assistant",
			"photos",
			"agenda,ambient-timers,commute",
			"now-playing",
		]);
		expect(wrapper.find("[data-gap]").exists()).toBe(false);

		// From the picker, to a row of its own at the foot of the screen.
		const chip = wrapper.get('[data-element="lights"]').element;
		await send(chip, "pointerdown", 500, 1780);
		await send(window, "pointermove", 500, 1725);
		expect(wrapper.find('[data-gap="new"]').exists()).toBe(true);
		await send(window, "pointerup", 500, 1725);
		expect(elements().at(-1)).toBe("lights");

		// A cancelled drag changes nothing, and dropping on the dock removes.
		const placed = elements();
		await send(timers(), "pointerdown", 500, 1200);
		await send(window, "pointermove", 500, 300);
		await send(window, "pointercancel", 500, 300);
		expect(elements()).toEqual(placed);
		await send(timers(), "pointerdown", 500, 1200);
		overDock = true;
		await send(window, "pointermove", 500, 1800);
		expect(wrapper.find('[data-dock="remove-element"]').exists()).toBe(true);
		await send(window, "pointerup", 500, 1800);
		expect(elements().join()).not.toContain("ambient-timers");
		core.stop();
	});

	it("toggles scrolling per element", async () => {
		const { wrapper, core } = await mountApp();
		await core.invoke("layout.edit", { active: true }, ui);
		await settle();
		// Scrolling is a toggle in the element's settings dialog.
		await selectElement(wrapper, "agenda");
		await wrapper.get('[data-element-settings="calendar"]').trigger("click");
		await settle();
		const toggle = () =>
			wrapper.get('[data-element-settings-for="agenda"] [role="switch"]');
		expect(toggle().attributes("aria-checked")).toBe("true");
		await toggle().trigger("click");
		await settle();
		expect(core.widgets.currentLayout().bands[2]!.slots[0]!.scroll).toBe(false);
		expect(toggle().attributes("aria-checked")).toBe("false");
		// The clock cannot scroll and has no settings of its own, so it has no settings dialog.
		expect(wrapper.find('[data-element-settings="clock"]').exists()).toBe(
			false,
		);
		core.stop();
	});

	it("shows placeholders instead of live widgets, keeping the widgets mounted", async () => {
		const { wrapper, core } = await mountApp();
		await core.invoke("layout.edit", { active: true }, ui);
		await settle();
		const clock = wrapper.get('[data-widget-type="clock"]');
		expect(clock.isVisible()).toBe(false);
		expect(wrapper.get('[data-placeholder="clock"]').text()).toContain("Clock");
		await core.invoke("layout.edit", { active: false }, ui);
		await settle();
		expect(wrapper.find('[data-placeholder="clock"]').exists()).toBe(false);
		expect(wrapper.get('[data-widget-type="clock"]').isVisible()).toBe(true);
		core.stop();
	});

	it("marks the element that does not fit", async () => {
		const { wrapper, core } = await mountApp();
		await core.invoke("layout.edit", { active: true }, ui);
		// A short band whose calendar then stops scrolling: the calendar no longer fits.
		const resize = (bandId: string, weight: number) =>
			core.invoke("widget.resize", { bandId, weight }, ui);
		expect((await resize("photos", 1.4)).status).toBe("ok");
		expect((await resize("agenda", 0.6)).status).toBe("ok");
		const configured = await core.invoke(
			"layout.configure",
			{ bandId: "agenda", slotId: "calendar", scroll: false },
			ui,
		);
		expect(configured.status).toBe("ok");
		await settle();
		const band = wrapper.get('[data-band-id="agenda"]');
		expect(band.classes()).toContain("band--small");
		// The sign is on the element that does not fit; it says why when tapped.
		const notes = band.findAll('[data-note="too-small"]');
		expect(notes).toHaveLength(1);
		expect(notes[0]!.attributes("aria-label")).toContain("Too small");
		expect(notes[0]!.text()).toBe("");
		expect(
			notes[0]!.element
				.closest("[data-placeholder]")
				?.getAttribute("data-placeholder"),
		).toBe("agenda");
		core.stop();
	});

	it("has a handle on every band boundary; between zones it moves only this layout's bands", async () => {
		const { wrapper, core } = await mountApp();
		await core.invoke("layout.edit", { active: true }, ui);
		await settle();
		const handles = wrapper
			.findAll(".handle--horizontal")
			.map((h) => h.attributes("data-handle"));
		expect(handles).toEqual([
			"glance/photos",
			"photos/agenda",
			"agenda/shared",
		]);
		const handle = wrapper.get('[data-handle="glance/photos"]');
		const at = (y: number) => ({ bubbles: true, pointerId: 3, clientY: y });
		handle.element.dispatchEvent(new PointerEvent("pointerdown", at(500)));
		handle.element.dispatchEvent(new PointerEvent("pointermove", at(560)));
		handle.element.dispatchEvent(new PointerEvent("pointerup", at(560)));
		await settle();
		// The pointer moves in screen px; the canvas is scaled to the test window.
		expect(
			core.widgets.currentLayout().splits?.stretchBottomPx,
		).toBeGreaterThan(320);
		expect(core.state.get("layout.zones.stretch.bottomPx")).toBe(320);
		core.stop();
	});

	it("hides the launcher while editing, with the editing controls on top and timers below", async () => {
		const { wrapper, core } = await mountApp();
		await core.invoke(
			"timer.start",
			{ durationMs: 120_000, label: "Pastry" },
			ui,
		);
		await settle();
		// The ambient view shows the timer itself, so the dock does not.
		expect(wrapper.find("nav").text()).not.toContain("Pastry");
		await core.invoke("layout.edit", { active: true }, ui);
		await settle();
		const nav = wrapper.get("nav");
		// Editing controls take the launcher's row; timers keep their own row below.
		const rows = nav.findAll(".dock__row");
		expect(rows[0]!.attributes("data-dock")).toBe("edit-controls");
		expect(rows[1]!.text()).toContain("Pastry");
		expect(nav.find('[data-app="recipes"]').exists()).toBe(false);
		expect(nav.find('[data-dock="apps"]').exists()).toBe(false);
		expect(nav.find('[data-dock="timer"]').exists()).toBe(false);
		await core.invoke("layout.edit", { active: false }, ui);
		await settle();
		expect(wrapper.find('[data-app="recipes"]').exists()).toBe(true);
		core.stop();
	});

	it("keeps running timers in the dock when the timers element is outside the shared zone", async () => {
		const { wrapper, core } = await mountApp();
		await core.invoke(
			"timer.start",
			{ durationMs: 120_000, label: "Pastry" },
			ui,
		);
		await core.invoke("layout.edit", { active: true }, ui);
		await core.invoke(
			"widget.move",
			{
				widgetId: "el-ambient-shared-timers",
				bandId: "agenda",
				slotId: "commute",
			},
			ui,
		);
		await core.invoke("layout.edit", { active: false }, ui);
		await settle();
		expect(wrapper.find("nav").text()).toContain("Pastry");
		core.stop();
	});
});
