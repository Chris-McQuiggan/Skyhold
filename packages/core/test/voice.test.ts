import type { PluginDefinition } from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CoreOptions, StoredConfiguredWidget } from "../src";
import { inProcessLauncher } from "../src/plugins/in-process";
import { nullPlatform } from "../src/platform";
import { addPlugin, assistant, makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

/** Every command that is open to voice (ADR-047), as the exposure table's test lists them. */
const EVERY = [
	"widget.open",
	"widget.close",
	"layout.apply",
	"media.play",
	"media.pause",
	"media.stop",
	"media.next",
	"media.previous",
	"media.mute",
	"audio.volume",
	"timer.dismiss",
	"timer.suggestion.accept",
	"notify.silence",
	"recipe.step",
	"recipe.read",
	"results.open",
];

/** A source of photos, lists and calendars, so that their apps are set up. */
const library = (): PluginDefinition => ({
	pluginId: "lib",
	version: "1",
	provides: ["photos", "lists", "calendar.events"],
	start() {},
});

const PHOTOS = ["Photos", "pictures"];
const TYPE_NAMES: Record<string, Record<string, string[]>> = {
	"en-GB": {
		agenda: ["Calendar", "diary"],
		draw: ["Draw"],
		lists: ["Lists", "list"],
		photos: PHOTOS,
	},
	"de-DE": {
		agenda: ["Kalender"],
		draw: ["Malen"],
		lists: ["Listen", "Liste"],
		photos: ["Fotos"],
	},
};

async function setup(
	grants: string[] = EVERY,
	{
		widgets,
		...options
	}: CoreOptions & { widgets?: StoredConfiguredWidget[] } = {},
) {
	const speaker = assistant();
	const core = makeCore({
		pluginLauncher: inProcessLauncher({
			lib: library,
			assistant: speaker.definition,
		}),
		widgetTypeNames: (type, locale) => TYPE_NAMES[locale]?.[type] ?? [],
		...options,
	});
	addPlugin(core, "lib");
	await settle();
	if (widgets) core.settings.update({ widgets });
	addPlugin(core, "assistant", grants);
	await settle();
	const open = () =>
		core.widgets
			.openApps()
			.map((w) => `${w.configured ?? w.type} in ${core.widgets.zoneOf(w.id)}`);
	const touch = async (configured: string, zone = "adult") => {
		const r = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ configured, target: { zone } },
			ui,
		);
		await vi.advanceTimersByTimeAsync(5);
		if (r.status !== "ok") throw new Error("not opened");
		return r.value.widgetId;
	};
	return { core, speaker, open, touch };
}

/** Until an assistant has been told of a change. */
const settle = () => vi.advanceTimersByTimeAsync(200);

describe("who may ask by voice (ADR-047)", () => {
	it("needs the command to be open to voice, and the instance to hold a grant for it", async () => {
		const { core, speaker } = await setup(["widget.open", "display.sleep"]);
		expect(await speaker.say("widget.open", { configured: "lists" })).toBe(
			"ok",
		);
		expect(await speaker.say("widget.close")).toBe("not-granted");
		// Granted by mistake: it is not open to voice.
		expect(await speaker.say("display.sleep")).toBe("not-exposed");
		expect(await speaker.say("widget.explode")).toBe("unknown-command");
		core.stop();
	});

	it("is for voice assistants, and is not what a plugin asks for itself", async () => {
		const other = assistant(["cast-target"]);
		const core = makeCore({
			pluginLauncher: inProcessLauncher({ assistant: other.definition }),
		});
		addPlugin(core, "assistant", EVERY);
		await settle();
		expect(await other.say("layout.apply", { layoutId: "ambient" })).toBe(
			"not-exposed",
		);
		expect(other.told).toEqual([]);
		core.stop();

		const { core: with_, speaker } = await setup();
		await expect(
			speaker.asPlugin("layout.apply", { layoutId: "ambient" }),
		).resolves.toMatchObject({ status: "rejected", reason: "not-exposed" });
		with_.stop();
	});

	it("names the assistant as who asked", async () => {
		const { core, speaker } = await setup();
		const sources: unknown[] = [];
		core.events.on("widget.opened", (e) =>
			sources.push((e.data as { source: string }).source),
		);
		await speaker.say("widget.open", { configured: "lists" });
		expect(sources).toEqual(["voice:assistant"]);
		core.stop();
	});
});

