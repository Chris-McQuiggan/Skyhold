import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeState, mountApp, settle } from "./helpers";

afterEach(() => {
	vi.restoreAllMocks();
	document.body.innerHTML = "";
});

type Source = "web" | "video" | "cast" | "hub";
type Place = "element" | "dock";
const PLACES: Place[] = ["element", "dock"];

/** What the core would say of each source while it plays. */
const PLAYING: Record<Source, { path: string; value: object }> = {
	web: {
		path: "media.web",
		value: {
			widgetId: "w1",
			configured: "tube",
			name: "Tube",
			icon: "tv",
			title: "Clip",
			state: "playing",
			background: true,
		},
	},
	video: {
		path: "media.video",
		value: {
			widgetId: "w2",
			id: "tv/film",
			title: "Film",
			live: false,
			generation: 1,
			src: null,
			state: "playing",
			desired: "playing",
			positionSec: 0,
			measuredAt: 0,
			muted: false,
		},
	},
	cast: {
		path: "media.cast",
		value: {
			instanceId: "dlna",
			generation: 1,
			mediaClass: "audio",
			title: "Radio",
			sender: "Phone",
			desired: "playing",
			reported: { state: "playing", positionSec: 0 },
			muted: false,
			hasNext: false,
		},
	},
	hub: {
		path: "media.hubPlayer",
		value: {
			queue: [{ id: "lib/t1", title: "Song", spoken: false, rate: 1 }],
			index: 0,
			state: "playing",
			desired: "playing",
			positionSec: 0,
			measuredAt: 0,
			muted: false,
			repeat: "off",
			src: null,
		},
	},
};
const PAUSED = { state: "paused", desired: "paused" };
/** The command that a source's own buttons send, and what else they say. */
const OWN: Record<Source, (action: string) => [string, object]> = {
	web: (action) => ["web.media", { widgetId: "w1", action }],
	video: (action) => ["video.media", { widgetId: "w2", action }],
	cast: (action) => ["cast.media", { action }],
	hub: (action) => [`media.${action}`, { player: "hub" }],
};

/**
 * The panel with these sources, the first of them the hub's session, and what its buttons send.
 * The dock shows them once an app covers the element.
 */
async function panel(
	place: Place,
	sources: Array<[Source, object?]>,
	more: Record<string, unknown> = {},
) {
	const { wrapper, core } = await mountApp();
	const say = async (source: Source, extra: object = {}) => {
		const { path, value } = PLAYING[source];
		fakeState(core, path, { ...value, ...extra });
		await settle();
	};
	for (const [source, extra] of sources) await say(source, extra);
	for (const [path, value] of Object.entries(more))
		fakeState(core, path, value);
	fakeState(core, "media.session", {
		active: true,
		source: sources[0]![0],
		title: null,
	});
	if (place === "dock")
		await core.invoke(
			"widget.open",
			{ type: "recipes", target: { zone: "shared" } },
			{ channel: "ui", source: "ui" },
		);
	await settle();
	const sent: unknown[] = [];
	vi.spyOn(core.commands, "invoke").mockImplementation(async (id, args) => {
		if (/^(media|audio)\.|\.media$/.test(id)) sent.push([id, args]);
		return { status: "ok", value: undefined as never };
	});
	const root = () =>
		wrapper.get(place === "dock" ? '[data-dock="now-playing"]' : ".np-host");
	const button = (label: string) =>
		root().find(`button[aria-label="${label}"]`);
	/** Press a button, and say what that sent. */
	const press = async (label: string) => {
		await button(label).trigger("click");
		await settle();
		return sent.splice(0);
	};
	return { core, root, button, press, say };
}

describe("which source the panel shows, and its buttons reach", () => {
	const covered: Array<[Place, Source, Source]> = [
		["element", "hub", "video"],
		["element", "cast", "video"],
		["element", "hub", "cast"],
		["element", "web", "hub"],
		["element", "video", "hub"],
		["element", "video", "cast"],
		["dock", "hub", "cast"],
		["dock", "cast", "hub"],
		["dock", "web", "cast"],
	];
	it.each(covered)(
		"in the %s, the %s that plays rather than the %s paused before it",
		async (place, source, paused) => {
			const { root, press, core } = await panel(place, [
				[source],
				[paused, PAUSED],
			]);
			const { title } = PLAYING[source].value as { title?: string };
			expect(root().text()).toContain(title ?? "Song");
			expect(await press("Pause")).toEqual([OWN[source]("pause")]);
			core.stop();
		},
	);

	it.each(PLACES)(
		"keeps what was paused last, with nothing playing (%s)",
		async (place) => {
			const { root, press, core } = await panel(place, [
				["hub", PAUSED],
				["cast", PAUSED],
			]);
			expect(root().text()).toContain("Song");
			expect(await press("Play")).toEqual([OWN.hub("play")]);
			core.stop();
		},
	);
});

