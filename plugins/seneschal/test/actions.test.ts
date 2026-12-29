import type { VoiceResult, VoiceState } from "@skyhold/sdk";
import { describe, expect, it } from "vitest";
import manifest from "../package.json";
import { ACTIONS, type Panel } from "../src/actions";
import { updatesFor } from "../src/offer";
import {
	ACTIONS as THEIRS,
	commandProblems,
	saidProblems,
	schemaProblems,
	type Command,
} from "./check";

const EVERY = manifest.skyhold.commandRequests;
const NAMES: Record<string, string> = { lists: "Lists", agenda: "Calendar" };

const ok = (value?: unknown): VoiceResult => ({ status: "ok", value });
const not = (code: string): VoiceResult => ({
	status: "failed",
	code,
	message: "The core's own words, which are never said",
});

const updates = (state: Partial<VoiceState>) =>
	updatesFor({ commands: EVERY, words: false, ...state });
const offered = (state: Partial<VoiceState> = {}) =>
	(updates(state)["commands.update"] as { commands: Command[] }).commands;
const idle = (state: Partial<VoiceState>) =>
	(
		updates(state)["commands.availability"] as {
			outcomes: Record<string, { outcome: string }>;
		}
	).outcomes;
const command = (id: string) => offered().find((c) => c.id === id)!;

/** Ask for one, with the hub's answers by command; everything it says is checked. */
async function run(
	id: string,
	args: Record<string, unknown> = {},
	hub: Record<string, VoiceResult> = {},
	state: Partial<VoiceState> = {},
) {
	const asked: Array<[string, object]> = [];
	const read = new Set<string>();
	const panel: Panel = {
		state: { commands: EVERY, words: false, ...state },
		nameOf: (app) => NAMES[app],
		ask: async (commandId, given) => {
			asked.push([commandId, given]);
			return hub[commandId] ?? ok();
		},
	};
	const answer = await ACTIONS[id]!.run(
		new Proxy(args, {
			get: (all, name) => (read.add(String(name)), all[String(name)]),
		}),
		panel,
	);
	expect(schemaProblems("CommandResult", answer)).toEqual([]);
	expect(saidProblems(command(id), answer)).toEqual([]);
	// It uses nothing that Seneschal does not send with that request.
	expect(Object.keys(THEIRS.get(id)!.arguments ?? {})).toEqual(
		expect.arrayContaining([...read]),
	);
	return { asked, answer };
}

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
			["commands.availability", "Availability"],
		] as const)
			expect(
				schemaProblems(name, { seq: 1, ...updates({})[method] }),
				method,
			).toEqual([]);
	});

	it("takes the commands that the manifest asks for, and no others", () => {
		const uses = new Set(Object.values(ACTIONS).flatMap((a) => a.uses));
		expect([...uses].sort()).toEqual([...EVERY].sort());
	});

	it("is only what voice may use here", () => {
		const ids = (...commands: string[]) =>
			offered({ commands }).map((c) => c.id);
		expect(ids()).toEqual([]);
		expect(ids("widget.open")).toEqual(["core.app.open"]);
		expect(ids("media.mute")).toEqual([
			"core.volume.mute",
			"core.volume.unmute",
		]);
		// Either of the two that end a sound will do.
		expect(ids("timer.dismiss")).toEqual(["core.sound.silence"]);
		expect(ids("notify.silence")).toEqual(["core.sound.silence"]);
	});

	it("is the same whatever is on the screen", () => {
		expect(offered({ ...playing, appOpen: true, apps: [] })).toEqual(
			offered(silent),
		);
	});

	it("names the apps within Seneschal's limits", () => {
		const values = (apps: VoiceState["apps"]) => {
			const { lists } = updates({ apps })["lists.update"] as {
				lists: { app: { values: Array<{ value: string; names: string[] }> } };
			};
			return lists.app.values;
		};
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

	it("has an example above", () => {
		const shown = new Set(PLAIN.map(([id]) => id));
		expect(Object.keys(ACTIONS).filter((id) => !shown.has(id))).toEqual([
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
			};
			const all = async (result: VoiceResult) => {
				const hub = Object.fromEntries(
					ACTIONS[id]!.uses.map((commandId) => [commandId, result]),
				);
				return (await run(id, { app: "lists", percent: 5 }, hub, state)).answer;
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
				not("unavailable"),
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
