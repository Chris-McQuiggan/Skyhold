import type { VoiceApp, VoiceResult, VoiceState } from "@skyhold/sdk";
import { describe, expect, it } from "vitest";
import { APPS, not, offered, ok, run, TUBES, updates } from "./ask";

const OPEN = "widget.open";
const CHOOSE = "results.open";
/** What the hub says when an app opened on something. */
const on = (app: string, more: object = {}) =>
	ok({ widgetId: "w1", bandId: "b", opened: { app, name: "Emma", ...more } });

const said = (status: string) => (outcome: string, facts: object) => ({
	status,
	outcome,
	facts,
});
const [done, refused, passed] = [said("done"), said("refused"), said("passed")];

describe("searching an app", () => {
	const search = (
		args: Record<string, unknown>,
		result: VoiceResult = on("spoken"),
		state?: Partial<VoiceState>,
		own?: string[],
	) =>
		run(
			"core.search",
			{ query: "Emma", ...args },
			{ [OPEN]: result },
			state,
			own,
		);
	const facts = { app: "Sam's books", query: "Emma" };

	it("goes to the app that was named", async () => {
		expect(await search({ app: "spoken" })).toEqual({
			asked: [[OPEN, { configured: "spoken", search: "Emma" }]],
			answer: done("core.search.shown", facts),
			late: done("core.search.running", facts),
		});
	});

	it("goes to an app that has such things, the one meant for them first", async () => {
		const place = async (kind: string, apps?: VoiceApp[]) => {
			const { asked, answer } = await search(
				{ kind },
				undefined,
				apps && { apps },
			);
			return asked[0]?.[1] ?? answer;
		};
		const only = (...types: string[]) =>
			APPS.filter(({ type }) => types.includes(type));
		const [tunes, spoken] = ["tunes", "spoken"].map((configured) => ({
			configured,
			search: "Emma",
		}));
		expect(await place("music")).toEqual(tunes);
		expect(await place("book")).toEqual(spoken);
		expect(await place("podcast")).toEqual(spoken);
		// A music library has books too.
		expect(await place("book", only("music", "recipes"))).toEqual(tunes);
		// Of several that are as good, the hub takes the one last used.
		const books = ["b1", "b2"].map((id) => ({ ...APPS.at(-1)!, id }));
		expect(await place("book", [...APPS.slice(0, -1), ...books])).toEqual({
			among: ["b1", "b2"],
			search: "Emma",
		});
		// Nothing here has them: someone else may.
		const nowhere = { status: "passed", outcome: "core.search.nowhere" };
		expect(await place("video")).toEqual(nowhere);
		expect(await place("music", only("listen"))).toEqual(nowhere);
	});

	it("goes to the app of whoever asked, of several that would do", async () => {
		const alexs = { ...APPS.at(-1)!, id: "alexs-books", names: ["Alex's"] };
		const apps = [...APPS, alexs, ...TUBES];
		const asked = async (args: object, own: string[]) =>
			await search({ ...args }, undefined, { apps }, own);
		const mine = await asked({ kind: "book" }, ["alexs-books", "alexs"]);
		expect(mine.asked).toEqual([
			[OPEN, { configured: "alexs-books", search: "Emma" }],
		]);
		// Which one that is, it knows before the hub has answered.
		expect(mine.late).toEqual(
			done("core.search.running", { app: "Alex's", query: "Emma" }),
		);
		const where = async (args: object, own: string[]) =>
			(await asked(args, own)).asked[0]![1];
		expect(await where({ app: "any:YouTube" }, ["alexs"])).toEqual({
			configured: "alexs",
			search: "Emma",
		});
		// Neither what they named nor what they look at gives way to what is theirs.
		expect(await where({ app: "spoken" }, ["alexs-books"])).toEqual({
			configured: "spoken",
			search: "Emma",
		});
		expect(await where({}, ["alexs-books"])).toEqual({ search: "Emma" });
	});

	it("leaves it to the hub which app someone looks at, and asks when that is none", async () => {
		const { asked, answer, late } = await search({}, on("tunes"));
		expect(asked).toEqual([[OPEN, { search: "Emma" }]]);
		expect(answer).toEqual(
			done("core.search.shown", { app: "Music", query: "Emma" }),
		);
		// Which one that is, it does not know by then.
		expect(late).toEqual({ status: "shown" });
		const which = {
			status: "ask",
			argument: "app",
			choices: [
				{ value: "cookery", names: ["Cookery"] },
				{ value: "recipes", names: ["Recipes"] },
				{ value: "tunes", names: ["Music", "songs"] },
				{ value: "spoken", names: ["Sam's books"] },
			],
			// Nothing shows them, so they are read out.
			on_screen: false,
			outcome: "core.search.where",
			facts: { query: "Emma" },
		};
		expect((await search({}, not("which-app"))).answer).toEqual(which);
		// An app that shows the same as another is no other place to look in.
		const [books] = APPS.slice(-1);
		const listen = {
			id: "listen",
			type: "listen",
			names: ["Listen"],
			search: true as const,
			sameAs: "spoken",
		};
		const kids = { ...listen, id: "kids", names: ["Kids"], sameAs: undefined };
		const both = { apps: [listen, ...APPS] };
		expect((await search({}, not("which-app"), both)).answer).toEqual(which);
		// Nor does it know which one that is of several for books.
		const finds = APPS.at(-1)!.finds!;
		const more = { apps: [{ ...kids, finds }, ...APPS] };
		expect((await search({ kind: "book" }, undefined, more)).late).toEqual({
			status: "shown",
		});
		// With one library alone there is nothing to ask, and its name is known.
		const one = await search({}, on("listen"), { apps: [listen, books!] });
		expect(one.asked).toEqual([[OPEN, { search: "Emma" }]]);
		expect(one.answer).toEqual(
			done("core.search.shown", { app: "Listen", query: "Emma" }),
		);
		expect(one.late).toEqual(done("core.search.running", facts));
		// Two of one name cannot be told apart.
		const twins = ["a", "b"].map((id) => ({ ...APPS.at(-1)!, id }));
		expect(
			(await search({}, not("which-app"), { apps: twins })).answer,
		).toEqual({ status: "passed" });
	});

	it("says how it goes, once the app is open", async () => {
		const answer = async (how: string) =>
			(await search({ app: "spoken" }, on("spoken", { search: how }))).answer;
		expect(await answer("running")).toEqual(done("core.search.running", facts));
		expect(await answer("nothing")).toEqual(
			refused("core.search.nothing", facts),
		);
		expect(await answer("failed")).toEqual(
			refused("core.service.unreachable", { service: "Sam's books" }),
		);
		// It shows something, and only people can tell what.
		expect(await answer("unread")).toEqual(
			done("skyhold.choose", { app: "Sam's books" }),
		);
	});

	it("leaves it to others while nothing opened for it", async () => {
		const why = async (
			code: string,
			at?: Record<string, string>,
			args: object = { app: "spoken" },
		) => (await search({ ...args }, not(code, at))).answer;
		expect(await why("unavailable", { app: "spoken" })).toEqual(
			passed("core.service.unreachable", { service: "Sam's books" }),
		);
		expect(await why("nothing-found", { app: "cookery" }, {})).toEqual(
			passed("core.search.nothing", { app: "Cookery", query: "Emma" }),
		);
		expect(await why("zone-busy", undefined, { kind: "music" })).toEqual({
			status: "refused",
			outcome: "core.screen.in_use",
		});
		expect(await why("unknown-widget", undefined, { kind: "music" })).toEqual(
			refused("core.app.unknown", { app: "Music" }),
		);
		// It does not know which app that was about.
		for (const code of ["unknown-widget", "unavailable", "nothing-found"])
			expect(await why(code, undefined, {}), code).toEqual({
				status: "refused",
				outcome: "skyhold.failed",
			});
	});

	it("is offered while there is an app to search, of those that can be", () => {
		const { lists } = updates({})["lists.update"] as {
			lists: Record<string, { values: Array<{ value: string }> }>;
		};
		expect(lists.search_app!.values.map(({ value }) => value)).toEqual([
			"cookery",
			"recipes",
			"tunes",
			"spoken",
		]);
		const ids = (apps: VoiceApp[]) => offered({ apps }).map(({ id }) => id);
		for (const id of ["core.search", "core.search.play"]) {
			expect(ids(APPS)).toContain(id);
			expect(ids(APPS.slice(0, 2))).not.toContain(id);
		}
	});
});

