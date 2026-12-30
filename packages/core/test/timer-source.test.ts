import { afterEach, describe, expect, it, vi } from "vitest";
import type { TimerSourceSetting } from "../src/services/timer-source";
import { MemoryDocumentStore } from "../src/store/document-store";
import { inProcessLauncher } from "../src/plugins/in-process";
import { addPlugin, assistant, makeCore, mqtt, ui } from "./helpers";
import {
	kitchen,
	minutes,
	seconds,
	settle,
	timerLists,
	use,
} from "./timer-lists";

afterEach(() => vi.useRealTimers());

const KITCHEN = "home/kitchen";
const HALL = "home/hall";

/** A hub that has only the plugins a test adds. */
function bare() {
	const home = timerLists({
		kitchen: { name: "Kitchen", satellite: "sat-1", ringing: false },
		hall: { name: "Hall", satellite: "sat-2", ringing: false },
	});
	const voice = assistant();
	const core = makeCore({
		pluginLauncher: inProcessLauncher({
			home: home.definition,
			assistant: voice.definition,
		}),
	});
	const add = async (...plugins: Array<"home" | "assistant">) => {
		for (const plugin of plugins) addPlugin(core, plugin);
		await settle();
	};
	return { core, home, voice, add, ...use(core) };
}

const choose = async (
	hub: Pick<ReturnType<typeof bare>, "core">,
	timerSource: TimerSourceSetting,
) => {
	hub.core.settings.update({ timerSource });
	await settle();
};

describe("where timers are kept by itself", () => {
	it("is this hub without a voice assistant, once it is clear that none starts", async () => {
		const { core, add, source } = bare();
		expect(source()).toEqual({
			list: null,
			why: "waiting",
			assistant: false,
			lists: [],
		});
		await add("home");
		await seconds(29);
		expect(source()).toMatchObject({ list: null, why: "waiting" });
		await seconds(1);
		expect(source()).toEqual({
			list: null,
			why: "no-assistant",
			assistant: false,
			// Nobody says which is this hub's own.
			lists: [
				{ id: HALL, name: "Hall", provider: "home" },
				{ id: KITCHEN, name: "Kitchen", provider: "home" },
			],
		});
		core.stop();
	});

	it("is the list of the satellite that the assistant says is this hub's", async () => {
		const { core, add, voice, source } = bare();
		await add("home", "assistant");
		// The assistant is not connected, so nothing is known.
		await minutes(5);
		expect(source()).toMatchObject({
			list: null,
			why: "waiting",
			assistant: true,
		});
		voice.has("sat-1");
		await settle();
		expect(source()).toEqual({
			list: { id: KITCHEN, name: "Kitchen", own: true },
			why: "satellite",
			silences: true,
			assistant: true,
			lists: [
				{ id: HALL, name: "Hall", provider: "home", own: false },
				{ id: KITCHEN, name: "Kitchen", provider: "home", own: true },
			],
		});
		core.stop();
	});

	it("is this hub when it has no satellite, or the satellite no list", async () => {
		const { core, add, voice, source } = bare();
		await add("home", "assistant");
		voice.has(null);
		await settle();
		expect(source()).toMatchObject({ list: null, why: "no-satellite" });
		voice.has("sat-9");
		await settle();
		expect(source()).toMatchObject({ list: null, why: "no-list" });
		voice.has("sat-2");
		await settle();
		expect(source()).toMatchObject({ list: { id: HALL }, why: "satellite" });
		core.stop();
	});

	it("waits for what provides lists, as long as that is set up", async () => {
		const { core, add, voice, source } = bare();
		await add("assistant");
		voice.has("sat-1");
		await seconds(20);
		expect(source()).toMatchObject({ list: null, why: "waiting" });
		await seconds(20);
		expect(source()).toMatchObject({ list: null, why: "no-list" });
		await add("home");
		expect(source()).toMatchObject({ list: { id: KITCHEN } });
		core.stop();
	});

	it("changes only while no timer runs or rings, and takes paused ones along", async () => {
		const { core, add, voice, home, source, start, press, shown } = bare();
		await add("home", "assistant");
		await start(3, "Eggs");
		await start(9, "Pasta");
		await press("pause", "Pasta");
		voice.has("sat-1");
		await minutes(2);
		const next = { id: KITCHEN, name: "Kitchen", own: true };
		expect(source()).toMatchObject({ list: null, next });
		await minutes(1);
		expect(shown()).toEqual(["Eggs finished 0", "Pasta paused 540"]);
		expect(source()).toMatchObject({ list: null, next });
		expect(home.asked).toEqual([]);
		await press("dismiss", "Eggs");
		expect(source()).toMatchObject({ list: next });
		expect(source().next).toBeUndefined();
		expect(home.on("kitchen").shown()).toEqual(["Pasta paused 540"]);
		core.stop();
	});

	it("goes back to this hub when the assistant is removed", async () => {
		const { core, list, source, start, press, shown } = await kitchen();
		await seconds(30);
		await start(3, "Eggs");
		void core.plugins.remove("assistant");
		await seconds(3);
		expect(source()).toMatchObject({
			list: { id: KITCHEN, own: true },
			why: "no-assistant",
			next: "hub",
			assistant: false,
		});
		await press("pause");
		expect(source()).toMatchObject({ list: null, why: "no-assistant" });
		expect(list.shown()).toEqual([]);
		expect(shown()).toEqual(["Eggs paused 177"]);
		core.stop();
	});

	it("stays while the assistant or the list cannot be reached", async () => {
		const { core, home, voice, source, start, shown } = await kitchen();
		voice.reach(false);
		home.cutOff();
		await minutes(10);
		await start(1, "Eggs");
		expect(source()).toMatchObject({
			list: { id: KITCHEN, own: true },
			why: "satellite",
			away: true,
		});
		await minutes(1);
		expect(shown()).toEqual(["Eggs finished 0"]);
		core.stop();
	});

	it("is what it was after the hub was started anew, before anyone has said so", async () => {
		const store = new MemoryDocumentStore();
		const first = await kitchen({}, { store });
		first.core.stop();
		const core = makeCore({ store });
		const list = { id: KITCHEN, name: "Kitchen", own: true };
		expect(core.state.get("timers.source")).toMatchObject({
			list,
			why: "waiting",
			away: true,
		});
		await core.invoke("timer.start", { durationMs: 60_000 }, ui);
		// Nothing is set up any longer that it could be on.
		await seconds(30);
		expect(core.state.get("timers.source")).toMatchObject({
			list,
			why: "no-assistant",
			next: "hub",
		});
		core.stop();
	});
});

