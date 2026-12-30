import type { VoiceResult, VoiceState } from "@skyhold/sdk";
import { describe, expect, it } from "vitest";
import { ACCEPT_OFFER, acceptOffer, ACTIONS } from "../src/actions";
import { RECIPES } from "../src/recipes";
import { SEARCHING } from "../src/searching";
import {
	APPS,
	EVERY,
	hubWith,
	idle,
	not,
	offered,
	ok,
	run,
	TUBES,
	updates,
} from "./ask";
import { commandProblems, schemaProblems, type Value } from "./check";

const listsOf = (state: Partial<VoiceState>) =>
	(
		updates(state)["lists.update"] as {
			lists: Record<string, { values?: Value[]; wildcard?: boolean }>;
		}
	).lists;

const playing = { media: { playing: true, paused: false, muted: false } };
const paused = { media: { playing: false, paused: true, muted: false } };
const muted = { media: { playing: true, paused: false, muted: true } };
const silent = { media: { playing: false, paused: false, muted: false } };

describe("what is offered", () => {
	it("is Seneschal's own requests, with words for every reply that only Skyhold has", () => {
		const all = offered();
		expect(all.map((c) => c.id).sort()).toEqual(Object.keys(ACTIONS).sort());
		expect(all.flatMap(commandProblems)).toEqual([]);
		for (const [method, name] of [
			["commands.update", "CommandsUpdate"],
			["lists.update", "ListsUpdate"],
			["offers.update", "OffersUpdate"],
			["commands.availability", "Availability"],
		] as const)
			expect(
				schemaProblems(name, { seq: 1, ...updates({})[method] }),
				method,
			).toEqual([]);
	});

	it("asks who it is for only where that may tell which app", () => {
		expect(offered().flatMap((c) => (c.person ? [c.id] : []))).toEqual([
			"core.app.open",
			"core.search",
			"core.search.play",
		]);
	});

	it("takes the commands that the manifest asks for, and no others", () => {
		const uses = new Set(Object.values(ACTIONS).flatMap((a) => a.uses));
		expect([...uses, ACCEPT_OFFER].sort()).toEqual([...EVERY].sort());
	});

	it("is only what voice may use here", () => {
		const ids = (...commands: string[]) =>
			offered({ commands }).map((c) => c.id);
		expect(ids()).toEqual([]);
		expect(ids("widget.open")).toEqual([
			"core.app.open",
			"core.list.open",
			"core.recipe.open",
			"core.meal.open",
			"core.recipe.search",
			"core.search",
			"core.search.play",
		]);
		expect(ids("media.mute")).toEqual([
			"core.volume.mute",
			"core.volume.unmute",
		]);
		// Either of the two that end a sound will do.
		expect(ids("timer.dismiss")).toEqual(["core.sound.silence"]);
		expect(ids("notify.silence")).toEqual(["core.sound.silence"]);
	});

	it("is the same whatever is on the screen", () => {
		const cooking: Partial<VoiceState> = {
			recipe: "cooking",
			results: [{ id: "r", name: "Pie" }],
			offers: [{ id: "s", durationMs: 60_000 }],
		};
		expect(offered({ ...playing, ...cooking, appOpen: true })).toEqual(
			offered(silent),
		);
	});

	it("is about recipes and lists only while there is an app for them", () => {
		const about = (apps: VoiceState["apps"]) =>
			offered({ apps })
				.map((c) => c.id)
				.filter((id) => id in RECIPES || id === "core.list.open");
		const lists = { id: "todo", type: "lists", names: ["Lists"] };
		const recipes = { id: "food", type: "recipes", names: ["Food"] };
		expect(about([])).toEqual([]);
		expect(about([lists])).toEqual(["core.list.open"]);
		expect(about([recipes]).sort()).toEqual(Object.keys(RECIPES).sort());
		// It is not told of the apps when it may not open any.
		expect(about(undefined)).toContain("core.recipe.next");
	});

	it("names the apps within Seneschal's limits", () => {
		const values = (apps: Array<{ id: string; names: string[] }> | undefined) =>
			listsOf({ apps: apps?.map((app) => ({ ...app, type: "x" })) }).app!
				.values;
		expect(values(undefined)).toEqual([]);
		expect(
			values([
				{ id: "a", names: [" Lists ", "", "  "] },
				{ id: "blank", names: [" "] },
				{ id: "long", names: ["🎵".repeat(120)] },
				{ id: "many", names: Array.from({ length: 12 }, (_, i) => `n${i}`) },
			]),
		).toEqual([
			{ value: "a", names: ["Lists"] },
			{ value: "long", names: ["🎵".repeat(100)] },
			{
				value: "many",
				names: ["n0", "n1", "n2", "n3", "n4", "n5", "n6", "n7"],
			},
		]);
		const lots = Array.from({ length: 250 }, (_, i) => ({
			id: `app-${i}`,
			names: [`App ${i}`],
		}));
		expect(values(lots)).toHaveLength(200);
	});

	it("has the lists, and what is on the screen to choose from, in the same order", () => {
		const { list, item, recipe } = listsOf({
			lists: [
				{ id: "todo/2", name: "Shopping" },
				{ id: "todo/1", name: "Jobs" },
			],
			results: [{ id: "mealie/9", name: "Leek pie" }],
		});
		expect(list!.values).toEqual([
			{ value: "todo/2", names: ["Shopping"] },
			{ value: "todo/1", names: ["Jobs"] },
		]);
		expect(item!.values).toEqual([{ value: "mealie/9", names: ["Leek pie"] }]);
		// The hub looks up any words itself, if it has recipes at all.
		expect(recipe).toEqual({ wildcard: true });
		expect(listsOf({ apps: [] }).recipe).toEqual({ wildcard: false });
		expect(listsOf({}).item!.values).toEqual([]);
	});

	it("has the timers that are offered, by what they are for and how long", () => {
		const offers = (state: Partial<VoiceState>) =>
			(updates(state)["offers.update"] as { offers: object[] }).offers;
		expect(offers({})).toEqual([]);
		expect(
			offers({
				offers: [
					{ id: "s-1", durationMs: 720_400, name: "Leek pie" },
					{ id: "s-2", durationMs: 60_000 },
				],
			}),
		).toEqual([
			{ id: "s-1", kind: "timer", names: ["Leek pie"], duration: 720 },
			{ id: "s-2", kind: "timer", names: [], duration: 60 },
		]);
		const lots = Array.from({ length: 20 }, (_, i) => ({
			id: `s-${i}`,
			durationMs: 1000,
		}));
		// The newest of them.
		expect(offers({ offers: lots })).toHaveLength(16);
		expect(offers({ offers: lots }).at(-1)).toMatchObject({ id: "s-19" });
	});
});

