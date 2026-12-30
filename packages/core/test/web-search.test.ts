import type {
	PluginDefinition,
	VoiceOpened,
	VoiceResult,
	WebWidgetDecl,
} from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	FOUND_LATE_MS,
	SLOW_PLAY_MS,
	SLOW_SEARCH_MS,
	START_MS,
	UNREAD_MS,
} from "../src";
import { inProcessLauncher } from "../src/plugins/in-process";
import { addPlugin, assistant, makeCore, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const SITE = "https://www.tube.example";
const SEARCH = {
	results: { path: "/results", param: "q" },
	item: { path: "/watch", param: "v" },
	itemPaths: ["/shorts/"],
	finds: "video",
} as const;
const TUBES: Record<string, string> = {
	sam: "Sam's Tube",
	alex: "Alex's Tube",
	kids: "Kids TV",
};
const tube = (person: string): WebWidgetDecl => ({
	key: "tube",
	name: TUBES[person]!,
	names: ["Tube"],
	startUrl: `${SITE}/`,
	scope: { kind: "locked", origins: [SITE] },
	media: true,
	resumeWindowMs: 86_400_000,
	position: { param: "t", paths: ["/watch"] },
	search: structuredClone(SEARCH) as never,
});
const site = (person: string) => (): PluginDefinition => ({
	pluginId: person,
	version: "1",
	provides: [],
	webWidgets: () => [tube(person)],
	start() {},
});
const appOf = (person: string) => `web-${person}-tube`;
const SAMS = appOf("sam");

const PUNCTURE = { url: `${SITE}/watch?v=p1&pp=x`, name: "Fix a puncture" };
const BRAKES = { url: `${SITE}/watch?v=b2`, name: "Brakes" };
const SHORT = { url: `${SITE}/shorts/s3`, name: "Quick tip" };
const VOICE = [
	"widget.open",
	"widget.close",
	"results.open",
	"media.pause",
	"media.stop",
	"media.mute",
];

async function setup({
	people = ["sam"],
	restricted = [] as string[],
	grants = VOICE,
} = {}) {
	const speaker = assistant();
	const logs: string[] = [];
	const core = makeCore({
		pluginLauncher: inProcessLauncher({
			...Object.fromEntries(people.map((id) => [id, site(id)])),
			assistant: speaker.definition,
		}),
		logSink: (e) => logs.push(JSON.stringify(e)),
	});
	for (const id of people) addPlugin(core, id, [], id, restricted.includes(id));
	addPlugin(core, "assistant", grants);
	await settle();

	const opened = (r: VoiceResult) =>
		r.status === "ok"
			? (r.value as { opened: VoiceOpened }).opened
			: r.status === "failed"
				? r.code
				: r.status;
	/** What someone asked for by voice comes to, once that is known. */
	const ask = async (commandId: string, args: object) => {
		const answer = speaker.ask(commandId, args).then(opened);
		await vi.advanceTimersByTimeAsync(0);
		return { answer };
	};
	const search = (words: string, more: object = {}) =>
		ask("widget.open", { configured: SAMS, search: words, ...more });
	const choose = (item: string) => ask("results.open", { item });

	/** The one app that is open, as the shell has it. */
	const view = () => {
		const open = core.widgets.openApps()[0]!;
		return core.state.get("widgets.web")[open.id]!;
	};
	const report = (patch: Parameters<typeof core.web.report>[1]) =>
		core.web.report(view().widgetId, patch);
	/** The page has a place on the screen. */
	const show = () =>
		core.invoke(
			"web.frame",
			{
				widgetId: view().widgetId,
				frame: { x: 0, y: 0, width: 9, height: 9, zoom: 1 },
			},
			ui,
		);
	/** The shell goes where it is told to, or a person to another page. */
	const arrive = async (url = view().url) => {
		report({ loading: true, url });
		await show();
		report({ loading: false });
	};
	const read = (...links: Array<{ url: string; name: string }>) =>
		core.web.read(
			view().widgetId,
			core.state.get("widgets.webStatus")[view().widgetId]!.url!,
			links,
		);
	const listed = async () => {
		await settle();
		return speaker.now()!.results;
	};
	return {
		core,
		speaker,
		logs,
		ask,
		search,
		choose,
		view,
		report,
		show,
		arrive,
		read,
		listed,
	};
}

/** Until an assistant has been told of a change. */
const settle = () => vi.advanceTimersByTimeAsync(200);
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("searching a web app's own site by voice (ADR-050)", () => {
	it("opens the site's page of what is found, and has the list that it shows", async () => {
		const { core, search, view, arrive, read, listed, logs } = await setup();
		const { answer } = await search(" bike & repairs ");
		expect(view()).toMatchObject({
			url: `${SITE}/results?q=bike+%26+repairs`,
			frame: null,
		});
		// Nothing is read before the page is there.
		expect(view().list).toBeUndefined();
		await arrive();
		expect(view().list).toEqual(SEARCH);
		read(
			{ url: PUNCTURE.url, name: "  Fix\n a   puncture " },
			// Not one of its items, or none that can be chosen.
			{ url: "https://elsewhere.example/watch?v=e1", name: "Elsewhere" },
			{ url: `${SITE}/watch/more?v=e2`, name: "Another page" },
			{ url: `${SITE}/watch?list=e3`, name: "A playlist" },
			{ url: `${SITE}/watch?v=${"e".repeat(101)}`, name: "No id" },
			{ url: "nowhere", name: "No address" },
			{ url: `${SITE}/watch?v=e5`, name: " \n " },
			{ url: "https://elsewhere.example/shorts/e6", name: "Elsewhere too" },
			{ url: `${SITE}/shorts/e7/more`, name: "No short" },
			{ url: `${SITE}/shorts/`, name: "All shorts" },
			BRAKES,
		);
		expect(await answer).toEqual({ app: SAMS, name: "bike & repairs" });
		expect(await listed()).toEqual([
			{ id: "p1", name: "Fix a puncture" },
			{ id: "b2", name: "Brakes" },
		]);
		// It follows the page: more of it, and then another one.
		read(BRAKES);
		expect(await listed()).toEqual([{ id: "b2", name: "Brakes" }]);
		await arrive(`${SITE}/results?q=tyres`);
		expect(await listed()).toEqual([]);
		read(PUNCTURE);
		expect(await listed()).toHaveLength(1);
		await core.invoke("widget.minimise", { widgetId: view().widgetId }, ui);
		expect(await listed()).toEqual([]);
		// What was searched for and what a page lists is nobody else's business.
		expect(logs.join()).not.toMatch(/repairs|puncture|p1/i);
		core.stop();
	});

	it("counts whatever a person would, also what is there twice, and follows its own link", async () => {
		const { core, search, choose, view, arrive, read, listed } = await setup();
		const mix = { url: `${SITE}/watch?v=p1&list=mix`, name: "A mix" };
		const again = async () => {
			await search("bikes");
			await arrive();
			read(SHORT, mix, PUNCTURE, BRAKES);
		};
		await again();
		expect(await listed()).toEqual([
			{ id: "s3", name: "Quick tip" },
			{ id: "p1", name: "A mix" },
			{ id: "p1/2", name: "Fix a puncture" },
			{ id: "b2", name: "Brakes" },
		]);
		for (const [item, url] of [
			// A short one is a video like any other, on the page for those.
			["s3", `${SITE}/watch?v=s3`],
			["p1", mix.url],
			["p1/2", PUNCTURE.url],
		] as const) {
			await again();
			expect(await (await choose(item)).answer).toMatchObject({
				playing: true,
			});
			expect(view().url).toBe(url);
			await arrive();
			expect(view().start, item).toBeGreaterThan(0);
		}
		core.stop();
	});

	it("starts over for each search, whatever the app had open", async () => {
		const { core, search, view, arrive, read } = await setup();
		const first = await search("bikes");
		await arrive();
		const { generation } = view();
		// The same words again, and the page that is still there tells nothing of them.
		const second = await search("bikes");
		expect(await first.answer).toMatchObject({ search: "running" });
		expect(view().generation).toBeGreaterThan(generation);
		read(BRAKES);
		expect(await Promise.race([second.answer, "waits"])).toBe("waits");
		await arrive();
		read(BRAKES);
		expect(await second.answer).toEqual({ app: SAMS, name: "bikes" });
		core.stop();
	});

	it("says that it goes on, that the page cannot be read, or that it is not there", async () => {
		const { core, search, view, arrive, report } = await setup();
		const how = async (meanwhile: () => Promise<unknown> | void) => {
			const { answer } = await search("bikes");
			await meanwhile();
			await wait(SLOW_SEARCH_MS);
			return ((await answer) as VoiceOpened).search;
		};
		expect(await how(() => {})).toBe("running");
		expect(await how(() => arrive())).toBe("unread");
		expect(
			await how(async () => {
				await wait(SLOW_SEARCH_MS - UNREAD_MS + 100);
				await arrive();
			}),
		).toBe("running");
		for (const problem of [{ failed: true }, { crashed: true }])
			expect(await how(() => report(problem))).toBe("failed");
		// Somebody was faster, by touch.
		expect(await how(() => arrive(BRAKES.url))).toBeUndefined();
		const { widgetId } = view();
		expect(await how(() => core.invoke("widget.close", { widgetId }, ui))).toBe(
			"running",
		);
		core.stop();
	});

	it("is read only while a voice assistant may use it, and the page is on the screen", async () => {
		const reads = async (grants?: string[]) => {
			const at = await setup({ grants: grants ?? [] });
			const { core, view, arrive } = at;
			await core.invoke("widget.open", { configured: SAMS }, ui);
			await arrive(`${SITE}/results?q=bikes`);
			return { ...at, now: () => view().list !== undefined };
		};
		for (const grants of [[], ["media.pause"]]) {
			const { core, now } = await reads(grants);
			expect(now(), String(grants)).toBe(false);
			core.stop();
		}
		const { core, now, arrive, view } = await reads(["results.open"]);
		expect(now()).toBe(true);
		for (const path of ["/", "/results", "/watch?v=p1"]) {
			await arrive(`${SITE}${path}`);
			expect(now(), path).toBe(false);
		}
		await arrive(`${SITE}/results?q=bikes`);
		// Behind an overlay, it has no place on the screen.
		const { widgetId } = view();
		await core.invoke("web.frame", { widgetId, frame: null }, ui);
		expect(now()).toBe(false);
		await arrive();
		expect(now()).toBe(true);
		void core.plugins.remove("assistant");
		await wait(3000);
		expect(now()).toBe(false);
		core.stop();
	});
});

describe("playing a video by voice (ADR-050)", () => {
	async function found(more?: Parameters<typeof setup>[0]) {
		const at = await setup(more);
		const { answer } = await at.search("bikes");
		await at.arrive();
		at.read(PUNCTURE, BRAKES);
		await answer;
		return at;
	}

	it("plays the one that someone chose, once the page shows it", async () => {
		const { core, choose, view, arrive, report, listed } = await found();
		const { answer } = await choose("b2");
		expect(await answer).toEqual({ app: SAMS, name: "Brakes", playing: true });
		expect(view().url).toBe(BRAKES.url);
		expect(view().start).toBeUndefined();
		// It is what plays from now on, by the name that they chose it by.
		const playing = () => core.state.get("media.web");
		expect(playing()).toMatchObject({ title: "Brakes", state: "playing" });
		await arrive();
		expect(view().start).toBeGreaterThan(0);
		// A page may call itself something else at first, such as by an advert.
		report({ title: "An advert", media: "paused" });
		expect(playing()).toMatchObject({ title: "Brakes", state: "playing" });
		report({ media: "playing", audible: true });
		expect(view().start).toBeUndefined();
		expect(playing()).toMatchObject({ title: "An advert", state: "playing" });
		// The list went with its page.
		expect(await listed()).toEqual([]);
		expect(await (await choose("p1")).answer).toBe("not-listed");
		core.stop();
	});

	it("plays the first that a search finds, and tells which", async () => {
		const { core, search, view, arrive, read, report } = await setup();
		const { answer } = await search("punctures", { play: true });
		await arrive();
		read();
		expect(await Promise.race([answer, "waits"])).toBe("waits");
		read(PUNCTURE, BRAKES);
		expect(await answer).toEqual({
			app: SAMS,
			name: "Fix a puncture",
			playing: true,
		});
		expect(view().url).toBe(PUNCTURE.url);
		await arrive();
		expect(view().start).toBeGreaterThan(0);
		report({ media: "playing" });
		// Another list is only looked at.
		await arrive(`${SITE}/results?q=tyres`);
		read(BRAKES);
		expect(view().start).toBeUndefined();
		core.stop();
	});

	it("plays a short one only when there is nothing else by then", async () => {
		for (const [more, plays] of [
			[[SHORT, BRAKES], BRAKES],
			[[SHORT], SHORT],
		] as const) {
			const { core, search, view, arrive, read } = await setup();
			const { answer } = await search("brakes", { play: true });
			await arrive();
			read(SHORT);
			expect(await Promise.race([answer, "waits"])).toBe("waits");
			read(...more);
			await wait(SLOW_PLAY_MS);
			expect(await answer).toEqual({
				app: SAMS,
				name: plays.name,
				playing: true,
			});
			expect(view().url).toMatch(/\/watch\?v=/);
			core.stop();
		}
	});

	it("still plays what is found after an answer was due, for a while", async () => {
		for (const [after, plays] of [
			[FOUND_LATE_MS - SLOW_PLAY_MS - 100, true],
			[FOUND_LATE_MS - SLOW_PLAY_MS + 100, false],
		] as const) {
			const { core, search, view, arrive, read } = await setup();
			const { answer } = await search("punctures", { play: true });
			await wait(SLOW_PLAY_MS);
			expect(await answer).toEqual({
				app: SAMS,
				name: "punctures",
				search: "running",
			});
			await wait(after);
			await arrive();
			read(PUNCTURE);
			expect(view().url === PUNCTURE.url, String(after)).toBe(plays);
			core.stop();
		}
	});

	it.each([
		["it is paused", "media.pause"],
		["it is stopped", "media.stop"],
	])("no longer starts it when %s", async (_, commandId) => {
		const { core, choose, view, arrive, speaker } = await found();
		await (
			await choose("b2")
		).answer;
		await arrive();
		expect(await speaker.say(commandId)).toBe("ok");
		expect(view().start).toBeUndefined();
		core.stop();
	});

	it("no longer starts it for the doorbell, for another video, or when it never plays", async () => {
		const { core, choose, view, arrive, read } = await found();
		const starting = async () => {
			await arrive(`${SITE}/results?q=bikes`);
			read(PUNCTURE, BRAKES);
			await (
				await choose("b2")
			).answer;
			await arrive();
			expect(view().start).toBeGreaterThan(0);
		};
		await starting();
		await core.invoke(
			"notify.raise",
			{ urgency: "interrupt", title: "Door", key: "door" },
			ui,
		);
		expect(view()).toMatchObject({ control: { action: "pause" } });
		expect(view().start).toBeUndefined();
		// It is what goes on afterwards.
		await core.invoke("notify.dismiss", { key: "door" }, ui);
		expect(view()).toMatchObject({ control: { action: "play" } });

		await starting();
		await arrive(PUNCTURE.url);
		expect(view().start).toBeUndefined();
		await starting();
		await wait(START_MS);
		expect(view().start).toBeUndefined();
		expect(core.state.get("media.web")).toBeNull();
		await starting();
		const { widgetId } = view();
		await core.invoke("widget.close", { widgetId }, ui);
		expect(core.state.get("widgets.web")).toEqual({});
		core.stop();
	});

	it("ends a mute of the hub's, for someone wants to hear what they ask for", async () => {
		const { core, choose, view, arrive, report, read, speaker } = await found();
		await arrive(PUNCTURE.url);
		report({ audible: true, media: "playing" });
		expect(await speaker.say("media.mute", { muted: true })).toBe("ok");
		expect(view().muted).toBe(true);
		await arrive(`${SITE}/results?q=bikes`);
		read(BRAKES);
		await (
			await choose("b2")
		).answer;
		expect(view().muted).toBeUndefined();
		core.stop();
	});
});

describe("whose web app a request by voice is for", () => {
	const people = Object.keys(TUBES);
	const all = { among: people.map(appOf) };

	it("tells what each finds and plays, and lets several have one name", async () => {
		const { core, speaker } = await setup({ people });
		const app = { search: true, finds: ["video"], plays: true };
		const web = () =>
			speaker.now()!.apps!.filter(({ id }) => id.startsWith("web-"));
		expect(web()).toEqual(
			people.map((id) => ({
				...app,
				id: appOf(id),
				type: appOf(id),
				names: [TUBES[id], "Tube"],
			})),
		);
		// One that is called so on the screen has the name to itself.
		core.settings.update({
			widgets: [{ id: appOf("alex"), type: appOf("alex"), name: "Tube" }],
		});
		await settle();
		expect(web().map(({ names }) => names)).toEqual([
			["Sam's Tube"],
			["Tube", "Alex's Tube"],
			["Kids TV"],
		]);
		core.stop();
	});

	it("opens and searches the one last used, and says which that is", async () => {
		const { core, speaker, view } = await setup({ people });
		const open = async (more: object = {}) => {
			await wait(5);
			const asked = speaker.ask("widget.open", { ...all, ...more });
			await wait(SLOW_SEARCH_MS);
			return (await asked) as { value: { configured: string } };
		};
		await core.invoke("widget.open", { configured: appOf("alex") }, ui);
		await wait(5);
		await core.invoke("widget.open", { configured: "draw" }, ui);
		expect(await open()).toMatchObject({
			value: { configured: appOf("alex") },
		});
		expect(await open({ search: "bikes" })).toMatchObject({
			value: {
				configured: appOf("alex"),
				opened: { app: appOf("alex"), search: "running" },
			},
		});
		expect(view().url).toBe(`${SITE}/results?q=bikes`);
		// Also once it is closed: whoever wants it again says the same.
		expect(await speaker.say("widget.close", all)).toBe("ok");
		expect(await open()).toMatchObject({
			value: { configured: appOf("alex") },
		});
		core.stop();
	});

	it("leaves out a children's one, unless it is open or alone", async () => {
		const { core, speaker } = await setup({ people, restricted: ["kids"] });
		const which = async (args: object = all) => {
			await wait(5);
			const r = await speaker.ask("widget.open", args);
			return (
				r.status === "ok" && (r.value as { configured: string }).configured
			);
		};
		const kids = appOf("kids");
		await core.invoke("widget.open", { configured: kids }, ui);
		expect(await which()).toBe(kids);
		const [open] = core.widgets.openApps();
		await core.invoke("widget.minimise", { widgetId: open!.id }, ui);
		expect(await which()).toBe(SAMS);
		expect(await which({ among: [kids] })).toBe(kids);
		core.stop();
	});

	it("plays only what was asked for by voice", async () => {
		const { core } = await setup();
		for (const play of [true, false])
			expect(
				(
					await core.invoke(
						"widget.open",
						{ configured: SAMS, search: "bikes", play },
						ui,
					)
				).status,
			).not.toBe("ok");
		expect(core.widgets.openApps()).toEqual([]);
		core.stop();
	});
});