describe("where the administrator has them kept", () => {
	it("is this hub at once, and what runs comes along", async () => {
		const hub = await kitchen();
		const { core, home, list, source, start, shown } = hub;
		await start(5, "Pasta");
		list.start(9 * 60_000, "Rice");
		await minutes(1);
		await choose(hub, { use: "hub" });
		expect(source()).toMatchObject({
			list: null,
			why: "chosen",
			assistant: true,
		});
		expect(shown()).toEqual(["Pasta running 240", "Rice running 480"]);
		expect(list.shown()).toEqual([]);
		// The two have nothing to do with each other from now on.
		list.start(60_000, "Tea");
		home.asked.length = 0;
		await start(1, "Eggs");
		expect(shown()).toHaveLength(3);
		expect(home.asked).toEqual([]);
		core.stop();
	});

	it("is a list at once, and what runs comes along with the time it has left", async () => {
		const hub = bare();
		const { core, add, home, source, start, press, shown } = hub;
		await add("home");
		await start(5, "Pasta");
		await start(9, "Rice");
		await press("pause", "Rice");
		await minutes(1);
		await choose(hub, { use: "list", list: KITCHEN });
		expect(source()).toMatchObject({
			list: { id: KITCHEN, name: "Kitchen", own: false },
			why: "chosen",
		});
		const both = ["Pasta running 240", "Rice paused 540"];
		expect(shown()).toEqual(both);
		expect(home.on("kitchen").shown()).toEqual(both);
		core.stop();
	});

	it("follows the choice, whatever the assistant says", async () => {
		const hub = await kitchen();
		await hub.start(5, "Pasta");
		await choose(hub, { use: "list", list: HALL });
		expect(hub.source()).toMatchObject({
			list: { id: HALL, own: false },
			why: "chosen",
		});
		expect(hub.list.shown()).toEqual([]);
		expect(hub.home.on("hall").shown()).toEqual(["Pasta running 300"]);
		await choose(hub, { use: "list", list: "gone/one" });
		expect(hub.source()).toMatchObject({
			list: { id: "gone/one", name: "gone/one", own: false },
			away: true,
		});
		await choose(hub, { use: "automatic" });
		expect(hub.source()).toMatchObject({ list: { id: KITCHEN, own: true } });
		hub.core.stop();
	});

	it("is its own satellite's when the assistant says so, or else the administrator", async () => {
		const hub = await kitchen();
		await choose(hub, { use: "list", list: KITCHEN });
		expect(hub.source().list).toMatchObject({ own: true });
		// The assistant knows better than what was ticked once.
		await choose(hub, { use: "list", list: HALL, own: true });
		expect(hub.source().list).toMatchObject({ own: false });
		hub.core.stop();

		const alone = bare();
		await alone.add("home");
		await choose(alone, { use: "list", list: HALL, own: true });
		expect(alone.source()).toMatchObject({
			list: { id: HALL, own: true },
			assistant: false,
		});
		alone.core.stop();
	});

	it("is for the administrator alone to choose, and must say which list", async () => {
		const { core } = bare();
		for (const from of [ui, mqtt])
			expect(
				await core.invoke(
					"settings.update",
					{ timerSource: { use: "hub" } },
					from,
				),
			).toMatchObject({ status: "rejected" });
		const timerSource = { use: "list" } as TimerSourceSetting;
		expect(() => core.settings.update({ timerSource })).toThrow(
			"Which list is missing",
		);
		expect(core.settings.get().timerSource).toEqual({ use: "automatic" });
		core.stop();
	});

	it("falls back to automatic when what was saved cannot be used", () => {
		const store = new MemoryDocumentStore();
		store.write("settings", 1, { timerSource: { use: "list", list: 7 } });
		const core = makeCore({ store });
		expect(core.settings.get().timerSource).toEqual({ use: "automatic" });
		core.stop();
	});
});