describe("playing what a search finds", () => {
	const PLAY = { search: "Emma", play: true };
	const play = (
		args: Record<string, unknown>,
		result: VoiceResult = on("alexs", { name: "Fix it", playing: true }),
		apps = [...APPS, ...TUBES],
	) =>
		run(
			"core.search.play",
			{ query: "Emma", ...args },
			{ [OPEN]: result },
			{ apps },
		);
	const playing = done("core.video.playing", { title: "Fix it" });

	it("plays the first video, in the app that has them, and says its name", async () => {
		const both = { among: ["sams", "alexs"], ...PLAY };
		for (const args of [{ kind: "video" }, { app: "any:YouTube" }])
			expect(await play(args)).toMatchObject({
				asked: [[OPEN, both]],
				answer: playing,
			});
		const alexs = { configured: "alexs", ...PLAY };
		for (const [args, apps] of [
			[{ app: "alexs" }, undefined],
			[{ kind: "video" }, TUBES.slice(1)],
		] as const)
			expect(await play({ ...args }, undefined, apps && [...apps])).toEqual({
				asked: [[OPEN, alexs]],
				answer: playing,
				late: done("core.search.running", {
					app: "Alex's YouTube",
					query: "Emma",
				}),
			});
		// Which of the two it is, it does not know by then.
		expect((await play({ kind: "video" })).late).toEqual({ status: "shown" });
		expect((await play({ app: "any:YouTube" })).late).toEqual(
			done("core.search.running", { app: "YouTube", query: "Emma" }),
		);
	});

	it("says how it goes while nothing plays", async () => {
		const how = async (search: string) =>
			(await play({ kind: "video" }, on("sams", { search }))).answer;
		const facts = { app: "Sam's YouTube", query: "Emma" };
		expect(await how("running")).toEqual(done("core.search.running", facts));
		expect(await how("nothing")).toEqual(refused("core.search.nothing", facts));
		expect(await how("unread")).toEqual(
			done("skyhold.choose", { app: "Sam's YouTube" }),
		);
		expect(await how("failed")).toEqual(
			refused("core.service.unreachable", { service: "Sam's YouTube" }),
		);
	});

	it("leaves music and books to others, for no app here plays those by voice", async () => {
		const nowhere = { status: "passed", outcome: "core.search.nowhere" };
		expect(await play({ kind: "music" })).toMatchObject({
			asked: [],
			answer: nowhere,
		});
		expect((await play({ kind: "video" }, undefined, APPS)).answer).toEqual(
			nowhere,
		);
		for (const code of ["unsupported-args", "which-app"])
			expect((await play({ app: "tunes" }, not(code))).answer, code).toEqual({
				status: "passed",
			});
	});
});

