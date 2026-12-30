import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryDocumentStore } from "../src/store/document-store";
import { kitchen, minutes, seconds, settle } from "./timer-lists";

afterEach(() => vi.useRealTimers());

describe("timers on a list that can be reached", () => {
	it("adds one that was started here, by its name and as long as it was set", async () => {
		const { core, home, list, start, shown } = await kitchen();
		await start(5, "Pasta");
		expect(home.asked).toEqual(["start 300 Pasta"]);
		expect(list.shown()).toEqual(["Pasta running 300"]);
		expect(shown()).toEqual(["Pasta running 300"]);
		core.stop();
	});

	it("shows one that was started there, and offers it again later", async () => {
		const { core, home, list, shown, at } = await kitchen();
		const started = vi.fn();
		core.events.on("timer.started", started);
		list.start(9 * 60_000, "Eggs");
		list.start(60_000);
		await settle();
		expect(shown()).toEqual(["Eggs running 540", "- running 60"]);
		expect(at("Eggs").origin).toEqual({ instanceId: "skyhold" });
		expect(core.state.get("timers.recent")).toEqual([
			{ durationMs: 60_000 },
			{ label: "Eggs", durationMs: 540_000 },
		]);
		expect(started.mock.calls.map(([e]) => e.data)).toMatchObject([
			{ label: "Eggs", durationMs: 540_000, source: "timers:home" },
			{ durationMs: 60_000 },
		]);
		expect(home.asked).toEqual([]);
		core.stop();
	});

	it("does there what is done here", async () => {
		const { core, home, list, start, press, more } = await kitchen();
		await start(5, "Pasta");
		await seconds(60);
		await press("pause");
		expect(list.shown()).toEqual(["Pasta paused 240"]);
		await seconds(60);
		await press("resume");
		expect(list.shown()).toEqual(["Pasta running 240"]);
		await more(1);
		expect(list.shown()).toEqual(["Pasta running 300"]);
		await more(2);
		expect(list.only()).toMatchObject({
			durationMs: 300_000,
			totalMs: 420_000,
		});
		await press("cancel");
		expect(list.shown()).toEqual([]);
		expect(home.asked).toEqual([
			"start 300 Pasta",
			"pause",
			"resume",
			"extend 60",
			"extend 120",
			"cancel",
		]);
		core.stop();
	});

	it("does here what is done there", async () => {
		const { core, home, list, shown, at, timers } = await kitchen();
		const id = list.start(5 * 60_000, "Pasta");
		await seconds(60);
		list.pause(id);
		await settle();
		expect(shown()).toEqual(["Pasta paused 240"]);
		list.resume(id);
		list.extend(id, 10 * 60_000);
		await settle();
		expect(shown()).toEqual(["Pasta running 840"]);
		expect(at()).toMatchObject({ durationMs: 300_000, totalMs: 840_000 });
		list.cancel(id);
		await settle();
		expect(timers()).toEqual([]);
		expect(home.asked).toEqual([]);
		core.stop();
	});

	it("keeps here what a list has no place for: another name, and where it came from", async () => {
		const { core, list, at } = await kitchen();
		await core.invoke(
			"timer.start",
			{ durationMs: 60_000, label: "Step 2", origin: { step: "2" } },
			{ channel: "ui", source: "ui" },
		);
		await core.invoke(
			"timer.label",
			{ timerId: at().id, label: "Sauce" },
			{ channel: "ui", source: "ui" },
		);
		list.extend(list.only().id, 60_000);
		await settle();
		expect(at()).toMatchObject({
			label: "Sauce",
			origin: { step: "2" },
			totalMs: 120_000,
		});
		expect(list.only().name).toBe("Step 2");
		core.stop();
	});

	it("goes by what people call it, there and here", async () => {
		const { core, home, list, start, shown, press } = await kitchen();
		await start(5, "Fish Pie · 1 (2)");
		expect(home.asked).toEqual(["start 300 Fish Pie"]);
		expect(shown()).toEqual(["Fish Pie · 1 (2) running 300"]);
		await press("cancel");
		list.start(60_000, "eggs for Sam");
		await settle();
		expect(shown()).toEqual(["Eggs for Sam running 60"]);
		core.stop();
	});

	it("rings when it is over there before its time, and not for one that was over long ago", async () => {
		const { core, list, shown, timers } = await kitchen();
		const id = list.start(5 * 60_000, "Pasta");
		await settle();
		list.extend(id, -10 * 60_000);
		await settle();
		expect(shown()).toEqual(["Pasta finished 0"]);
		expect(core.state.get("notifications.active")).toMatchObject([
			{ key: `timer:${timers()[0]!.id}`, title: "Pasta" },
		]);
		core.stop();
	});

	it("lets one go that is taken off the list, but rings on for one that has finished", async () => {
		const { core, list, shown } = await kitchen();
		const tea = list.start(3 * 60_000, "Tea");
		const eggs = list.start(60_000, "Eggs");
		await settle();
		list.remove(tea);
		await settle();
		expect(shown()).toEqual(["Eggs running 60"]);
		await minutes(1);
		list.remove(eggs);
		await settle();
		expect(shown()).toEqual(["Eggs finished 0"]);
		core.stop();
	});

	it("takes two like one another for two", async () => {
		const { core, list, start, shown } = await kitchen();
		await Promise.all([start(5), start(5)]);
		await settle();
		expect(list.shown()).toEqual(["- running 300", "- running 300"]);
		expect(shown()).toHaveLength(2);
		core.stop();
	});
});

