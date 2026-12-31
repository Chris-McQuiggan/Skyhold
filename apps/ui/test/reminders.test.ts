import { inProcessLauncher } from "@skyhold/core";
import { afterEach, describe, expect, it } from "vitest";
import { fakeRemindersPlugin } from "../src/dev/fake-reminders";
import { mountApp, settle } from "./helpers";

afterEach(() => (document.body.innerHTML = ""));

const ui = { channel: "ui", source: "ui" } as const;
const ZONE = "Europe/London";
const today = () => Temporal.Now.plainDateISO(ZONE);

async function hub(
	options: Parameters<typeof fakeRemindersPlugin>[0] = {},
	open = true,
) {
	const asked: unknown[] = [];
	const app = await mountApp({
		pluginLauncher: inProcessLauncher({
			"dev-reminders": () =>
				fakeRemindersPlugin({
					...options,
					asked: (id, args) => asked.push([id, args]),
				}),
		}),
	});
	app.core.plugins.add({
		instanceId: "dev",
		pluginId: "dev-reminders",
		entry: "in-process",
		settings: {},
		credentials: {},
		grants: [],
		dataDir: "",
	});
	await settle();
	if (open)
		await app.core.invoke(
			"widget.open",
			{ type: "reminders", target: { zone: "adult" } },
			ui,
		);
	await settle();
	const frame = () => app.wrapper.get('[data-widget-type="reminders"]');
	const tap = async (selector: string) => {
		await frame().get(selector).trigger("click");
		await settle();
	};
	const press = async (label: string) => {
		const button = frame()
			.findAll("button")
			.find((b) => b.text() === label);
		if (!button) throw new Error(`No button "${label}"`);
		await button.trigger("click");
		await settle();
	};
	return { ...app, asked, frame, tap, press };
}

describe("the Reminders app", () => {
	it("lists what is coming, with its days, its room and whom it is for", async () => {
		const { frame } = await hub();
		const text = frame().text();
		expect(text.indexOf("Take the bins out")).toBeLessThan(
			text.indexOf("Tomorrow"),
		);
		expect(frame().get('[data-reminder="dev/wake"]').text()).toMatch(
			/07:00.*Alarm.*Every weekday · Bedroom/s,
		);
		const cat = frame().get('[data-reminder="dev/cat"]');
		expect(cat.text()).toContain("For Sam · Kitchen");
		expect(cat.find('[aria-label="This room"]').exists()).toBe(true);
	});

	it("sets a reminder for tomorrow with a few touches", async () => {
		const { asked, frame, tap, press } = await hub();
		await tap('[data-reminders-add="reminder"]');
		const save = () => frame().get("[data-reminder-save]");
		expect(save().attributes("disabled")).toBeDefined();
		await frame().get("input").setValue("Call the plumber");
		for (const key of ["7", "3", "0"]) await press(key);
		await press("Tomorrow");
		await press("Alex");
		await tap("[data-reminder-save]");
		expect(asked).toEqual([
			[
				"reminders.add",
				{
					kind: "reminder",
					text: "Call the plumber",
					at: `${today().add({ days: 1 }).toString()}T07:30`,
					rooms: ["kitchen"],
					person: "Alex",
				},
			],
		]);
		expect(frame().text()).toContain("Call the plumber");
	});

	it("shows who will do a request for later, and changes what it asks for", async () => {
		const { asked, frame, tap } = await hub();
		const request = frame().get('[data-reminder="dev/lights"]');
		expect(request.text()).toContain("Turn off the lights");
		expect(request.text()).toContain("By Peregrine · Kitchen");
		expect(request.find('[aria-label="Request"]').exists()).toBe(true);
		await tap('[data-reminder="dev/lights"]');
		expect(frame().text()).toContain("What to do");
		expect(frame().text()).not.toContain("Nobody in particular");
		const save = () => frame().get("[data-reminder-save]");
		await frame().get("input").setValue(" ");
		expect(save().attributes("disabled")).toBeDefined();
		await frame().get("input").setValue("Turn off the heating");
		await tap("[data-reminder-save]");
		expect(asked).toEqual([
			[
				"reminders.change",
				{
					reminder: "lights",
					text: "Turn off the heating",
					at: `${today().toString()}T23:45`,
					rooms: ["kitchen"],
				},
			],
		]);
		expect(frame().text()).toContain("By Peregrine");
	});

	it("sets an alarm for some days, only where one can ring", async () => {
		const { asked, frame, tap, press } = await hub();
		await tap('[data-reminders-add="alarm"]');
		expect(frame().find('[data-room="dev/hall"]').exists()).toBe(false);
		await press("On days of the week");
		await tap('[data-weekday="saturday"]');
		await tap('[data-weekday="sunday"]');
		await tap('[data-room="all"]');
		await press("9");
		await tap("[data-reminder-save]");
		expect(asked[0]).toMatchObject([
			"reminders.add",
			{ kind: "alarm", days: ["saturday", "sunday"], rooms: [] },
		]);
		expect(frame().text()).toContain("Every Saturday and Sunday");
	});

	it("asks whether the next time is meant or every time", async () => {
		const { asked, frame, tap, press } = await hub();
		await tap('[data-reminder="dev/wake"]');
		await press("8");
		await tap("[data-reminder-save]");
		expect(asked).toEqual([]);
		await tap('[data-reminder-scope="next"]');
		expect(asked[0]).toMatchObject([
			"reminders.change",
			{ reminder: "wake", every: false },
		]);
		await tap('[data-reminder="dev/bins"]');
		await tap("[data-reminder-remove]");
		await tap('[data-reminder-scope="every"]');
		expect(asked[1]).toEqual([
			"reminders.cancel",
			{ reminder: "bins", every: true },
		]);
		expect(frame().text()).not.toContain("Take the bins out");
	});

	it("does not ask when the days change, or for one that does not repeat", async () => {
		const { asked, tap } = await hub();
		await tap('[data-reminder="dev/wake"]');
		await tap('[data-weekday="friday"]');
		await tap("[data-reminder-save]");
		await tap('[data-reminder="dev/cat"]');
		await tap("[data-reminder-remove]");
		expect(asked).toMatchObject([
			[
				"reminders.change",
				{ every: true, days: ["monday", "tuesday", "wednesday", "thursday"] },
			],
			["reminders.cancel", { reminder: "cat" }],
		]);
	});

	it("says why something was not done, and keeps what was entered", async () => {
		const { core, frame, tap } = await hub();
		await tap('[data-reminder="dev/cat"]');
		await core.invoke("reminders.cancel", { reminder: "dev/cat" }, ui);
		await settle();
		await tap("[data-reminder-save]");
		expect(frame().get('[role="alert"]').text()).toBe(
			"That one is not there any more.",
		);
		expect((frame().get("input").element as HTMLInputElement).value).toBe(
			"Feed the cat",
		);
	});

	it("only shows what may not be changed here, or is out of date", async () => {
		const { core, frame } = await hub({ changeable: false });
		expect(frame().text()).toContain("by voice or on a phone");
		expect(frame().find("button[data-reminder]").exists()).toBe(false);
		expect(frame().find("[data-reminders-add]").exists()).toBe(false);
		core.capabilities.setStale("dev", true);
		await settle();
		expect(frame().text()).toContain("Changes are paused");
		expect(frame().text()).toContain("Feed the cat");
	});
});