describe("skipping from the panel", () => {
	it.each(PLACES)("a page, where it can be skipped (%s)", async (place) => {
		const { button, press, say, core } = await panel(place, [["web"]]);
		expect(button("Next").exists()).toBe(false);
		await say("web", { next: true });
		expect(button("Previous").exists()).toBe(false);
		expect(await press("Next")).toEqual([OWN.web("next")]);
		await say("web", { next: true, previous: true });
		expect(await press("Previous")).toEqual([OWN.web("previous")]);
		core.stop();
	});

	it("a video, where something is beside it", async () => {
		const { button, press, say, core } = await panel("element", [["video"]]);
		expect(button("Next").exists()).toBe(false);
		expect(button("Previous").exists()).toBe(false);
		await say("video", { next: { title: "B" }, previous: { title: "A" } });
		expect(await press("Next")).toEqual([OWN.video("next")]);
		expect(await press("Previous")).toEqual([OWN.video("previous")]);
		core.stop();
	});

	it.each(PLACES)(
		"a cast, on to what its sender queued (%s)",
		async (place) => {
			const { button, press, say, core } = await panel(place, [["cast"]]);
			// Its sender keeps its queue to itself, so it is skipped there.
			expect(button("Next").exists()).toBe(false);
			await say("cast", { hasNext: true });
			expect(button("Previous").exists()).toBe(false);
			expect(await press("Next")).toEqual([OWN.cast("next")]);
			core.stop();
		},
	);

	it.each(PLACES)(
		"a cast from a speaker service's queue, in that queue (%s)",
		async (place) => {
			const { button, press, core } = await panel(place, [["cast"]], {
				"media.castSource": { player: "ma/hub", next: true, previous: true },
			});
			expect(await press("Next")).toEqual([
				["media.next", { player: "ma/hub" }],
			]);
			expect(await press("Previous")).toEqual([
				["media.previous", { player: "ma/hub" }],
			]);
			// The hub's own sound, not every speaker's.
			expect(await press("Pause")).toEqual([OWN.cast("pause")]);
			fakeState(core, "media.castSource", {
				player: "ma/hub",
				next: false,
				previous: true,
			});
			await settle();
			expect(button("Next").exists()).toBe(false);
			core.stop();
		},
	);
});

describe("muting from the panel", () => {
	const shown: Array<[Place, Source]> = [
		["element", "web"],
		["element", "video"],
		["element", "cast"],
		["element", "hub"],
		["dock", "web"],
		["dock", "cast"],
		["dock", "hub"],
	];
	it.each(shown)(
		"in the %s, beside the volume of the %s, and one touch turns the sound on",
		async (place, source) => {
			const { button, press, say, core } = await panel(place, [[source]]);
			expect(await press("Media")).toEqual([]);
			expect(await press("Mute")).toEqual([["media.mute", { muted: true }]]);
			// Done: the slider goes, and the button says that it is muted.
			await say(source, { muted: true });
			expect(button("Media").exists()).toBe(false);
			expect(button("Mute").exists()).toBe(false);
			expect(await press("Turn the sound on")).toEqual([
				["media.mute", { muted: false }],
			]);
			await say(source);
			expect(button("Media").exists()).toBe(true);
			// Paused, there is nothing to mute.
			await say(source, PAUSED);
			await press("Media");
			expect(button("Mute").exists()).toBe(false);
			core.stop();
		},
	);

	it("shows no mute for a cast that its sender stopped", async () => {
		const { button, core } = await panel("element", [
			["hub"],
			["cast", { desired: "stopped", muted: true }],
		]);
		expect(button("Turn the sound on").exists()).toBe(false);
		expect(button("Media").exists()).toBe(true);
		core.stop();
	});
});