describe("what there is nothing to do for now", () => {
	const nothingPlays = "core.media.nothing_playing";
	const kinds = [
		"core.media.pause",
		"core.media.stop",
		"core.media.next",
		"core.media.previous",
		"core.volume.up",
		"core.volume.down",
		"core.volume.set",
		"core.volume.mute",
	];
	const media = (state: Partial<VoiceState>) =>
		Object.fromEntries(
			Object.entries(idle(state))
				.filter(([id]) => /^core\.(media|volume)/.test(id))
				.map(([id, said]) => [id, said.outcome]),
		);
	const all = (ids: string[], outcome: string) =>
		Object.fromEntries(ids.map((id) => [id, outcome]));

	it("is anything about the sound, when nothing plays", () => {
		expect(media(silent)).toEqual(
			all([...kinds, "core.media.resume", "core.volume.unmute"], nothingPlays),
		);
		expect(media(paused)).toEqual(
			all([...kinds, "core.volume.unmute"], nothingPlays),
		);
	});

	it("is only what does not fit, when something plays", () => {
		expect(media(playing)).toEqual({
			"core.volume.unmute": "core.volume.not_muted",
		});
		expect(media(muted)).toEqual({});
	});

	it("is closing an app with none open, and quieting nothing", () => {
		const quiet = { timers: [], notifications: false };
		expect(idle({ appOpen: false, sounding: quiet })).toMatchObject({
			"core.app.close": { outcome: "core.app.none_open" },
			"core.sound.silence": { outcome: "core.sound.nothing_sounding" },
		});
		for (const sounding of [
			{ timers: ["t1"], notifications: false },
			{ timers: [], notifications: true },
		]) {
			const without = Object.keys(idle({ appOpen: true, sounding }));
			expect(without).not.toContain("core.app.close");
			expect(without).not.toContain("core.sound.silence");
		}
	});

	it("is never opening an app or going home", () => {
		const without = Object.keys(idle({}));
		expect(without).toContain("core.app.close");
		expect(without).not.toContain("core.app.open");
		expect(without).not.toContain("core.screen.home");
	});
});

