import type {
	PluginDefinition,
	PluginContext,
	CastLoad,
	CastStatus,
} from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inProcessLauncher } from "../src/plugins/in-process";
import { CAST_ASK_MS, CAST_WHERE_MS } from "../src/services/cast";
import { makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

function castTarget(kinds: string[] = ["cast-target"]) {
	let ctx: PluginContext | null = null;
	const statuses: CastStatus[] = [];
	const def: PluginDefinition = {
		pluginId: "dlna",
		version: "1",
		provides: [],
		kinds,
		start(c) {
			ctx = c;
			c.cast.onStatus((s) => statuses.push(s));
		},
	};
	return { def, statuses, ctx: () => ctx! };
}

async function setup(kinds?: string[]) {
	const t = castTarget(kinds);
	const core = makeCore({
		pluginLauncher: inProcessLauncher({ dlna: () => t.def }),
	});
	core.plugins.add({
		instanceId: "dlna",
		pluginId: "dlna",
		entry: "in-process",
		settings: {},
		credentials: {},
		grants: [],
		dataDir: "/tmp/dlna",
	});
	await vi.advanceTimersByTimeAsync(10);
	const cast = () => core.state.get("media.cast");
	return { core, ...t, cast };
}

describe("cast session (DLNA plugin, design 4.6)", () => {
	it("plays audio in the background and keeps the sender in step", async () => {
		const { core, ctx, statuses, cast } = await setup();
		ctx().cast.load({
			ref: "m1",
			mediaClass: "audio",
			title: "Song",
			sender: "Phone",
		});
		ctx().cast.transport({ action: "play" });
		await vi.advanceTimersByTimeAsync(10);
		expect(cast()).toMatchObject({
			mediaClass: "audio",
			title: "Song",
			url: expect.stringMatching(/_media\/dlna\/m1$/),
			desired: "playing",
		});
		expect(cast()!.widgetId).toBeUndefined();
		expect(core.state.get("media.session")).toMatchObject({ active: true });
		await core.invoke(
			"cast.report",
			{ generation: cast()!.generation, state: "playing", positionSec: 3 },
			ui,
		);
		await vi.advanceTimersByTimeAsync(10);
		expect(statuses.at(-1)).toMatchObject({ state: "playing", positionSec: 3 });
		// MQTT media.pause reaches the cast.
		expect(await core.invoke("media.pause", {}, mqtt)).toMatchObject({
			status: "ok",
		});
		await vi.advanceTimersByTimeAsync(10);
		expect(statuses.at(-1)).toMatchObject({
			state: "paused",
			pauseReason: "hub",
		});
		// The hub's Media volume is the cast's (ADR-036), and the sender hears of it.
		await core.invoke("audio.volume", { level: 30, category: "media" }, ui);
		expect(core.audioOutput.mediaVolume()).toBe(30);
		await vi.advanceTimersByTimeAsync(10);
		expect(statuses.at(-1)).toMatchObject({ volume: 30 });
	});

	it("tells an idle cast target the Media volume, so a sender sees the real level", async () => {
		const { core, statuses } = await setup();
		// At start, before anything is cast.
		expect(statuses.at(-1)).toEqual({
			state: "stopped",
			positionSec: 0,
			volume: 100,
			muted: false,
			hasNext: false,
		});
		// And whenever the volume changes on the hub while nothing is cast.
		await core.invoke("audio.volume", { level: 40, category: "media" }, ui);
		await vi.advanceTimersByTimeAsync(10);
		expect(statuses.at(-1)).toMatchObject({ state: "stopped", volume: 40 });
		expect(core.state.get("media.cast")).toBeNull();
	});

	it("opens the Media widget for video, and closing it stops the cast", async () => {
		const { core, ctx, statuses, cast } = await setup();
		ctx().cast.load({ ref: "v1", mediaClass: "video", sender: "Phone" });
		ctx().cast.transport({ action: "play" });
		await vi.advanceTimersByTimeAsync(10);
		const widgetId = cast()!.widgetId!;
		expect(core.state.get(`widgets.instances.${widgetId}`)).toMatchObject({
			type: "cast",
			status: "open",
		});
		await core.invoke("widget.close", { widgetId }, ui);
		await vi.advanceTimersByTimeAsync(10);
		expect(cast()).toMatchObject({ desired: "stopped" });
		expect(statuses.at(-1)).toMatchObject({ state: "stopped" });
		// The Media widget is not an app.
		expect(core.state.get("widgets.available")).not.toContain("cast");
		expect(
			await core.invoke("widget.open", { type: "cast" }, ui),
		).toMatchObject({
			status: "failed",
		});
	});

	it("pauses for the doorbell and resumes after it", async () => {
		const { core, ctx, cast } = await setup();
		ctx().cast.load({ ref: "m1", mediaClass: "audio", sender: "Phone" });
		ctx().cast.transport({ action: "play" });
		await vi.advanceTimersByTimeAsync(10);
		const r = await core.invoke(
			"notify.raise",
			{ urgency: "interrupt", title: "Door", key: "door" },
			ui,
		);
		expect(cast()).toMatchObject({
			desired: "paused",
			pauseReason: "doorbell",
		});
		await core.invoke("notify.dismiss", { key: "door" }, ui);
		expect(r.status).toBe("ok");
		expect(cast()).toMatchObject({ desired: "playing" });
	});

	it("stays paused after the doorbell when the sender paused meanwhile", async () => {
		const { core, ctx, cast } = await setup();
		ctx().cast.load({ ref: "m1", mediaClass: "audio", sender: "MA" });
		ctx().cast.transport({ action: "play" });
		await vi.advanceTimersByTimeAsync(10);
		await core.invoke(
			"notify.raise",
			{ urgency: "interrupt", title: "Door", key: "door" },
			ui,
		);
		// A group's other speaker pauses it, for a chime of its own.
		ctx().cast.transport({ action: "pause" });
		await vi.advanceTimersByTimeAsync(10);
		await core.invoke("notify.dismiss", { key: "door" }, ui);
		expect(cast()).toMatchObject({ desired: "paused" });
		expect(cast()?.pauseReason).toBeUndefined();
	});

	it("ignores casts from plugins that are not cast targets, and stale reports", async () => {
		const { ctx, cast, core } = await setup([]);
		ctx().cast.load({ ref: "m1", mediaClass: "audio", sender: "x" });
		await vi.advanceTimersByTimeAsync(10);
		expect(cast()).toBeNull();
		expect(await core.invoke("media.play", {}, ui)).toMatchObject({
			status: "failed",
			code: "nothing-playing",
		});
	});

	it("plays the queued next item when one ends, and ends with the instance", async () => {
		const { core, ctx, cast } = await setup();
		ctx().cast.load({
			ref: "m1",
			mediaClass: "audio",
			sender: "MA",
			next: { ref: "m2", mediaClass: "audio", title: "Next" },
		});
		ctx().cast.transport({ action: "play" });
		await vi.advanceTimersByTimeAsync(10);
		const g = cast()!.generation;
		await core.invoke(
			"cast.report",
			{ generation: g, state: "stopped", positionSec: 0 },
			ui,
		);
		expect(cast()).toMatchObject({ title: "Next", desired: "playing" });
		expect(cast()!.generation).toBe(g + 1);
		const removed = core.plugins.remove("dlna");
		await vi.advanceTimersByTimeAsync(5000);
		await removed;
		expect(cast()).toBeNull();
	});
});

describe("casts and the person at the panel (DLNA D1 to D3)", () => {
	const prompt = (core: ReturnType<typeof makeCore>) =>
		core.state.get("media.castPrompt");
	const answer = (core: ReturnType<typeof makeCore>, a: object, ctx = ui) =>
		core.invoke("cast.answer", { id: prompt(core)?.id ?? "x", ...a }, ctx);
	const play = async (
		s: Awaited<ReturnType<typeof setup>>,
		load: Partial<CastLoad> = {},
	) => {
		s.ctx().cast.load({
			ref: "v1",
			mediaClass: "video",
			sender: "Phone",
			...load,
		});
		s.ctx().cast.transport({ action: "play" });
		await vi.advanceTimersByTimeAsync(10);
	};
	/** Fill both zones with widgets in use. */
	const fill = async (core: ReturnType<typeof makeCore>) => {
		const ids: string[] = [];
		for (const [type, zone] of [
			["draw", "adult"],
			["recipes", "shared"],
		]) {
			const r = await core.invoke<{ widgetId: string }>(
				"widget.open",
				{ type, target: { zone } },
				ui,
			);
			if (r.status !== "ok") throw new Error("not opened");
			ids.push(r.value.widgetId);
			await core.invoke(
				"widget.hold",
				{ widgetId: r.value.widgetId, holds: true },
				ui,
			);
		}
		return ids;
	};
	const status = (core: ReturnType<typeof makeCore>, id: string) =>
		core.state.get(`widgets.instances.${id}.status`);

	it("asks to take over when every place is in use, and only an answer replaces one", async () => {
		const s = await setup();
		const [draw, recipes] = await fill(s.core);
		await play(s);
		expect(prompt(s.core)).toMatchObject({ kind: "busy", sender: "Phone" });
		expect(s.statuses.at(-1)?.state).toBe("transitioning");
		// Pressing play again, from anywhere, does not force it.
		s.ctx().cast.transport({ action: "play" });
		await s.core.invoke("media.play", {}, mqtt);
		await vi.advanceTimersByTimeAsync(10);
		expect(status(s.core, draw!)).toBe("open");
		expect(
			(await answer(s.core, { answer: "refuse" }, mqtt as never)).status,
		).toBe("rejected");
		// Answers this question does not offer.
		for (const a of [
			{ answer: "full" },
			{ answer: "always" },
			{ answer: "target" },
			{ answer: "sound", targetId: "x" },
		])
			expect((await answer(s.core, a)).status).toBe("failed");
		const target = s.core.state
			.get("layout.targets")
			.find((t) => t.zone === "adult")!;
		await answer(s.core, { answer: "target", targetId: target.targetId });
		await vi.advanceTimersByTimeAsync(10);
		expect(prompt(s.core)).toBeNull();
		expect(status(s.core, draw!)).toBe("kept");
		expect(status(s.core, recipes!)).toBe("open");
		expect(s.cast()).toMatchObject({ desired: "playing" });
		s.core.stop();
	});

	it("refuses when nobody answers, and tells the sender", async () => {
		const s = await setup();
		const [draw] = await fill(s.core);
		await play(s);
		await vi.advanceTimersByTimeAsync(CAST_ASK_MS);
		expect(prompt(s.core)).toBeNull();
		expect(s.statuses.at(-1)).toMatchObject({ state: "stopped" });
		expect(s.statuses.at(-1)?.error).toBeTruthy();
		expect(status(s.core, draw!)).toBe("open");
		s.core.stop();
	});

	it("plays sound only when chosen, for what the sender plays next, until it is stopped", async () => {
		const s = await setup();
		await fill(s.core);
		await play(s);
		await answer(s.core, { answer: "sound" });
		await vi.advanceTimersByTimeAsync(10);
		expect(s.cast()).toMatchObject({ soundOnly: true, desired: "playing" });
		expect(s.cast()!.widgetId).toBeUndefined();
		await play(s, { ref: "v2" });
		expect(s.cast()).toMatchObject({ soundOnly: true, desired: "playing" });
		// Another sender is asked about afresh.
		await play(s, { ref: "v3", sender: "Tablet" });
		expect(prompt(s.core)).toMatchObject({ sender: "Tablet" });
		s.ctx().cast.transport({ action: "stop" });
		await vi.advanceTimersByTimeAsync(10);
		expect(prompt(s.core)).toBeNull();
		s.core.stop();
	});

	it("asks where when the setting says so, and falls back to the default rule", async () => {
		const s = await setup();
		await play(s, { videoCasts: "ask" });
		expect(prompt(s.core)?.kind).toBe("where");
		await answer(s.core, { answer: "shared" });
		const zone = () => s.core.widgets.zoneOf(s.cast()!.widgetId!);
		expect(zone()).toBe("shared");
		s.ctx().cast.transport({ action: "stop" });
		await play(s, { ref: "v2", videoCasts: "ask" });
		await vi.advanceTimersByTimeAsync(CAST_WHERE_MS);
		expect(zone()).toBe("adult");
		s.ctx().cast.transport({ action: "stop" });
		await play(s, { ref: "v3", videoCasts: "ask" });
		await answer(s.core, { answer: "full" });
		expect(
			s.core.state.get(`widgets.instances.${s.cast()!.widgetId!}.expanded`),
		).toBe(true);
		s.core.stop();
	});

	it("offers no sound for a picture, and drops the question when the item is replaced", async () => {
		const s = await setup();
		await play(s, { mediaClass: "image", videoCasts: "ask" });
		expect((await answer(s.core, { answer: "sound" })).status).toBe("failed");
		const stale = prompt(s.core)!.id;
		s.ctx().cast.load({ ref: "m1", mediaClass: "audio", sender: "Phone" });
		await vi.advanceTimersByTimeAsync(10);
		expect(prompt(s.core)).toBeNull();
		expect(
			await s.core.invoke("cast.answer", { id: stale, answer: "adult" }, ui),
		).toMatchObject({ status: "failed", code: "not-asked" });
		s.core.stop();
	});

	it("asks about a new sender, one question at a time, and not for other plugins", async () => {
		const s = await setup();
		const ask = (sender: string) =>
			s.ctx().cast.authorise({ sender, address: "192.168.1.9" });
		const first = ask("Phone");
		await vi.advanceTimersByTimeAsync(10);
		expect(prompt(s.core)).toMatchObject({
			kind: "authorise",
			address: "192.168.1.9",
		});
		const second = ask("Other");
		await vi.advanceTimersByTimeAsync(10);
		expect(await second).toBe("none");
		await answer(s.core, { answer: "always" });
		await vi.advanceTimersByTimeAsync(10);
		expect(await first).toBe("always");
		const third = ask("Phone");
		await vi.advanceTimersByTimeAsync(CAST_ASK_MS + 10);
		expect(await third).toBe("none");
		s.core.stop();
		const other = await setup([]);
		const refused = other.ctx().cast.authorise({ sender: "x", address: "y" });
		await vi.advanceTimersByTimeAsync(10);
		expect(await refused).toBe("none");
		expect(prompt(other.core)).toBeNull();
		other.core.stop();
	});

	it("caps the Media volume a sender sets, but not the panel's (D3, ADR-036)", async () => {
		const s = await setup();
		await play(s, { mediaClass: "audio", maxVolume: 40 });
		s.ctx().cast.volume({ level: 100 });
		await vi.advanceTimersByTimeAsync(10);
		expect(s.core.audioOutput.mediaVolume()).toBe(40);
		await s.core.invoke("audio.volume", { level: 95, category: "media" }, ui);
		expect(s.core.audioOutput.mediaVolume()).toBe(95);
		s.core.stop();
	});

	it("keeps a sender's mute its own, without changing the Media volume", async () => {
		const s = await setup();
		await play(s, { mediaClass: "audio" });
		s.ctx().cast.volume({ muted: true });
		await vi.advanceTimersByTimeAsync(10);
		expect(s.cast()!.muted).toBe(true);
		expect(s.core.audioOutput.mediaVolume()).toBe(100);
		s.core.stop();
	});

	it("holds every sender to the admin's cap, and to a new cap at once", async () => {
		const s = await setup();
		await play(s, { mediaClass: "audio" });
		s.ctx().cast.volume({ level: 100 });
		await vi.advanceTimersByTimeAsync(10);
		// The default cap.
		expect(s.core.audioOutput.mediaVolume()).toBe(80);
		const sound = s.core.settings.get().audioProcessing;
		s.core.settings.update({
			audioProcessing: { ...sound, castMaxVolume: 100 },
		});
		s.ctx().cast.volume({ level: 100 });
		await vi.advanceTimersByTimeAsync(10);
		expect(s.cast()!.maxVolume).toBe(100);
		expect(s.core.audioOutput.mediaVolume()).toBe(100);
		s.core.settings.update({
			audioProcessing: { ...sound, castMaxVolume: 60 },
		});
		expect(s.cast()!.maxVolume).toBe(60);
		s.ctx().cast.volume({ level: 90 });
		await vi.advanceTimersByTimeAsync(10);
		expect(s.core.audioOutput.mediaVolume()).toBe(60);
		s.core.stop();
	});
});

describe("this hub among a provider's players", () => {
	it("tells players providers the cast targets' ids, whichever starts first", async () => {
		const run = async (order: string[]) => {
			const seen: string[][] = [];
			const core = makeCore({
				pluginLauncher: inProcessLauncher({
					dlna: () => ({
						pluginId: "dlna",
						version: "1",
						provides: [],
						kinds: ["cast-target"],
						castDeviceId: () => "uuid:hub-1",
						start() {},
					}),
					music: () => ({
						pluginId: "music",
						version: "1",
						provides: ["media.players"],
						onHubDevices: (ids) => void seen.push(ids),
						start() {},
					}),
					// Not a cast target: its word does not count.
					other: () => ({
						pluginId: "other",
						version: "1",
						provides: [],
						castDeviceId: () => "uuid:liar",
						start() {},
					}),
				}),
			});
			for (const id of order) {
				core.plugins.add({
					instanceId: id,
					pluginId: id,
					entry: "x",
					settings: {},
					credentials: {},
					grants: [],
					dataDir: "",
				});
				await vi.advanceTimersByTimeAsync(10);
			}
			core.stop();
			return seen.at(-1);
		};
		expect(await run(["dlna", "other", "music"])).toEqual(["uuid:hub-1"]);
		expect(await run(["music", "other", "dlna"])).toEqual(["uuid:hub-1"]);
	});
});

describe("formatOf", () => {
	it("gives a failed cast's file extension for the log, never its address", async () => {
		const { formatOf } = await import("../src/services/cast");
		expect(
			formatOf("http://music.test:8097/flow/abc/def.FLAC?token=secret"),
		).toBe("flac");
		expect(formatOf("http://music.test:8097/stream/abc")).toBe("none");
		expect(formatOf("not a url")).toBe("unknown");
	});
});