describe("ringing here and at the satellite", () => {
	it("quiets the satellite once nothing rings here any longer", async () => {
		const { core, home, list, start, press } = await kitchen();
		await start(1, "Eggs");
		await start(1, "Tea");
		await minutes(1);
		list.rings(true);
		await settle();
		home.asked.length = 0;
		await press("dismiss", "Eggs");
		expect(home.asked).toEqual([]);
		await press("dismiss", "Tea");
		expect(home.asked).toEqual(["silence"]);
		expect(list.list.ringing).toBe(false);
		core.stop();
	});

	it("quiets one that starts just after its timer was stopped here", async () => {
		const { core, home, list, start, press } = await kitchen();
		await start(1);
		await minutes(1);
		await press("dismiss");
		await seconds(1);
		list.rings(true);
		await settle();
		expect(home.asked).toContain("silence");
		// Later it rings for something else, such as a timer of another room.
		await seconds(20);
		home.asked.length = 0;
		list.rings(true);
		await settle();
		expect(home.asked).toEqual([]);
		core.stop();
	});

	it("stops here what somebody stops at the satellite", async () => {
		const { core, home, list, start, timers } = await kitchen();
		await start(1, "Eggs");
		await start(1, "Tea");
		await start(9, "Pasta");
		await minutes(1);
		list.rings(true);
		await seconds(20);
		home.asked.length = 0;
		list.rings(false);
		await settle();
		expect(timers().map((t) => t.label)).toEqual(["Pasta"]);
		expect(core.state.get("notifications.active")).toEqual([]);
		expect(home.asked).toEqual([]);
		core.stop();
	});

	it("rings on when the satellite was made quiet from here, or gave up by itself", async () => {
		const { core, list, start, press, shown } = await kitchen();
		await start(1, "Eggs");
		await minutes(1);
		list.rings(true);
		await settle();
		// Tea finishes while the satellite is being made quiet for the eggs.
		await start(1, "Tea");
		await press("dismiss", "Eggs");
		await minutes(1);
		expect(shown()).toEqual(["Tea finished 0"]);
		list.rings(true);
		await minutes(15);
		list.rings(false);
		await settle();
		expect(shown()).toEqual(["Tea finished 0"]);
		core.stop();
	});

	it("knows who stopped it, also right after the satellite was made quiet from here", async () => {
		const { core, list, start, press, timers } = await kitchen();
		await start(1, "Eggs");
		await start(1.05, "Tea");
		await minutes(1);
		list.rings(true);
		await settle();
		await press("dismiss", "Eggs");
		await seconds(3);
		list.rings(true);
		await seconds(2);
		list.rings(false);
		await settle();
		expect(timers()).toEqual([]);
		core.stop();
	});

	it("leaves a satellite alone that does not say whether it rings", async () => {
		const { core, home, start, press, source } = await kitchen({
			ringing: undefined,
		});
		expect(source().silences).toBeUndefined();
		await start(1);
		await minutes(1);
		await press("dismiss");
		await minutes(1);
		expect(home.asked).toEqual(["start 60"]);
		core.stop();
	});
});