/** A request, what the hub is asked for, and the answer when it did it. */
const PLAIN: Array<
	[
		id: string,
		args: Record<string, unknown>,
		asked: [string, object],
		answer: object,
		state?: Partial<VoiceState>,
	]
> = [
	[
		"core.app.open",
		{ app: "lists" },
		["widget.open", { configured: "lists" }],
		{ status: "done", outcome: "core.app.opened", facts: { app: "Lists" } },
	],
	["core.app.close", {}, ["widget.close", {}], { status: "done" }],
	[
		"core.app.close",
		{ app: "agenda" },
		["widget.close", { configured: "agenda" }],
		{ status: "done" },
	],
	[
		"core.screen.home",
		{},
		["layout.apply", { layoutId: "ambient" }],
		{ status: "shown" },
	],
	["core.media.pause", {}, ["media.pause", {}], { status: "done" }],
	["core.media.next", {}, ["media.next", {}], { status: "done" }],
	["core.media.previous", {}, ["media.previous", {}], { status: "done" }],
	[
		"core.media.stop",
		{},
		["media.stop", {}],
		{ status: "done", outcome: "core.media.stopped" },
	],
	["core.media.resume", {}, ["media.play", {}], { status: "done" }, paused],
	[
		"core.media.resume",
		{ kind: "book" },
		["media.play", { kind: "book" }],
		{ status: "done" },
		playing,
	],
	[
		"core.volume.up",
		{},
		["audio.volume", { category: "media", step: 10 }],
		{ status: "done" },
	],
	[
		"core.volume.up",
		{ percent: 25 },
		["audio.volume", { category: "media", step: 25 }],
		{ status: "done" },
	],
	[
		"core.volume.down",
		{},
		["audio.volume", { category: "media", step: -10 }],
		{ status: "done" },
	],
	[
		"core.volume.set",
		{ percent: 30 },
		["audio.volume", { category: "media", level: 30 }],
		{ status: "done" },
	],
	[
		"core.volume.set",
		{ percent: 130 },
		["audio.volume", { category: "media", level: 100 }],
		{ status: "done" },
	],
	["core.volume.mute", {}, ["media.mute", { muted: true }], { status: "done" }],
	[
		"core.volume.unmute",
		{},
		["media.mute", { muted: false }],
		{ status: "done" },
	],
];

/** A request that the hub does not carry out: its code, and the answer. */
const FAILING: Array<
	[
		id: string,
		commandId: string,
		code: string,
		answer: object,
		args?: Record<string, unknown>,
	]
> = [
	[
		"core.app.open",
		"widget.open",
		"unknown-widget",
		{ status: "refused", outcome: "core.app.unknown", facts: { app: "Lists" } },
		{ app: "lists" },
	],
	[
		"core.app.open",
		"widget.open",
		"zone-busy",
		{ status: "refused", outcome: "core.screen.in_use" },
		{ app: "lists" },
	],
	[
		"core.list.open",
		"widget.open",
		"unknown-list",
		{ status: "refused", outcome: "core.screen.gone" },
		{ list: "todo/1" },
	],
	[
		"core.list.open",
		"widget.open",
		"zone-busy",
		{ status: "refused", outcome: "core.screen.in_use" },
		{ list: "todo/1" },
	],
	[
		"core.app.close",
		"widget.close",
		"none-open",
		{ status: "passed", outcome: "core.app.none_open" },
	],
	[
		"core.app.close",
		"widget.close",
		"not-open",
		{
			status: "passed",
			outcome: "core.app.not_open",
			facts: { app: "Calendar" },
		},
		{ app: "agenda" },
	],
	...["core.media.pause", "core.media.stop"].map(
		(id): [string, string, string, object] => [
			id,
			id.replace("core.", ""),
			"nothing-playing",
			{ status: "passed", outcome: "core.media.nothing_playing" },
		],
	),
	[
		"core.media.resume",
		"media.play",
		"nothing-playing",
		{ status: "passed", outcome: "core.media.nothing_paused" },
		{ kind: "book" },
	],
	[
		"core.volume.up",
		"audio.volume",
		"nothing-playing",
		{ status: "passed", outcome: "core.media.nothing_playing" },
	],
	...(["next", "previous"] as const).flatMap(
		(which): Array<[string, string, string, object]> => [
			[
				`core.media.${which}`,
				`media.${which}`,
				`no-${which}`,
				{ status: "refused", outcome: "core.screen.no_more" },
			],
			[
				`core.media.${which}`,
				`media.${which}`,
				"cannot-skip",
				{ status: "refused", outcome: "core.media.cannot_skip" },
			],
			[
				`core.media.${which}`,
				`media.${which}`,
				"not-supported",
				{ status: "refused", outcome: "core.media.cannot_skip" },
			],
			[
				`core.media.${which}`,
				`media.${which}`,
				"nothing-playing",
				{ status: "passed", outcome: "core.media.nothing_playing" },
			],
		],
	),
];

