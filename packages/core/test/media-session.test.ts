import {
	MEDIA_KINDS,
	PLAYING_KINDS,
	type PluginDefinition,
} from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inProcessLauncher } from "../src/plugins/in-process";
import { addPlugin, assistant, makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const SOURCES = ["hub", "video", "cast", "web"] as const;
type Source = (typeof SOURCES)[number];
/** Every two of them, in both orders. */
const PAIRS = SOURCES.flatMap((first) =>
	SOURCES.filter((s) => s !== first).map((then) => [first, then] as const),
);
const tick = () => vi.advanceTimersByTimeAsync(10);
const updatedAt = "2026-11-26T18:00:00Z";

/** One plugin for each source: the hub player's library, videos, a cast target and a web app. */
const plugins: Record<string, () => PluginDefinition> = {
	lib: () => {
		const track = (id: string) => ({
			id,
			kind: "track" as const,
			name: id,
			playable: true,
		});
		return {
			pluginId: "lib",
			version: "1",
			provides: ["media.library"],
			start: (ctx) =>
				ctx.publish("media.library", {
					version: 1,
					categories: ["album"],
					features: { searchSources: false },
					updatedAt,
				}),
			queries: {
				// An item called after a kind is of that kind; the rest are tracks.
				"media.item": (p) => {
					const { id } = p as { id: string };
					const kind = MEDIA_KINDS.find((k) => k === id) ?? "track";
					return { item: { ...track(id), kind }, children: [] };
				},
				"media.tracks": () => ({ items: ["t1", "t2"].map(track) }),
				"media.playback": (p) => ({
					ref: (p as { id: string }).id,
					seek: "range",
					durationSec: 1800,
				}),
			},
		};
	},
	tv: () => ({
		pluginId: "tv",
		version: "1",
		provides: ["video.library"],
		start: (ctx) =>
			ctx.publish("video.library", {
				version: 1,
				libraries: [{ id: "films", name: "Films", kind: "films" }],
				presentation: "standard",
				features: { search: true, record: false },
				access: { allowed: true },
				updatedAt,
			}),
		queries: {
			"video.item": (p) => ({
				item: {
					id: (p as { id: string }).id,
					kind: "film",
					name: "Film",
					playable: true,
				},
				children: [],
			}),
			"video.playback": (p) => ({
				ref: (p as { id: string }).id,
				seek: "range",
				durationSec: 3600,
				audioTracks: [],
				textTracks: [],
			}),
		},
	}),
	dlna: () => ({
		pluginId: "dlna",
		version: "1",
		provides: [],
		kinds: ["cast-target"],
		start() {},
	}),
	site: () => ({
		pluginId: "site",
		version: "1",
		provides: [],
		webWidgets: () => [
			{
				key: "tube",
				name: "Tube",
				startUrl: "https://tube.example.lan/",
				scope: { kind: "domain", host: "tube.example.lan" },
				media: true,
			},
		],
		start() {},
	}),
};

async function setup() {
	const speaker = assistant();
	const core = makeCore({
		pluginLauncher: inProcessLauncher(
			{ ...plugins, assistant: speaker.definition },
			{ media: true },
		),
	});
	for (const id of Object.keys(plugins)) addPlugin(core, id);
	addPlugin(
		core,
		"assistant",
		["play", "pause", "stop", "next", "previous", "mute"]
			.map((action) => `media.${action}`)
			.concat("audio.volume"),
	);
	await tick();
	// The shell does what it is asked to in a page, and says so. `late`: that the page is silent
	// is not known to it at once.
	const shell = { late: false };
	let done = 0;
	core.state.subscribe("widgets.web", () => {
		for (const [id, view] of Object.entries(core.state.get("widgets.web"))) {
			const c = view.control;
			if (!c || c.seq <= done) continue;
			done = c.seq;
			const audible = c.action !== "pause";
			void Promise.resolve().then(() =>
				core.web.report(id, {
					media: audible ? "playing" : "paused",
					...(shell.late ? {} : { audible }),
				}),
			);
		}
	});
	/** "ok", or why not. */
	const run = async (
		commandId: string,
		args: object = {},
		ctx: typeof ui | typeof mqtt = ui,
	) => {
		const r = await core.invoke(commandId, args, ctx);
		await tick();
		return r.status === "ok" ? "ok" : r.status === "failed" ? r.code : r.status;
	};
	const open = async (args: object) => {
		const r = await core.invoke<{ widgetId: string }>("widget.open", args, ui);
		if (r.status !== "ok") throw new Error("not opened");
		return r.value.widgetId;
	};
	const watch = await open({ type: "watch", target: { zone: "adult" } });
	const page = await open({
		configured: "web-site-tube",
		target: { zone: "shared" },
	});
	const begin: Record<Source, () => Promise<unknown>> = {
		hub: () => run("media.enqueue", { player: "hub", item: "lib/album" }),
		video: () =>
			run("video.play", { widgetId: watch, id: "tv/film", title: "Film" }),
		cast: async () => {
			core.cast.receive("dlna", "cast.load", {
				ref: "c1",
				mediaClass: "audio",
				title: "Radio",
				sender: "Phone",
			});
			core.cast.transport("play", undefined, "sender");
		},
		web: async () =>
			core.web.report(page, {
				audible: true,
				media: "playing",
				title: "Clip",
			}),
	};
	const start = async (source: Source) => {
		await begin[source]();
		await tick();
	};
	const plays: Record<Source, () => boolean> = {
		hub: () => core.hubPlayer.playing(),
		video: () => core.video.playing(),
		cast: () => core.cast.playing(),
		web: () => core.web.engagedNow(),
	};
	const playing = () => SOURCES.filter((s) => plays[s]());
	const silent: Record<Source, () => boolean | undefined> = {
		hub: () => core.state.get("media.hubPlayer").muted,
		video: () => core.state.get("media.video")?.muted,
		cast: () => core.state.get("media.cast")?.muted,
		web: () => core.state.get("widgets.web")[page]?.muted,
	};
	const muted = () => SOURCES.filter((s) => silent[s]());
	const session = () => core.state.get("media.session");
	const report = (event: string) =>
		run("video.report", {
			generation: core.state.get("media.video")!.generation,
			event,
			positionSec: 3600,
		});
	/** What the assistant knows of what plays here. */
	const told = async () => {
		await vi.advanceTimersByTimeAsync(200);
		return speaker.now()!.media;
	};
	/** Play something of a kind on the hub player. */
	const listen = async (kind: string) => {
		await run("media.enqueue", { player: "hub", item: `lib/${kind}` });
	};
	return {
		core,
		run,
		start,
		listen,
		playing,
		muted,
		session,
		report,
		shell,
		say: async (commandId: string, args: object = {}) => {
			const said = await speaker.say(commandId, args);
			await tick();
			return said;
		},
		told,
	};
}

describe("the source that commands without a player reach (ADR-021, ADR-022)", () => {
	it.each(PAIRS)(
		"with the %s paused, is the %s that plays, and the one to play on",
		async (paused, now) => {
			const { run, start, playing, session } = await setup();
			await start(paused);
			await start(now);
			expect(playing()).toEqual([now]);
			expect(session()).toMatchObject({ active: true, source: now });
			expect(await run("media.pause", {}, mqtt)).toBe("ok");
			expect(playing()).toEqual([]);
			expect(await run("media.play", {}, mqtt)).toBe("ok");
			expect(playing()).toEqual([now]);
		},
	);

	it("is the last one that played, however often they take turns", async () => {
		const { run, start, playing } = await setup();
		await start("hub");
		await start("video");
		await run("media.pause");
		await run("media.play", { player: "hub" });
		await run("media.pause");
		await run("media.play");
		expect(playing()).toEqual(["hub"]);
	});

	it.each(["ended", "error"])(
		"is a film still on screen after it %s, to close it",
		async (event) => {
			const { core, run, start, report, session } = await setup();
			await start("hub");
			await start("video");
			await report(event);
			// The film is over: the book could play on.
			expect(session()).toMatchObject({ active: true, source: "hub" });
			expect(await run("media.stop")).toBe("ok");
			expect(core.state.get("media.video")).toMatchObject({ state: "stopped" });
			expect(core.hubPlayer.active()).toBe(true);
			expect(await run("media.play")).toBe("ok");
			expect(core.hubPlayer.playing()).toBe(true);
		},
	);

	it.each(["hub", "video", "cast"] as const)(
		"is the %s from the moment it starts, though the page it paused is still heard",
		async (source) => {
			const { run, start, muted, session, shell } = await setup();
			await start("web");
			shell.late = true;
			await start(source);
			expect(session()).toMatchObject({ source });
			await run("media.mute", { muted: true });
			expect(muted()).toEqual([source]);
		},
	);

	it("is none before anything has played", async () => {
		const { run, session } = await setup();
		expect(session()).toEqual({ active: false });
		for (const action of ["play", "pause", "stop", "next", "previous"])
			expect(await run(`media.${action}`)).toBe("nothing-playing");
		expect(await run("media.mute", { muted: true })).toBe("nothing-playing");
		expect(await run("media.mute", { muted: false })).toBe("ok");
	});
});

describe("carrying on with something by its kind", () => {
	it.each([
		["track", "music"],
		["album", "music"],
		["playlist", "music"],
		["audiobook", "book"],
		["podcast", "podcast"],
		["episode", "podcast"],
	] as const)(
		"finds a paused %s as %s, however long ago it was paused",
		async (item, kind) => {
			const { core, run, listen, playing, say } = await setup();
			await listen(item);
			await run("media.pause");
			// Past `remoteResumeMin`, but not yet cleared from Now playing.
			await vi.advanceTimersByTimeAsync(110 * 60_000);
			expect(await run("media.play", {}, mqtt)).toBe("nothing-playing");
			for (const other of PLAYING_KINDS.filter((k) => k !== kind))
				expect(await say("media.play", { kind: other })).toBe(
					"nothing-playing",
				);
			expect(playing()).toEqual([]);
			expect(await say("media.play", { kind })).toBe("ok");
			expect(playing()).toEqual(["hub"]);
			core.stop();
		},
	);

	it.each([
		["video", "video"],
		["cast", "music"],
		["web", "video"],
	] as const)(
		"finds the paused %s as %s, not what was paused last",
		async (source, kind) => {
			const { run, start, listen, playing, say } = await setup();
			await start(source);
			await run("media.pause");
			await listen("audiobook");
			await run("media.pause");
			expect(await say("media.play", { kind })).toBe("ok");
			expect(playing()).toEqual([source]);
			expect(await say("media.play", { kind: "book" })).toBe("ok");
			expect(playing()).toEqual(["hub"]);
		},
	);

	it("is music on a page that plays without a picture", async () => {
		const { core, run, start, say, playing } = await setup();
		await start("web");
		const page = Object.keys(core.state.get("widgets.web"))[0]!;
		core.web.report(page, { video: false });
		await run("media.pause");
		expect(await say("media.play", { kind: "video" })).toBe("nothing-playing");
		expect(await say("media.play", { kind: "music" })).toBe("ok");
		expect(playing()).toEqual(["web"]);
	});

	it("changes nothing for one that plays already", async () => {
		const { core, listen, say } = await setup();
		await listen("audiobook");
		const before = core.state.get("media.hubPlayer");
		expect(await say("media.play", { kind: "book" })).toBe("ok");
		expect(core.state.get("media.hubPlayer")).toBe(before);
	});

	it("leaves out what was cleared from Now playing", async () => {
		const { run, start, say } = await setup();
		await start("cast");
		await run("media.pause");
		await run("media.clear", { source: "cast" });
		expect(await say("media.play", { kind: "music" })).toBe("nothing-playing");
	});

	it("is not for MQTT, nor for a speaker", async () => {
		const { run, listen } = await setup();
		await listen("audiobook");
		await run("media.pause");
		expect(await run("media.play", { kind: "book" }, mqtt)).toBe(
			"invalid-args",
		);
		expect(await run("media.play", { kind: "book", player: "hub" })).toBe(
			"invalid-args",
		);
		expect(await run("media.play", { kind: "books" })).toBe("rejected");
	});
});

describe("what plays, by voice (ADR-047)", () => {
	it.each(SOURCES)(
		"tells an assistant whether the %s plays, can go on, and is muted",
		async (source) => {
			const { run, start, told } = await setup();
			const nothing = { playing: false, paused: false, muted: false };
			expect(await told()).toEqual(nothing);
			await start(source);
			expect(await told()).toEqual({ ...nothing, playing: true });
			await run("media.mute", { muted: true });
			expect(await told()).toEqual({ ...nothing, playing: true, muted: true });
			await run("media.pause");
			expect(await told()).toEqual({ ...nothing, paused: true, muted: true });
			await run("media.stop");
			expect(await told()).toMatchObject({ playing: false, muted: false });
		},
	);

	it("says that something can go on while something else plays", async () => {
		const { run, start, listen, told } = await setup();
		await listen("audiobook");
		await start("video");
		expect(await told()).toMatchObject({ playing: true, paused: true });
		await run("media.clear", { source: "hub" });
		expect(await told()).toMatchObject({ playing: true, paused: false });
	});

	it("reaches what plays here, and never a speaker elsewhere", async () => {
		const { start, playing, say } = await setup();
		for (const action of ["play", "pause", "stop", "next", "previous"])
			expect(await say(`media.${action}`)).toBe("nothing-playing");
		await start("hub");
		expect(await say("media.next")).toBe("ok");
		expect(await say("media.next")).toBe("no-next");
		expect(playing()).toEqual(["hub"]);
		expect(await say("media.previous")).toBe("ok");
		expect(await say("media.pause", { player: "lib/kitchen" })).toBe(
			"not-allowed",
		);
		expect(await say("media.pause")).toBe("ok");
		expect(playing()).toEqual([]);
	});

	it("sets the Media volume, up and down from where it is, while something plays here", async () => {
		const { core, run, start, muted, say } = await setup();
		const volume = (args: object) =>
			say("audio.volume", { category: "media", ...args });
		const level = () => core.audioOutput.mediaVolume();
		expect(await volume({ level: 40 })).toBe("nothing-playing");
		expect(await volume({ step: -10 })).toBe("nothing-playing");
		expect(level()).toBe(100);
		await start("hub");
		expect(await volume({ level: 40 })).toBe("ok");
		expect(level()).toBe(40);
		await run("media.mute", { muted: true });
		expect(await volume({ step: 25 })).toBe("ok");
		expect(level()).toBe(65);
		expect(muted()).toEqual([]);
		await volume({ step: -90 });
		expect(level()).toBe(0);
		await volume({ step: 100 });
		await volume({ step: 100 });
		expect(level()).toBe(100);
		for (const category of ["master", "alarms", "notifications"])
			expect(await volume({ level: 5, category })).toBe("not-allowed");
		await run("media.pause");
		expect(await volume({ level: 5 })).toBe("nothing-playing");
	});
});

describe("muting what plays (media.mute)", () => {
	it.each(SOURCES)(
		"turns the sound of the %s off and on, and leaves it playing",
		async (source) => {
			const { run, start, playing, muted } = await setup();
			await start(source);
			expect(await run("media.mute", { muted: true })).toBe("ok");
			expect(muted()).toEqual([source]);
			expect(playing()).toEqual([source]);
			await run("media.pause");
			await run("media.play");
			expect(muted()).toEqual([source]);
			expect(await run("media.mute", { muted: false })).toBe("ok");
			expect(muted()).toEqual([]);
		},
	);

	it.each(PAIRS)(
		"with the %s muted, lets the %s be heard, and the first one after it",
		async (first, then) => {
			const { run, start, playing, muted } = await setup();
			await start(first);
			await run("media.mute", { muted: true });
			await start(then);
			expect(playing()).toEqual([then]);
			expect(muted()).toEqual([]);
		},
	);

	it.each(SOURCES)("ends when the %s is stopped", async (source) => {
		const { run, start, muted } = await setup();
		await start(source);
		await run("media.mute", { muted: true });
		await run("media.stop");
		expect(muted()).toEqual([]);
	});

	it.each(SOURCES)(
		"ends when the Media volume is set while the %s plays, even to what it was",
		async (source) => {
			const { core, run, start, muted } = await setup();
			const level = core.audioOutput.mediaVolume();
			await start(source);
			for (const ctx of [ui, mqtt]) {
				await run("media.mute", { muted: true });
				// Not what is muted.
				await run("audio.volume", { category: "timers", level: 40 });
				expect(muted()).toEqual([source]);
				expect(
					await run("audio.volume", { category: "media", level }, ctx),
				).toBe("ok");
				expect(muted()).toEqual([]);
			}
		},
	);

	it("is for the panel, not for MQTT", async () => {
		const { run, start } = await setup();
		await start("hub");
		expect(await run("media.mute", { muted: true }, mqtt)).toBe("rejected");
	});
});