describe("while the list cannot be reached", () => {
	it("counts on, and rings on time until someone stops it", async () => {
		const { core, home, start, shown, press, source } = await kitchen();
		await start(5, "Pasta");
		home.cutOff();
		await minutes(1);
		expect(source()).toMatchObject({ list: { name: "Kitchen" }, away: true });
		expect(shown()).toEqual(["Pasta running 240"]);
		await minutes(4);
		expect(shown()).toEqual(["Pasta finished 0"]);
		home.back();
		await settle();
		expect(shown()).toEqual(["Pasta finished 0"]);
		await press("dismiss");
		await minutes(2);
		expect(shown()).toEqual([]);
		core.stop();
	});

	it("adds what was started meanwhile, with the time that is left", async () => {
		const { core, home, list, start, press, shown } = await kitchen();
		home.cutOff();
		await start(5, "Pasta");
		await start(10, "Rice");
		await minutes(2);
		await press("pause", "Rice");
		home.back();
		await settle();
		expect(list.shown()).toEqual(["Pasta running 180", "Rice paused 480"]);
		// "The five minute timer" is still what it is called by.
		expect(list.only("Pasta").durationMs).toBe(300_000);
		expect(shown()).toEqual(["Pasta running 180", "Rice paused 480"]);
		core.stop();
	});

	it("does not add one that finishes in a moment, which would ring there twice", async () => {
		const { core, home, list, start, more, shown } = await kitchen();
		home.cutOff();
		await start(1, "Eggs");
		await start(1, "Tea");
		await seconds(57);
		home.back();
		await settle();
		expect(home.asked).toEqual([]);
		await more(1, "Tea");
		expect(list.shown()).toEqual(["Tea running 63"]);
		await seconds(3);
		expect(shown()).toEqual(["Eggs finished 0", "Tea running 60"]);
		expect(list.shown()).toEqual(["Tea running 60"]);
		core.stop();
	});

	it("does there what was done here meanwhile", async () => {
		const { core, home, list, start, press, more } = await kitchen();
		await start(5, "Pasta");
		await start(10, "Rice");
		await start(20, "Bread");
		await start(30, "Stock");
		home.cutOff();
		await minutes(1);
		await more(3, "Pasta");
		await press("pause", "Rice");
		await press("cancel", "Bread");
		await press("pause", "Stock");
		await minutes(1);
		await press("resume", "Stock");
		home.asked.length = 0;
		home.back();
		await settle();
		expect(list.shown()).toEqual([
			"Pasta running 360",
			"Rice paused 540",
			"Stock running 1740",
		]);
		expect(home.asked.sort()).toEqual([
			"cancel",
			"extend 180",
			"extend 60",
			"extend 60",
			"pause",
		]);
		core.stop();
	});

	it("does here what was done there meanwhile", async () => {
		const { core, home, list, start, shown } = await kitchen();
		for (const name of ["Pasta", "Rice", "Bread"]) await start(10, name);
		home.cutOff();
		list.pause(list.only("Pasta").id);
		list.extend(list.only("Rice").id, 5 * 60_000);
		list.cancel(list.only("Bread").id);
		list.start(60_000, "Tea");
		await seconds(30);
		expect(shown()).toHaveLength(3);
		home.back();
		await settle();
		expect(shown()).toEqual([
			"Pasta paused 600",
			"Rice running 870",
			"Tea running 30",
		]);
		core.stop();
	});

	it("stops ringing for one that was cancelled there, or given more time", async () => {
		const { core, home, list, start, shown } = await kitchen();
		await start(1, "Eggs");
		await start(1, "Tea");
		await start(1, "Rice");
		home.cutOff();
		list.cancel(list.only("Eggs").id);
		list.extend(list.only("Tea").id, 4 * 60_000);
		await seconds(50);
		list.pause(list.only("Rice").id);
		await seconds(20);
		expect(shown()).toHaveLength(3);
		expect(core.state.get("notifications.active")).toHaveLength(3);
		home.back();
		await settle();
		expect(shown()).toEqual(["Tea running 230", "Rice paused 10"]);
		expect(core.state.get("notifications.active")).toEqual([]);
		expect(core.state.get("notifications.ringing")).toBeNull();
		core.stop();
	});

	it("tells the list nothing of one that began and ended meanwhile", async () => {
		const { core, home, list, start, press } = await kitchen();
		home.cutOff();
		await start(5, "Pasta");
		await start(1, "Eggs");
		await press("cancel", "Pasta");
		await minutes(1);
		await press("dismiss", "Eggs");
		await start(1, "Tea");
		await minutes(1);
		home.back();
		await settle();
		expect(home.asked).toEqual([]);
		expect(list.list.timers).toEqual([]);
		core.stop();
	});

	it("gives one more time that was given it here, too late for the one there", async () => {
		const { core, home, list, start, more, shown } = await kitchen();
		await start(1, "Eggs");
		home.cutOff();
		await seconds(50);
		await more(1);
		await seconds(20);
		list.rings(true);
		home.back();
		await settle();
		expect(list.list.timers.map((t) => t.state)).toEqual([
			"finished",
			"running",
		]);
		expect(list.shown()).toEqual(["Eggs running 50"]);
		expect(shown()).toEqual(["Eggs running 50"]);
		expect(home.asked).toContain("silence");
		core.stop();
	});

	it("has rung for one that was resumed here, so it does not ring there later", async () => {
		const { core, home, list, start, press, shown } = await kitchen();
		await start(1, "Eggs");
		await press("pause");
		home.cutOff();
		await press("resume");
		await minutes(1);
		home.back();
		await settle();
		expect(shown()).toEqual(["Eggs finished 0"]);
		expect(list.shown()).toEqual([]);
		await press("dismiss");
		await minutes(1);
		expect(shown()).toEqual([]);
		core.stop();
	});

	it("rings on for one that the satellite had not heard of when it was stopped there", async () => {
		const { core, home, list, start, shown } = await kitchen();
		await start(1, "Eggs");
		await start(2, "Tea");
		await minutes(1);
		list.rings(true);
		await seconds(10);
		home.cutOff();
		await minutes(1);
		list.rings(false);
		home.back();
		await settle();
		expect(shown()).toEqual(["Tea finished 0"]);
		core.stop();
	});
});