describe("each request", () => {
	it.each(PLAIN)("%s %j", async (id, args, asked, answer, state) => {
		const done = await run(id, args, {}, state);
		expect(done).toEqual({ asked: [asked], answer });
	});

	it("has an example above, or tests of its own", () => {
		const shown = new Set([
			...PLAIN.map(([id]) => id),
			...Object.keys(RECIPES),
			...Object.keys(SEARCHING),
		]);
		expect(Object.keys(ACTIONS).filter((id) => !shown.has(id))).toEqual([
			"core.list.open",
			"core.sound.silence",
		]);
	});

	it.each(FAILING)(
		"%s, when %s says %s",
		async (id, commandId, code, answer, args) => {
			const { answer: given } = await run(id, args, { [commandId]: not(code) });
			expect(given).toEqual(answer);
		},
	);

	it.each(Object.keys(ACTIONS))(
		"%s: says when it waits for someone, may not, or failed",
		async (id) => {
			const state = {
				...paused,
				sounding: { timers: ["t1"], notifications: true },
				results: [{ id: "mealie/1", name: "Pie" }],
			};
			const all = async (result: VoiceResult) => {
				const hub = Object.fromEntries(
					ACTIONS[id]!.uses.map((commandId) => [commandId, result]),
				);
				const args = {
					...{ app: "lists", list: "todo/1", item: "mealie/1", percent: 5 },
					...{
						recipe: "pie",
						meal: "dinner",
						query: "pie",
						ingredient: "leeks",
					},
				};
				return (await run(id, args, hub, state)).answer;
			};
			expect(await all({ status: "pending", requestId: "r" })).toEqual({
				status: "refused",
				outcome: "core.screen.confirm",
			});
			for (const reason of ["not-exposed", "not-granted"])
				expect(await all({ status: "rejected", reason, message: "" })).toEqual({
					status: "refused",
					outcome: "skyhold.not_allowed",
				});
			for (const broken of [
				not("provider-error"),
				not("constructor"),
				{ status: "rejected", reason: "invalid-args", message: "" } as const,
			])
				expect(await all(broken)).toEqual({
					status: "refused",
					outcome: "skyhold.failed",
				});
		},
	);
});

describe("some requests", () => {
	it("say which app was closed; a cast has no name of its own", async () => {
		const closed = async (value: unknown) =>
			(await run("core.app.close", {}, { "widget.close": ok(value) })).answer;
		expect(await closed({ configured: "agenda" })).toEqual({
			status: "done",
			outcome: "core.app.closed",
			facts: { app: "Calendar" },
		});
		expect(await closed({ configured: "cast" })).toEqual({ status: "done" });
		expect(await closed({})).toEqual({ status: "done" });
	});

	it("say which app it was, of several that go by the name", async () => {
		const about = async (
			what: "open" | "close",
			app: string,
			answer: VoiceResult,
		) =>
			run(
				`core.app.${what}`,
				{ app },
				{ [`widget.${what}`]: answer },
				{ apps: [...APPS, ...TUBES] },
			);
		const among = { among: ["sams", "alexs"] };
		const alexs = ok({ configured: "alexs" });
		const facts = { app: "Alex's YouTube" };
		for (const what of ["open", "close"] as const)
			expect(await about(what, "any:YouTube", alexs)).toMatchObject({
				asked: [[`widget.${what}`, among]],
				answer: { status: "done", facts },
			});
		// One that is named alone is asked for alone.
		expect((await about("open", "alexs", ok({}))).asked).toEqual([
			["widget.open", { configured: "alexs" }],
		]);
		expect(
			(await about("close", "any:YouTube", not("not-open"))).answer,
		).toMatchObject({
			outcome: "core.app.not_open",
			facts: { app: "YouTube" },
		});
	});

	it("open the app of whoever asked, of several that go by the name", async () => {
		const sams = ok({ configured: "sams" });
		const [app, state] = ["any:YouTube", { apps: [...APPS, ...TUBES] }];
		expect(
			await run("core.app.open", { app }, { "widget.open": sams }, state, [
				"sams",
			]),
		).toMatchObject({
			asked: [["widget.open", { configured: "sams" }]],
			answer: { outcome: "core.app.opened", facts: { app: "Sam's YouTube" } },
		});
	});

	it("name an app that has gone since by what was asked for", async () => {
		expect(
			(
				await run(
					"core.app.open",
					{ app: "crossword" },
					{ "widget.open": not("unknown-widget") },
				)
			).answer,
		).toMatchObject({ facts: { app: "crossword" } });
	});

	it("say which list was opened, without the word for it", async () => {
		const opened = (name: string) =>
			run(
				"core.list.open",
				{ list: "todo/1" },
				{ "widget.open": ok({ widgetId: "w", opened: { name } }) },
			);
		expect(await opened("Shopping list")).toMatchObject({
			asked: [["widget.open", { configured: "lists", list: "todo/1" }]],
			answer: {
				status: "done",
				outcome: "core.list.opened",
				facts: { list: "Shopping" },
			},
		});
		for (const name of ["Jobs", "List", "Checklist"])
			expect((await opened(name)).answer.facts).toEqual({ list: name });
	});

	it("leave “carry on” to the rest of the room while the hub plays", async () => {
		expect(await run("core.media.resume", {}, {}, playing)).toEqual({
			asked: [],
			answer: { status: "passed", outcome: "core.media.nothing_paused" },
		});
	});
});

