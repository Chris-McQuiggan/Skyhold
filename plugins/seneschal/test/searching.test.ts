import type { VoiceApp, VoiceResult, VoiceState } from "@skyhold/sdk";
import { describe, expect, it } from "vitest";
import { APPS, not, offered, ok, run, updates } from "./ask";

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
	) =>
		run("core.search", { query: "Emma", ...args }, { [OPEN]: result }, state);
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
		expect(await place("music")).toEqual({ type: "music", search: "Emma" });
		expect(await place("book")).toEqual({ type: "listen", search: "Emma" });
		expect(await place("podcast")).toEqual({ type: "listen", search: "Emma" });
		// A music library has books too.
		expect(await place("book", only("music", "recipes"))).toMatchObject({
			type: "music",
		});
		// Nothing here has them: someone else may.
		const nowhere = { status: "passed", outcome: "core.search.nowhere" };
		expect(await place("video")).toEqual(nowhere);
		expect(await place("music", only("listen"))).toEqual(nowhere);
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
		const more = { apps: [listen, kids, ...APPS] };
		expect((await search({ kind: "book" }, undefined, more)).late).toEqual(
			done("core.search.running", facts),
		);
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
		expect(ids(APPS)).toContain("core.search");
		expect(ids(APPS.slice(0, 2))).not.toContain("core.search");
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