describe("when the list begins anew", () => {
	it("puts its timers back with the time they have left", async () => {
		const { core, home, list, start, press, shown } = await kitchen();
		await start(5, "Pasta");
		await start(10, "Rice");
		await press("pause", "Rice");
		await minutes(1);
		home.cutOff();
		home.forget();
		await minutes(1);
		home.back();
		await settle();
		const both = ["Pasta running 180", "Rice paused 600"];
		expect(list.shown()).toEqual(both);
		expect(shown()).toEqual(both);
		// They are its timers as before.
		list.cancel(list.only("Pasta").id);
		await settle();
		expect(shown()).toEqual(["Rice paused 600"]);
		core.stop();
	});

	it("leaves them to a satellite that has them itself, and rings for them", async () => {
		const { core, home, list, start, press, shown } = await kitchen({
			keepsOwn: true,
		});
		await start(5, "Pasta");
		home.cutOff();
		home.forget();
		await minutes(1);
		home.back();
		await settle();
		expect(list.shown()).toEqual([]);
		expect(shown()).toEqual(["Pasta running 240"]);
		// One that is started now is a timer of the list again.
		await start(9, "Rice");
		expect(list.shown()).toEqual(["Rice running 540"]);
		await minutes(4);
		expect(shown()).toEqual(["Pasta finished 0", "Rice running 300"]);
		list.rings(true);
		await settle();
		home.asked.length = 0;
		await press("dismiss", "Pasta");
		expect(home.asked).toEqual(["silence"]);
		core.stop();
	});

	it("rings on for one that had finished, and does not put it back", async () => {
		const { core, home, list, start, press, shown } = await kitchen();
		await start(1, "Eggs");
		await minutes(1);
		home.cutOff();
		home.forget();
		home.back();
		await settle();
		expect(shown()).toEqual(["Eggs finished 0"]);
		await press("dismiss");
		await minutes(1);
		expect(shown()).toEqual([]);
		expect(list.list.timers).toEqual([]);
		core.stop();
	});

	it("knows its timers again after the hub was started anew", async () => {
		const store = new MemoryDocumentStore();
		const first = await kitchen({}, { store });
		await first.start(5, "Pasta");
		await first.start(5, "Rice");
		await first.press("cancel", "Rice");
		first.core.stop();
		// The same satellite and list, and another hub process.
		const second = await kitchen({}, { store });
		expect(second.source()).toMatchObject({
			list: { id: "home/kitchen", own: true },
			why: "satellite",
		});
		// To this stand-in the timers are lost, so the one that runs is put back, once.
		expect(second.list.shown()).toEqual(["Pasta running 300"]);
		expect(second.shown()).toEqual(["Pasta running 300"]);
		second.core.stop();
	});
});