describe("another satellite's list", () => {
	const hall = async () => {
		const hub = await kitchen();
		await choose(hub, { use: "list", list: HALL });
		return { ...hub, list: hub.home.on("hall") };
	};

	it("shows its timers only while it can be reached, and again when it is back", async () => {
		const { core, home, list, start, shown, at, source } = await hall();
		await core.invoke(
			"timer.start",
			{ durationMs: 300_000, label: "Step 2", origin: { step: "2" } },
			ui,
		);
		await core.invoke("timer.label", { timerId: at().id, label: "Sauce" }, ui);
		home.cutOff();
		await seconds(29);
		expect(shown()).toEqual(["Sauce running 271"]);
		await seconds(1);
		expect(shown()).toEqual([]);
		expect(source()).toMatchObject({ list: { id: HALL }, away: true });
		// One that is started meanwhile is kept here, and added later.
		await start(9, "Rice");
		await seconds(30);
		expect(shown()).toEqual(["Rice running 510"]);
		home.back();
		await settle();
		expect(shown().sort()).toEqual(["Rice running 510", "Sauce running 240"]);
		expect(at("Sauce").origin).toMatchObject({ step: "2" });
		expect(list.shown().sort()).toEqual([
			"Rice running 510",
			"Step 2 running 240",
		]);
		core.stop();
	});

	it("rings on for one that has finished here, also when it is away", async () => {
		const { core, home, start, shown } = await hall();
		await start(1, "Eggs");
		await minutes(1);
		home.cutOff();
		await minutes(5);
		expect(shown()).toEqual(["Eggs finished 0"]);
		core.stop();
	});

	it("is not put right when it was lost: its satellite may have it still", async () => {
		const { core, home, list, start, shown } = await hall();
		await start(5, "Pasta");
		home.cutOff();
		home.forget();
		home.back();
		await settle();
		expect(shown()).toEqual([]);
		expect(list.shown()).toEqual([]);
		core.stop();
	});

	it("keeps its timers when this hub no longer uses it, but not those it had not heard of", async () => {
		const { core, home, list, start, shown, source, ...hub } = await hall();
		await start(5, "Pasta");
		home.cutOff();
		await start(9, "Rice");
		await choose({ core }, { use: "hub" });
		expect(source().list).toBeNull();
		expect(shown()).toEqual(["Rice running 540"]);
		home.back();
		await settle();
		expect(list.shown()).toEqual(["Pasta running 300"]);
		expect(hub.timers()).toHaveLength(1);
		core.stop();
	});
});