describe("what a voice assistant is told", () => {
	it("is what its grants need, and no more", async () => {
		const every = await setup();
		expect(Object.keys(every.speaker.now()!)).toEqual([
			"commands",
			"words",
			"apps",
			"lists",
			"appOpen",
			"recipe",
			"results",
			"offers",
			"media",
			"sounding",
		]);
		expect([...every.speaker.now()!.commands].sort()).toEqual(
			[...EVERY].sort(),
		);
		every.core.stop();

		const some = async (...grants: string[]) => {
			const { core, speaker } = await setup(grants);
			core.stop();
			const [commands, words, ...rest] = Object.keys(speaker.now()!);
			expect([commands, words]).toEqual(["commands", "words"]);
			return rest;
		};
		expect(await some()).toEqual([]);
		expect(await some("widget.open")).toEqual(["apps", "lists"]);
		expect(await some("widget.close")).toEqual(["appOpen"]);
		expect(await some("recipe.step")).toEqual(["recipe"]);
		expect(await some("recipe.read")).toEqual(["recipe"]);
		expect(await some("results.open")).toEqual(["results"]);
		expect(await some("timer.suggestion.accept")).toEqual(["offers"]);
		expect(await some("audio.volume")).toEqual(["media"]);
		expect(await some("notify.silence")).toEqual(["sounding"]);
		// Neither open to voice.
		expect(await some("display.sleep", "settings.update")).toEqual([]);
	});

	it("comes at once as it starts, again when it changes, and once for changes together", async () => {
		const { core, speaker, touch } = await setup();
		expect(speaker.told).toHaveLength(1);
		expect(speaker.now()).toMatchObject({ appOpen: false });
		await touch("lists");
		await touch("photos", "shared");
		await settle();
		expect(speaker.told).toHaveLength(2);
		expect(speaker.now()).toMatchObject({ appOpen: true });
		// A change that it need not know of.
		await touch("lists");
		core.settings.update({ theme: "dark" } as never);
		await settle();
		expect(speaker.told).toHaveLength(2);
		void core.plugins.restart("assistant");
		await settle();
		expect(speaker.told).toHaveLength(3);
		core.stop();
	});

	it("has the apps that Apps offers, by the names people use", async () => {
		const { core, speaker } = await setup(EVERY, {
			widgets: [
				{ id: "photos", type: "photos", hidden: true },
				{ id: "agenda", type: "agenda", name: "Diary" },
				{ id: "sam", type: "photos", name: "Sam's photos" },
				{ id: "travel", type: "commute", name: "Travel" },
			],
		});
		// Hidden, glance only, or without a source: not offered.
		expect(speaker.now()!.apps).toEqual([
			{ id: "agenda", type: "agenda", names: ["Diary", "Calendar"] },
			{ id: "lists", type: "lists", names: ["Lists", "list"] },
			{ id: "draw", type: "draw", names: ["Draw"] },
			// The other one is hidden, so "the pictures" are these.
			{ id: "sam", type: "photos", names: ["Sam's photos", ...PHOTOS] },
		]);
		core.settings.update({ locale: "de-DE" });
		await settle();
		expect(speaker.now()!.apps).toEqual([
			{
				id: "agenda",
				type: "agenda",
				names: ["Diary", "Kalender", "Calendar"],
			},
			{
				id: "lists",
				type: "lists",
				names: ["Listen", "Liste", "Lists", "list"],
			},
			{ id: "draw", type: "draw", names: ["Malen", "Draw"] },
			{
				id: "sam",
				type: "photos",
				names: ["Sam's photos", "Fotos", ...PHOTOS],
			},
		]);
		core.stop();
	});

	it("gives a name to the app that shows it alone, and any other to each that has it", async () => {
		const { core, speaker } = await setup(EVERY, {
			widgets: [
				{ id: "photos", type: "photos", name: "Frames" },
				{ id: "sam", type: "photos", name: "photos" },
			],
		});
		expect(speaker.now()!.apps).toMatchObject([
			{ id: "photos", names: ["Frames", "pictures"] },
			{ id: "agenda" },
			{ id: "lists" },
			{ id: "draw" },
			{ id: "sam", names: ["photos", "pictures"] },
		]);
		core.stop();
	});
});

