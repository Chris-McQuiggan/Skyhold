import type { PluginDefinition } from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inProcessLauncher } from "../src/plugins/in-process";
import { makeCore, mqtt, ui } from "./helpers";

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
				"media.item": (p) => {
					const { id } = p as { id: string };
					return {
						item: { ...track(id), kind: id === "album" ? "album" : "track" },
						children: [],
					};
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
	const core = makeCore({
		pluginLauncher: inProcessLauncher(plugins, { media: true }),
	});
	for (const id of Object.keys(plugins))
		core.plugins.add({
			instanceId: id,
			pluginId: id,
			entry: "in-process",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: `/tmp/${id}`,
		});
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
	return { core, run, start, playing, muted, session, report, shell };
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