describe("the Reminders element", () => {
	it("shows the next ones, with the day of those that are not today", async () => {
		const { core, wrapper } = await hub({}, false);
		const band = core.widgets
			.currentLayout()
			.bands.find((b) => b.slots.some((s) => s.element === "agenda"))!;
		await core.invoke("layout.edit", { active: true }, ui);
		await core.invoke(
			"layout.insert",
			{ type: "reminders", into: { bandId: band.id, index: 2 } },
			ui,
		);
		await core.invoke("layout.edit", { active: false }, ui);
		await settle();
		const lines = () =>
			wrapper.findAll("[data-glance-reminder]").map((line) => line.text());
		expect(lines()[0]).toContain("Take the bins out");
		expect(lines()[0]).not.toContain("Today");
		expect(lines()[1]).toContain("Turn off the lights");
		expect(lines()[2]).toMatch(/07:00.*Alarm.*Tomorrow/s);
		core.capabilities.setStale("dev", true);
		await settle();
		expect(wrapper.find(".glance__stale").exists()).toBe(true);
		expect(lines()).toHaveLength(4);
	});
});

describe("a reminder's notice", () => {
	const HOUR = 3_600_000;
	const due = [
		{
			id: "tea",
			text: "Tea with Kim",
			at: new Date(Date.now() - 48 * HOUR).toISOString(),
			person: "Sam",
		},
	];

	it("says whom it is for and when it was, and is answered by its buttons", async () => {
		const { wrapper, asked } = await hub({ due }, false);
		const card = wrapper.get(".card--notice");
		expect(card.text()).toContain("Tea with Kim");
		expect(card.text()).toContain("For Sam");
		// It is from another day, so its day is there too.
		expect(card.get("time").text()).toMatch(/,.*\d\d:\d\d/);
		const later = card
			.findAll("button")
			.find((b) => b.text() === "In 10 minutes")!;
		await later.trigger("click");
		await settle();
		expect(asked).toEqual([
			["reminders.again", { reminder: "tea", minutes: 10 }],
		]);
		expect(wrapper.find(".card--notice").exists()).toBe(false);
	});

	it("is in the center when nobody answers it, with whom it was for", async () => {
		const { wrapper, core } = await hub({ due }, false);
		core.notifications.lapse("reminder:dev/tea");
		await settle();
		expect(wrapper.find(".card--notice").exists()).toBe(false);
		expect(core.state.get("notifications.history").unseen).toBe(1);
		await wrapper.get('[data-dock="apps"]').trigger("click");
		await settle();
		await wrapper.get('[data-apps="notifications"]').trigger("click");
		await settle();
		const center = wrapper.get('[role="dialog"]').text();
		expect(center).toContain("Tea with Kim");
		expect(center).toContain("For Sam");
	});

	it("stays when it could not be answered, and says so", async () => {
		const { wrapper, core } = await hub({ due }, false);
		await core.plugins.stopAll();
		await settle();
		const done = wrapper
			.get(".card--notice")
			.findAll("button")
			.find((b) => b.text() === "Done")!;
		await done.trigger("click");
		await settle();
		expect(wrapper.find(".card--notice").exists()).toBe(true);
		expect(wrapper.get(".card--info").text()).toContain("did not go through");
	});
});

describe("an alarm that rings", () => {
	it("is snoozed for ten minutes in place of one more", async () => {
		const soon = new Date(Date.now() + 1000).toISOString();
		const { core, wrapper } = await hub(
			{ coming: [{ id: "a", kind: "alarm", at: soon, rooms: [] }] },
			false,
		);
		await core.invoke("timer.start", { durationMs: 1000, label: "alarm" }, ui);
		await new Promise((r) => setTimeout(r, 1100));
		await settle();
		const snooze = wrapper.get("[data-timer-snooze]");
		expect(snooze.text()).toBe("Snooze");
		await snooze.trigger("click");
		await settle();
		const [timer] = Object.values(core.state.get("timers.items"));
		expect(timer).toMatchObject({
			label: "alarm",
			state: "running",
			durationMs: 600_000,
		});
	});
});