describe("quieting what sounds", () => {
	const sounding = (timers: string[], notifications: boolean) => ({
		sounding: { timers, notifications },
	});
	const silence = (hub: Record<string, VoiceResult>, state: object) =>
		run("core.sound.silence", {}, hub, state);

	it("ends each timer that rings, and quiets an alert, which stays on the screen", async () => {
		expect(await silence({}, sounding(["t1", "t2"], true))).toEqual({
			asked: [
				["notify.silence", {}],
				["timer.dismiss", { timerId: "t1" }],
				["timer.dismiss", { timerId: "t2" }],
			],
			answer: { status: "done", outcome: "core.sound.silenced" },
		});
		expect(await silence({}, sounding(["t1"], false))).toEqual({
			asked: [["timer.dismiss", { timerId: "t1" }]],
			answer: { status: "done", outcome: "core.sound.stopped" },
		});
	});

	it("is done when anything ended, and passed on when nothing sounded after all", async () => {
		const quiet = { "notify.silence": not("nothing-sounding") };
		expect((await silence(quiet, sounding(["t1"], true))).answer).toEqual({
			status: "done",
			outcome: "core.sound.stopped",
		});
		const nothing = {
			status: "passed",
			outcome: "core.sound.nothing_sounding",
		};
		expect((await silence(quiet, sounding([], true))).answer).toEqual(nothing);
		for (const code of ["unknown-timer", "not-finished"])
			expect(
				(await silence({ "timer.dismiss": not(code) }, sounding(["t1"], false)))
					.answer,
			).toEqual(nothing);
		for (const state of [{}, sounding([], false)])
			expect(await silence({}, state)).toEqual({ asked: [], answer: nothing });
	});
});

describe("a timer that is offered", () => {
	const offers = [
		{ id: "s-1", durationMs: 720_000, name: "Leek pie" },
		{ id: "s-2", durationMs: 60_000 },
	];
	const accept = async (
		id: string,
		result: VoiceResult = ok({ timerId: "t" }),
	) => {
		const { asked, panel } = hubWith({ [ACCEPT_OFFER]: result }, { offers });
		return { asked, answer: await acceptOffer(id, panel) };
	};

	it("starts, and is said to by its length and what it is for", async () => {
		expect(await accept("s-1")).toEqual({
			asked: [[ACCEPT_OFFER, { suggestionId: "s-1" }]],
			answer: {
				status: "done",
				outcome: "core.timer.started",
				facts: { duration: 720, name: "Leek pie" },
			},
		});
		expect((await accept("s-2")).answer).toMatchObject({
			facts: { duration: 60 },
		});
		// It was offered a moment ago.
		expect((await accept("s-0")).answer).toEqual({ status: "done" });
	});

	it("is said to be gone when someone else had it", async () => {
		for (const code of ["not-offered", "unknown-suggestion"])
			expect((await accept("s-1", not(code))).answer).toEqual({
				status: "refused",
				outcome: "core.screen.gone",
			});
	});
});