describe("opening an app by voice", () => {
	it("opens what Apps offers, and nothing else", async () => {
		const { core, speaker, open } = await setup(EVERY, {
			widgets: [
				{ id: "photos", type: "photos", hidden: true },
				{ id: "travel", type: "commute", name: "Travel" },
			],
		});
		for (const configured of ["photos", "travel", "music", "cast", "nothing"])
			expect(await speaker.say("widget.open", { configured }), configured).toBe(
				"unknown-widget",
			);
		expect(await speaker.say("widget.open")).toBe("invalid-args");
		// By touch and over MQTT, a hidden app can still be opened.
		for (const ctx of [ui, mqtt])
			expect(
				(await core.invoke("widget.open", { configured: "photos" }, ctx))
					.status,
			).toBe("ok");
		expect(await speaker.say("widget.open", { type: "lists" })).toBe("ok");
		expect(open()).toEqual(["lists in adult"]);
		core.stop();
	});

	it("wakes a sleeping display, which the main screen does not", async () => {
		const { core, speaker } = await setup(EVERY, {
			platform: {
				...nullPlatform,
				display: { ...nullPlatform.display, setPower: async () => {} },
			},
		});
		const power = () => core.state.get("display").power;
		await core.invoke("display.sleep", {}, ui);
		await speaker.say("layout.apply", { layoutId: "ambient" });
		await speaker.say("widget.open", { configured: "nothing" });
		await settle();
		expect(power()).toBe("off");
		await speaker.say("widget.open", { configured: "lists" });
		await settle();
		expect(power()).toBe("on");
		core.stop();
	});

	it("leaves an app that is open where it is, and lets it stay for the whole period", async () => {
		const { core, speaker, open, touch } = await setup();
		const lists = await touch("lists", "shared");
		await touch("agenda");
		await core.invoke("widget.hold", { widgetId: lists, holds: true }, ui);
		await vi.advanceTimersByTimeAsync(60_000);
		const r = await speaker.ask("widget.open", { configured: "lists" });
		expect(r).toMatchObject({
			status: "ok",
			value: { widgetId: lists, bandId: "app-shared", replaced: [] },
		});
		expect(open()).toEqual(["lists in shared", "agenda in adult"]);
		await core.invoke("widget.hold", { widgetId: lists, holds: false }, ui);
		await vi.advanceTimersByTimeAsync(90_000);
		expect(open()).toHaveLength(2);
		await vi.advanceTimersByTimeAsync(40_000);
		expect(open()).toEqual([]);
		core.stop();
	});

	it("goes beside an app that someone uses, and says so when there is no place", async () => {
		const { core, speaker, open, touch } = await setup();
		const hold = (widgetId: string) =>
			core.invoke("widget.hold", { widgetId, holds: true }, ui);
		await touch("photos");
		expect(await speaker.say("widget.open", { configured: "agenda" })).toBe(
			"ok",
		);
		// Nobody used it: the usual place.
		expect(open()).toEqual(["agenda in adult"]);
		await hold(await touch("agenda"));
		expect(await speaker.say("widget.open", { configured: "lists" })).toBe(
			"ok",
		);
		expect(open()).toEqual(["lists in shared", "agenda in adult"]);
		await hold(await touch("lists", "shared"));
		expect(await speaker.say("widget.open", { configured: "photos" })).toBe(
			"zone-busy",
		);
		// Over MQTT it is the adult zone unless another is named, as before.
		await core.invoke(
			"widget.close",
			{ widgetId: core.widgets.openApps()[0]!.id },
			ui,
		);
		expect(
			await core.invoke("widget.open", { configured: "photos" }, mqtt),
		).toMatchObject({ code: "zone-busy" });
		core.stop();
	});
});

describe("closing an app and going home by voice", () => {
	it("closes the app last touched or opened, or the one that was named", async () => {
		const { core, speaker, open, touch } = await setup();
		const lists = await touch("lists", "shared");
		await touch("agenda");
		await core.invoke("widget.focus", { widgetId: lists }, ui);
		expect(await speaker.ask("widget.close")).toMatchObject({
			value: { configured: "lists" },
		});
		expect(open()).toEqual(["agenda in adult"]);
		await vi.advanceTimersByTimeAsync(5);
		await touch("photos", "shared");
		expect(
			await speaker.ask("widget.close", { configured: "agenda" }),
		).toMatchObject({ value: { configured: "agenda" } });
		expect(await speaker.say("widget.close", { configured: "agenda" })).toBe(
			"not-open",
		);
		expect(await speaker.say("widget.close")).toBe("ok");
		for (const args of [{}, { configured: "agenda" }])
			expect(await speaker.say("widget.close", args)).toBe("none-open");
		core.stop();
	});

	it("needs the widget itself from any other channel", async () => {
		const { core, open, touch } = await setup();
		const widgetId = await touch("lists");
		for (const ctx of [ui, mqtt])
			for (const args of [
				{},
				{ configured: "lists" },
				{ widgetId, configured: "lists" },
			])
				expect(await core.invoke("widget.close", args, ctx)).toMatchObject({
					code: "invalid-args",
				});
		expect(open()).toHaveLength(1);
		expect((await core.invoke("widget.close", { widgetId }, mqtt)).status).toBe(
			"ok",
		);
		expect(open()).toEqual([]);
		core.stop();
	});

	it("shows the main screen, and no other layout", async () => {
		const { core, speaker, open, touch } = await setup();
		await touch("lists");
		const working = Object.keys(core.state.get("layout.templates")).find(
			(id) => id !== "ambient",
		)!;
		expect(await speaker.say("layout.apply", { layoutId: working })).toBe(
			"not-allowed",
		);
		expect(open()).toHaveLength(1);
		expect(await speaker.say("layout.apply", { layoutId: "ambient" })).toBe(
			"ok",
		);
		expect(open()).toEqual([]);
		core.stop();
	});
});

