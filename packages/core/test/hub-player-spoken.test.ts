import type { PluginDefinition, SpokenQueries } from "@skyhold/sdk";
import { PluginError } from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inProcessLauncher } from "../src/plugins/in-process";
import { makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

type Progress = SpokenQueries["spoken.progress"]["params"];
type PlayParams = SpokenQueries["spoken.play"]["params"];

const chapters = [
	{ title: "One", startSec: 0, endSec: 900 },
	{ title: "Two", startSec: 900, endSec: 1800 },
];

/** A spoken-word provider: book1 in two files, ep1 in a format the hub cannot play. */
function spoken(
	owner: string,
	log: { progress: Progress[]; plays: PlayParams[] },
	server = 0,
): PluginDefinition {
	const book = {
		id: "book1",
		kind: "audiobook",
		title: `${owner}'s book`,
		authors: ["An Author"],
		durationSec: 1800,
		playable: true,
	};
	return {
		pluginId: "spoken",
		version: "1",
		provides: ["spoken.library"],
		start(ctx) {
			ctx.publish("spoken.library", {
				version: 1,
				owner,
				categories: ["audiobook"],
				features: { search: true },
				updatedAt: "2026-11-27T00:00:00Z",
			});
		},
		queries: {
			"spoken.item": (p) => {
				const id = (p as { id: string }).id;
				if (id === "ep1")
					return {
						item: { ...book, id: "ep1", kind: "episode", title: "Episode" },
						children: [],
						owner,
					};
				return { item: { ...book, chapters }, children: [], owner };
			},
			"spoken.play": (p) => {
				const params = p as PlayParams;
				log.plays.push(params);
				if (params.id === "ep1")
					throw new PluginError("cannot-play", "Only a transcode");
				return {
					tracks: [
						{ ref: "a", startSec: 0, durationSec: 1000 },
						{ ref: "b", startSec: 1000, durationSec: 800 },
					],
					chapters,
					durationSec: 1800,
					startSec: params.startSec ?? server,
					...(server ? { serverPositionSec: server } : {}),
					rate: 1.25,
				};
			},
			"spoken.progress": (p) => {
				log.progress.push(p as Progress);
				return {};
			},
		},
	};
}

async function setup(server = 0) {
	const sam = { progress: [] as Progress[], plays: [] as PlayParams[] };
	const alex = { progress: [] as Progress[], plays: [] as PlayParams[] };
	const core = makeCore({
		pluginLauncher: inProcessLauncher(
			{
				sam: () => spoken("Sam", sam, server),
				alex: () => spoken("Alex", alex, server),
			},
			{ media: true },
		),
	});
	for (const id of ["sam", "alex"])
		core.plugins.add({
			instanceId: id,
			pluginId: id,
			entry: "in-process",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: `/tmp/${id}`,
		});
	await vi.advanceTimersByTimeAsync(10);
	const hp = () => core.state.get("media.hubPlayer");
	const report = (event: string, positionSec = 0) =>
		core.invoke(
			"media.report",
			{ generation: hp().src!.generation, event, positionSec },
			ui,
		);
	return { core, hp, report, sam, alex };
}

describe("the hub player with spoken.library (ADR-030)", () => {
	it("plays a two-file book as one item in book time, from the provider's place", async () => {
		const { core, hp, report, sam } = await setup(400);
		expect(
			await core.invoke(
				"media.enqueue",
				{ player: "hub", item: "sam/book1" },
				ui,
			),
		).toMatchObject({ status: "ok" });
		expect(sam.plays).toEqual([{ id: "book1" }]);
		expect(hp().queue[0]).toMatchObject({
			title: "Sam's book",
			owner: "Sam",
			spoken: true,
			source: "spoken",
			rate: 1.25,
			chapters,
		});
		expect(hp()).toMatchObject({
			desired: "playing",
			positionSec: 400,
			src: {
				url: expect.stringMatching(/_media\/sam\/a$/),
				seek: "range",
				startSec: 400,
				offsetSec: 0,
			},
		});
		// The next chapter is still in the first file: the element seeks itself.
		await report("playing", 400);
		await core.invoke("media.next", { player: "hub" }, ui);
		expect(hp().src).toMatchObject({ url: expect.stringMatching(/\/a$/) });
		expect(hp().seek).toMatchObject({ seconds: 900 });
		// A place in the second file is a new stream with that file's offset.
		await core.invoke("media.seek", { player: "hub", seconds: 1200 }, ui);
		expect(hp().src).toMatchObject({
			url: expect.stringMatching(/\/b$/),
			startSec: 1200,
			offsetSec: 1000,
		});
		// Within that file, the element seeks itself.
		const generation = hp().src!.generation;
		await core.invoke("media.seek", { player: "hub", seconds: 1500 }, ui);
		expect(hp().src!.generation).toBe(generation);
		expect(hp().seek).toMatchObject({ seconds: 1500 });
		// One session for the whole book; progress is spoken.progress, not media.progress.
		expect(sam.plays).toHaveLength(1);
		expect(sam.progress.map((p) => p.state)).toContain("playing");
		expect(sam.progress.every((p) => p.id === "book1")).toBe(true);
	});

	it("moves to the next file when one ends, and syncs every 15 s", async () => {
		const { core, hp, report, sam } = await setup();
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "sam/book1" },
			ui,
		);
		await report("playing", 0);
		const before = sam.progress.length;
		vi.advanceTimersByTime(16_000);
		await report("position", 16);
		await vi.advanceTimersByTimeAsync(1);
		expect(sam.progress.length).toBeGreaterThan(before);
		await report("ended", 1000);
		expect(hp()).toMatchObject({
			index: 0,
			src: { url: expect.stringMatching(/\/b$/), offsetSec: 1000 },
		});
		expect(sam.plays).toHaveLength(1);
	});

	it("starts where the widget asks, whatever the provider's place", async () => {
		const { core, hp, sam } = await setup(1500);
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "sam/book1", startSec: 120 },
			ui,
		);
		expect(sam.plays).toEqual([{ id: "book1", startSec: 120 }]);
		expect(hp().positionSec).toBe(120);
	});

	describe("playing on after a pause", () => {
		async function pausedBook() {
			const s = await setup(400);
			await s.core.invoke(
				"media.enqueue",
				{ player: "hub", item: "sam/book1" },
				ui,
			);
			await s.report("playing", 400);
			await s.core.invoke("media.pause", {}, ui);
			let answer: (r: unknown) => void = () => {};
			const asked: unknown[] = [];
			const query = s.core.queries.query.bind(s.core.queries);
			vi.spyOn(s.core.queries, "query").mockImplementation((c, q, p) => {
				if (q !== "spoken.resume") return query(c, q, p);
				asked.push(p);
				return new Promise((done) => {
					answer = (result) => done({ ok: true, result });
				});
			});
			const play = () => s.core.invoke("media.play", {}, ui);
			return { ...s, asked, play, answer: (r: unknown) => answer(r) };
		}

		describe("taps while paused", () => {
			const tick = (ms = 1) => vi.advanceTimersByTimeAsync(ms);
			/** Paused long enough ago that the place shown must be checked. */
			async function stale() {
				const s = await pausedBook();
				await tick(20_000);
				const hub = (commandId: string, args: object = {}) =>
					s.core.invoke(commandId, { player: "hub", ...args }, ui);
				const skip = (by = 30) =>
					hub("media.seek", {
						seconds: s.hp().positionSec + by,
						relative: by,
					});
				return { ...s, hub, skip };
			}
			const there = { positionSec: 1500, syncedSec: 1500 };
			const here = { positionSec: 400, syncedSec: 400 };

			it.each([
				["a skip", "media.seek", { seconds: 430, relative: 30 }],
				["the bar", "media.seek", { seconds: 900 }],
				["next chapter", "media.next", {}],
				["previous chapter", "media.previous", {}],
			])(
				"%s only updates a place that is behind, and works the second time",
				async (_, commandId, args) => {
					const { hub, hp, answer, asked, sam } = await stale();
					const reports = sam.progress.length;
					const tap = hub(commandId, args);
					await tick();
					answer(there);
					expect(await tap).toMatchObject({ status: "ok" });
					expect(hp()).toMatchObject({
						desired: "paused",
						positionSec: 1500,
						caughtUp: { seq: 1, positionSec: 1500, by: "action" },
					});
					// Nothing is written over the phone's place.
					expect(sam.progress).toHaveLength(reports);
					await hub("media.seek", { seconds: 1530, relative: 30 });
					expect(asked).toHaveLength(1);
					expect(hp().positionSec).toBe(1530);
				},
			);

			it("acts when the place is right, and for small differences", async () => {
				const { skip, hp, answer } = await stale();
				const tap = skip();
				await tick();
				answer({ positionSec: 404, syncedSec: 404 });
				await tap;
				expect(hp().positionSec).toBe(430);
				expect(hp().caughtUp).toBeUndefined();
			});

			it("counts every skip made while it waits, or none", async () => {
				for (const [reply, expected] of [
					[here, 490],
					[there, 1500],
				] as const) {
					const { skip, hp, answer, asked, core } = await stale();
					const taps = [skip(), skip(), skip()];
					await tick();
					answer(reply);
					await Promise.all(taps);
					expect(asked).toHaveLength(1);
					expect(hp().positionSec).toBe(expected);
					core.stop();
				}
			});

			it("trusts a check for 15 seconds, and a pause made here", async () => {
				const s = await pausedBook();
				await s.core.invoke(
					"media.seek",
					{ player: "hub", seconds: 410, relative: 10 },
					ui,
				);
				expect(s.asked).toHaveLength(0);
				await tick(16_000);
				const tap = s.core.invoke(
					"media.seek",
					{ player: "hub", seconds: 420, relative: 10 },
					ui,
				);
				await tick();
				expect(s.asked).toHaveLength(1);
				s.answer({ positionSec: 410 });
				await tap;
				expect(s.hp().positionSec).toBe(420);
			});

			it("acts after 2 seconds without an answer, then asks again only after 30", async () => {
				const { skip, hp, asked, play } = await stale();
				const tap = skip();
				await tick(1_999);
				expect(hp().positionSec).toBe(400);
				await tick(1);
				await tap;
				expect(hp().positionSec).toBe(430);
				// No more waiting meanwhile, for skips or for Play.
				await skip();
				await skip();
				expect(hp().positionSec).toBe(490);
				await play();
				expect(hp()).toMatchObject({ desired: "playing", positionSec: 490 });
				expect(asked).toHaveLength(1);
				await tick(29_000);
				expect(asked).toHaveLength(1);
			});

			it("asks again after 30 seconds, or once a slow provider answers", async () => {
				const { skip, asked, answer } = await stale();
				let tap = skip();
				await tick(2_000);
				await tap;
				await tick(30_000);
				tap = skip();
				await tick();
				expect(asked).toHaveLength(2);
				await tick(2_000);
				await tap;
				answer(here);
				await tick(20_000);
				tap = skip();
				await tick();
				expect(asked).toHaveLength(3);
				answer({ positionSec: 460 });
				await tap;
			});

			it("does not check a named place, MQTT, or while playing", async () => {
				const { hub, hp, asked, core, play, answer } = await stale();
				await hub("media.seek", { seconds: 900, exact: true });
				expect(hp().positionSec).toBe(900);
				await core.invoke("media.seek", { seconds: 100 }, mqtt);
				expect(hp().positionSec).toBe(100);
				expect(asked).toHaveLength(0);
				const playing = play();
				await tick();
				answer({ positionSec: 100 });
				await playing;
				await tick(20_000);
				await hub("media.seek", { seconds: 200 });
				expect(hp().positionSec).toBe(200);
				expect(asked).toHaveLength(1);
			});

			it("Play says where it carried on from, and drops a skip tapped while it asks", async () => {
				const { skip, play, hp, answer, asked } = await stale();
				const playing = play();
				const tap = skip();
				await tick();
				answer(there);
				await Promise.all([playing, tap]);
				expect(asked).toHaveLength(1);
				expect(hp()).toMatchObject({
					desired: "playing",
					positionSec: 1500,
					caughtUp: { by: "play", positionSec: 1500 },
				});
			});

			it("does not trust the place after a check that a pause cut short", async () => {
				const { core, skip, play, hp, answer, asked } = await stale();
				const playing = play();
				await tick();
				await core.invoke("media.pause", {}, ui);
				answer(there);
				await playing;
				expect(hp()).toMatchObject({ desired: "paused", positionSec: 400 });
				const tap = skip();
				await tick();
				expect(asked).toHaveLength(2);
				answer(there);
				await tap;
				expect(hp().positionSec).toBe(1500);
			});

			it("a skip that names no player counts from the place elsewhere, and plays on there", async () => {
				const { core, hp, answer, asked } = await stale();
				const skip = core.invoke("media.previous", {}, ui);
				await tick();
				// On the phone it is in chapter Two; here it was still in One, with none before it.
				answer({ positionSec: 950, syncedSec: 950 });
				expect(await skip).toMatchObject({ status: "ok" });
				expect(hp()).toMatchObject({ desired: "playing", positionSec: 0 });
				expect(hp().caughtUp).toBeUndefined();
				expect(asked).toHaveLength(1);
			});

			it("keeps the place right while it is looked at, without a message", async () => {
				const { core, hp, answer, asked } = await stale();
				const refresh = () => core.invoke("media.catch-up", {}, ui);
				const first = refresh();
				await tick();
				answer(there);
				await first;
				expect(hp()).toMatchObject({ desired: "paused", positionSec: 1500 });
				expect(hp().caughtUp).toBeUndefined();
				await refresh();
				expect(asked).toHaveLength(1);
				expect(await core.invoke("media.catch-up", {}, mqtt)).toMatchObject({
					reason: "not-exposed",
				});
			});
		});

		it("makes no sound until it knows where, then plays there without rewinding", async () => {
			const { hp, play, answer, asked } = await pausedBook();
			await vi.advanceTimersByTimeAsync(120_000);
			const playing = play();
			await vi.advanceTimersByTimeAsync(1);
			expect(hp()).toMatchObject({ state: "loading", desired: "paused" });
			expect(asked[0]).toMatchObject({ id: "sam/book1", positionSec: 400 });
			answer({ positionSec: 1500, syncedSec: 1500 });
			await playing;
			expect(hp()).toMatchObject({ desired: "playing", positionSec: 1500 });
			expect(hp().src).toMatchObject({ offsetSec: 1000, startSec: 1500 });
		});

		it("waits five seconds at most, then plays from the hub's place", async () => {
			const { hp, play } = await pausedBook();
			const playing = play();
			await vi.advanceTimersByTimeAsync(5_000);
			await playing;
			expect(hp()).toMatchObject({ desired: "playing", positionSec: 400 });
		});

		it("a pause while it waits wins, and the late answer changes nothing", async () => {
			const { core, hp, play, answer } = await pausedBook();
			const playing = play();
			await vi.advanceTimersByTimeAsync(1);
			await core.invoke("media.pause", {}, ui);
			answer({ positionSec: 1500 });
			await playing;
			expect(hp()).toMatchObject({
				state: "paused",
				desired: "paused",
				positionSec: 400,
			});
		});

		it("asks after an interrupt, short or long, before playing on", async () => {
			const { core, hp, play, answer, asked } = await pausedBook();
			const first = play();
			await vi.advanceTimersByTimeAsync(1);
			answer({ positionSec: 400 });
			await first;
			for (const [minutes, count] of [
				[1, 2],
				[20, 3],
			] as const) {
				const id = `door-${minutes}`;
				core.events.emit("notification.raised", {
					id,
					urgency: "interrupt",
				});
				await vi.advanceTimersByTimeAsync(minutes * 60_000);
				core.events.emit("notification.ended", { id });
				await vi.advanceTimersByTimeAsync(1);
				expect(asked).toHaveLength(count);
				answer({ positionSec: hp().positionSec });
				await vi.advanceTimersByTimeAsync(1);
				expect(hp().desired).toBe("playing");
			}
		});
	});

	it("syncs and stops the first person's book before another person's starts", async () => {
		const { core, hp, report, sam, alex } = await setup();
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "sam/book1" },
			ui,
		);
		await report("playing", 300);
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "alex/book1" },
			ui,
		);
		expect(sam.progress.at(-1)).toMatchObject({
			state: "stopped",
			positionSec: 300,
		});
		expect(hp().queue[0]).toMatchObject({ owner: "Alex" });
		expect(alex.plays).toHaveLength(1);
	});

	it("refuses an item the hub cannot play, without retrying", async () => {
		const { core, hp, sam } = await setup();
		expect(
			await core.invoke(
				"media.enqueue",
				{ player: "hub", item: "sam/ep1" },
				ui,
			),
		).toMatchObject({ status: "failed", code: "cannot-play" });
		expect(sam.plays).toHaveLength(1);
		expect(hp()).toMatchObject({ desired: "paused", reason: "cannot-play" });
		expect(hp().queue[0]!.unplayable).toBe(true);
	});

	it("after a restart asks again with the hub's own place", async () => {
		const { core, hp, report, sam } = await setup();
		await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "sam/book1" },
			ui,
		);
		await report("playing", 700);
		await core.invoke("media.stop", {}, ui);
		await core.invoke("media.seek", { player: "hub", seconds: 650 }, ui);
		await core.invoke("media.play", {}, ui);
		expect(sam.progress.some((p) => p.state === "stopped")).toBe(true);
		expect(sam.plays.at(-1)).toEqual({ id: "book1", startSec: 650 });
		expect(hp()).toMatchObject({ desired: "playing", positionSec: 650 });
	});
});