describe("choosing from what an app lists", () => {
	const results = [
		{ id: "mealie/1", name: "Leek pie" },
		{ id: `music/${"x".repeat(300)}`, name: "Arrival" },
	];
	const choose = async (item: string, result: VoiceResult) =>
		run("core.item.open", { item }, { [CHOOSE]: result }, { results });

	it("opens it, and says a recipe's name as a recipe's", async () => {
		expect(
			await choose("mealie/1", on("cookery", { name: "Leek pie" })),
		).toEqual({
			asked: [[CHOOSE, { item: "mealie/1" }]],
			answer: done("core.recipe.opened", { recipe: "Leek pie" }),
			late: undefined,
		});
		// Seneschal takes no more of an id than this.
		const { values } = (
			updates({ results })["lists.update"] as {
				lists: { item: { values: Array<{ value: string }> } };
			}
		).lists.item;
		const { value } = values[1]!;
		expect(value).toHaveLength(200);
		expect(await choose(value, on("tunes", { name: "Arrival" }))).toMatchObject(
			{
				asked: [[CHOOSE, { item: results[1]!.id }]],
				answer: done("core.item.opened", { item: "Arrival" }),
			},
		);
	});

	it("plays a video, and says so", async () => {
		const video = on("sams", { name: "Leek pie", playing: true });
		expect(await choose("mealie/1", video)).toMatchObject({
			answer: done("core.video.playing", { title: "Leek pie" }),
		});
	});

	it("says what became of it when it does not open", async () => {
		const gone = { status: "refused", outcome: "core.screen.gone" };
		const other = await choose("mealie/2", on("cookery"));
		expect(other).toMatchObject({ asked: [], answer: gone });
		const why = async (code: string, facts?: Record<string, string>) =>
			(await choose("mealie/1", not(code, facts))).answer;
		expect(await why("not-listed")).toEqual(gone);
		expect(await why("no-recipe")).toEqual(
			refused("core.recipe.unknown", { recipe: "Leek pie" }),
		);
		expect(await why("unavailable", { app: "cookery" })).toEqual(
			refused("core.service.unreachable", { service: "Cookery" }),
		);
	});
});