describe("when an answer is lost", () => {
	it("knows a timer that was added all the same", async () => {
		const { core, home, list, start, shown } = await kitchen();
		home.next("unanswered");
		await start(5, "Pasta");
		expect(list.shown()).toEqual(["Pasta running 300"]);
		expect(shown()).toEqual(["Pasta running 300"]);
		list.cancel(list.only().id);
		await settle();
		expect(shown()).toEqual([]);
		core.stop();
	});

	it("asks again for one that was not", async () => {
		const { core, home, list, start, shown } = await kitchen();
		home.next("unheard");
		await start(5, "Pasta");
		expect(list.shown()).toEqual([]);
		// Someone starts another meanwhile, which is not taken for it.
		list.start(60_000, "Tea");
		await seconds(31);
		expect(list.shown()).toEqual(["Tea running 29", "Pasta running 269"]);
		expect(shown()).toEqual(["Pasta running 269", "Tea running 29"]);
		core.stop();
	});

	it("asks no more than a few times, until the list was away and is back", async () => {
		const { core, home, list, start, shown } = await kitchen();
		home.next(...Array<"unheard">(20).fill("unheard"));
		await start(30, "Pasta");
		await minutes(10);
		expect(home.asked).toHaveLength(6);
		expect(shown()).toEqual(["Pasta running 1200"]);
		home.next();
		home.back();
		await settle();
		expect(home.asked.slice(6)).toEqual(["start 1800 Pasta", "extend -600"]);
		expect(list.shown()).toEqual(["Pasta running 1200"]);
		core.stop();
	});

	it("does not give more time twice", async () => {
		const { core, home, list, start, more, shown } = await kitchen();
		await start(5, "Pasta");
		home.next("unanswered");
		await more(1);
		await seconds(30);
		expect(list.shown()).toEqual(["Pasta running 330"]);
		expect(shown()).toEqual(["Pasta running 330"]);
		core.stop();
	});

	it("does not take one that was started again for the one that was cancelled", async () => {
		const { core, home, list, start, press, shown } = await kitchen();
		for (const fate of [["unheard"], ["unanswered"], ["slow"]] as const) {
			home.next(...fate);
			await start(5, "Pasta");
			await press("cancel");
			await seconds(1);
			await start(5, "Pasta");
			await seconds(40);
			expect(shown(), fate[0]).toEqual(["Pasta running 260"]);
			expect(list.shown(), fate[0]).toEqual(["Pasta running 260"]);
			await press("cancel");
		}
		core.stop();
	});

	it("cancels one there that was cancelled here before the answer came", async () => {
		const { core, home, list, start, press, shown } = await kitchen();
		for (const how of ["slow", "unanswered"] as const) {
			home.next(how);
			await start(5, "Pasta");
			await press("cancel");
			await seconds(3);
			expect(list.shown()).toEqual([]);
			expect(shown()).toEqual([]);
		}
		expect(list.list.timers.map((t) => t.state)).toEqual([
			"cancelled",
			"cancelled",
		]);
		core.stop();
	});

	it("keeps one that the list does not take, for itself", async () => {
		const { core, home, list, start, shown, press } = await kitchen();
		home.next("refused");
		await start(5, "Pasta");
		await minutes(5);
		expect(list.list.timers).toEqual([]);
		expect(shown()).toEqual(["Pasta finished 0"]);
		await press("dismiss");
		expect(home.asked).toEqual(["start 300 Pasta"]);
		core.stop();
	});

	it("follows the list in the end, when that does not do what it is asked", async () => {
		const { core, home, start, press, shown } = await kitchen();
		await start(30, "Pasta");
		home.next(...Array<"refused">(20).fill("refused"));
		await press("pause");
		expect(shown()).toEqual(["Pasta paused 1800"]);
		await minutes(2);
		expect(shown()).toEqual(["Pasta running 1680"]);
		expect(home.asked.filter((one) => one === "pause")).toHaveLength(6);
		core.stop();
	});
});