describe("what sounds, by voice", () => {
	const ringing = (core: Awaited<ReturnType<typeof setup>>["core"]) =>
		core.state.get("notifications.ringing")?.category ?? null;

	it("ends a timer that rings", async () => {
		const { core, speaker } = await setup();
		expect(speaker.now()!.sounding).toEqual({
			timers: [],
			notifications: false,
		});
		const r = await core.invoke<{ timerId: string }>(
			"timer.start",
			{ durationMs: 1000 },
			ui,
		);
		const { timerId } = (r as { value: { timerId: string } }).value;
		expect(await speaker.say("timer.dismiss", { timerId })).toBe(
			"not-finished",
		);
		await vi.advanceTimersByTimeAsync(1200);
		expect(speaker.now()!.sounding).toEqual({
			timers: [timerId],
			notifications: false,
		});
		// A timer is dismissed, not quieted.
		expect(await speaker.say("notify.silence")).toBe("nothing-sounding");
		expect(ringing(core)).toBe("alarms");
		expect(await speaker.say("timer.dismiss", { timerId })).toBe("ok");
		expect(ringing(core)).toBeNull();
		await settle();
		expect(speaker.now()!.sounding!.timers).toEqual([]);
		core.stop();
	});

	it("names only the timers that ring now", async () => {
		const { core, speaker } = await setup(EVERY, {
			alarmRingPolicy: { ringForMs: 60_000, ringAgainAfterMs: 300_000 },
		});
		await core.invoke("timer.start", { durationMs: 1000 }, ui);
		await vi.advanceTimersByTimeAsync(1200);
		expect(speaker.now()!.sounding!.timers).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(speaker.now()!.sounding!.timers).toEqual([]);
		await vi.advanceTimersByTimeAsync(300_000);
		expect(speaker.now()!.sounding!.timers).toHaveLength(1);
		core.stop();
	});

	it("quiets an alarm notification for good, and leaves it on screen", async () => {
		const { core, speaker } = await setup(EVERY, {
			alarmRingPolicy: { ringForMs: 60_000, ringAgainAfterMs: 60_000 },
			notificationPolicy: {
				defaultTimeoutMs: {
					info: 5000,
					notice: null,
					alarm: null,
					interrupt: null,
				},
			},
		});
		const raise = (key: string) =>
			core.invoke(
				"notify.raise",
				{ key, urgency: "alarm", title: "Freezer open" },
				ui,
			);
		await raise("freezer");
		await settle();
		expect(ringing(core)).toBe("notifications");
		expect(speaker.now()!.sounding!.notifications).toBe(true);
		expect(await speaker.say("notify.silence")).toBe("ok");
		expect(ringing(core)).toBeNull();
		expect(core.state.get("notifications.presented").alarm?.key).toBe(
			"freezer",
		);
		await raise("freezer");
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		expect(ringing(core)).toBeNull();
		expect(speaker.now()!.sounding!.notifications).toBe(false);
		// Another one rings, and so does the same once it has ended and comes again.
		await raise("door");
		expect(ringing(core)).toBe("notifications");
		await core.invoke("notify.dismiss", { key: "door" }, ui);
		await core.invoke("notify.dismiss", { key: "freezer" }, ui);
		await raise("freezer");
		expect(ringing(core)).toBe("notifications");
		core.stop();
	});

	it("quiets the doorbell's chime, and leaves its picture on screen", async () => {
		const { core, speaker } = await setup();
		await core.invoke(
			"notify.raise",
			{ key: "doorbell", urgency: "interrupt", title: "Front door" },
			ui,
		);
		await settle();
		expect(speaker.now()!.sounding!.notifications).toBe(true);
		expect(await speaker.say("notify.silence")).toBe("ok");
		expect(core.state.get("notifications.chime")).toBeNull();
		expect(core.state.get("notifications.presented").interrupt?.key).toBe(
			"doorbell",
		);
		expect(await speaker.say("notify.silence")).toBe("nothing-sounding");
		core.stop();
	});

	it("tells an assistant only of what it may end", async () => {
		const { core, speaker } = await setup(["notify.silence"]);
		await core.invoke("timer.start", { durationMs: 1000 }, ui);
		await vi.advanceTimersByTimeAsync(1200);
		expect(speaker.now()!.sounding).toEqual({
			timers: [],
			notifications: false,
		});
		core.stop();
	});
});
