import type { MediaPlayer } from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Core } from "../src/core";
import type { HubPlayerDocument } from "../src/services/hub-player";
import { PAUSED_CLEAR_MS } from "../src/services/now-playing-clear";
import { MemoryDocumentStore } from "../src/store/document-store";
import { inProcessLauncher } from "../src/plugins/in-process";
import { makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const book: HubPlayerDocument = {
	queue: [
		{ id: "abs/book1", title: "Book", kind: "book", spoken: true, rate: 1 },
	],
	index: 0,
	positionSec: 400,
	repeat: "off",
};
/** A store with a paused book, as after a restart. */
function storeWithBook() {
	const store = new MemoryDocumentStore(() => Date.now());
	store.write("hubPlayer", 1, book);
	return store;
}
const cleared = (core: Core) => core.state.get("media.cleared");
const session = (core: Core) => core.state.get("media.session");
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const hubPlays = (core: Core, desired: "playing" | "paused") =>
	core.state.set("media.hubPlayer", {
		...core.state.get("media.hubPlayer"),
		desired,
		state: desired,
	});

describe("clearing paused media from Now playing", () => {
	it("clears a paused book after two hours, and the hub forgets it (its provider keeps the place)", async () => {
		const core = makeCore({ store: storeWithBook() });
		await wait(PAUSED_CLEAR_MS - 1000);
		expect(cleared(core)).toEqual([]);
		expect(session(core)).toMatchObject({ active: true, source: "hub" });
		await wait(1000);
		expect(cleared(core)).toEqual(["hub"]);
		expect(session(core)).toEqual({ active: false });
		await wait(10);
		expect(core.state.get("media.hubPlayer")).toMatchObject({
			queue: [],
			state: "idle",
		});
		core.stop();
	});

	it("starts counting again each time it is paused", async () => {
		const core = makeCore({ store: storeWithBook() });
		await wait(PAUSED_CLEAR_MS / 2);
		hubPlays(core, "playing");
		await wait(PAUSED_CLEAR_MS * 2);
		expect(cleared(core)).toEqual([]);
		hubPlays(core, "paused");
		await wait(PAUSED_CLEAR_MS - 1000);
		expect(cleared(core)).toEqual([]);
		await wait(1000);
		expect(cleared(core)).toEqual(["hub"]);
		core.stop();
	});

	it("does not fall back to a cleared book after something else plays", async () => {
		const core = makeCore({ store: storeWithBook() });
		expect(
			await core.invoke("media.clear", { source: "hub" }, ui),
		).toMatchObject({ status: "ok" });
		const web = {
			widgetId: "w1",
			configured: "yt",
			name: "YouTube",
			icon: "tv",
			title: "Clip",
			background: true,
		};
		core.state.set("media.web", { ...web, state: "playing" });
		core.state.set("media.web", null);
		expect(cleared(core)).toEqual(["hub"]);
		expect(session(core)).toEqual({ active: false });
		core.stop();
	});

	it("remembers across restarts, both what is cleared and how long it was paused", async () => {
		const store = storeWithBook();
		const first = makeCore({ store });
		await wait(PAUSED_CLEAR_MS - 60_000);
		first.stop();
		const second = makeCore({ store });
		expect(cleared(second)).toEqual([]);
		await wait(60_000);
		expect(cleared(second)).toEqual(["hub"]);
		second.stop();
		const third = makeCore({ store });
		expect(cleared(third)).toEqual(["hub"]);
		expect(session(third)).toEqual({ active: false });
		third.stop();
	});

	it("shows another item that takes a cleared one's place", async () => {
		const core = makeCore({ store: storeWithBook() });
		await core.invoke("media.clear", { source: "hub" }, ui);
		await wait(10);
		core.state.set("media.hubPlayer", {
			...core.state.get("media.hubPlayer"),
			queue: [
				{ id: "abs/book2", title: "Next", kind: "book", spoken: true, rate: 1 },
			],
			state: "paused",
		});
		expect(cleared(core)).toEqual([]);
		core.stop();
	});

	it("is for paused media, from the screen only", async () => {
		const core = makeCore({ store: storeWithBook() });
		expect(
			await core.invoke("media.clear", { source: "hub" }, mqtt),
		).toMatchObject({ status: "rejected", reason: "not-exposed" });
		hubPlays(core, "playing");
		for (const source of ["hub", "cast", "web", "player"])
			expect(await core.invoke("media.clear", { source }, ui)).toMatchObject({
				status: "failed",
				code: "not-paused",
			});
		core.stop();
	});

	it("passes over a cleared hub player for the room, until it plays again", async () => {
		const p = (id: string, extra: Partial<MediaPlayer>): MediaPlayer => ({
			id,
			name: id,
			type: "speaker",
			available: true,
			state: "paused",
			...extra,
		});
		let publish: (hub: MediaPlayer["state"]) => void = () => {};
		const core = makeCore({
			pluginLauncher: inProcessLauncher({
				ma: () => ({
					pluginId: "ma",
					version: "1",
					provides: ["media.players"],
					start(ctx) {
						publish = (state) =>
							ctx.publish("media.players", {
								version: 1,
								players: [
									p("hub", { hub: true, state }),
									p("room", { room: true }),
								],
								updatedAt: "2026-01-01T08:00:00Z",
							});
						publish("paused");
					},
				}),
			}),
		});
		core.plugins.add({
			instanceId: "ma",
			pluginId: "ma",
			entry: "x",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: "",
		});
		await wait(0);
		const shown = () => core.state.get("media.nowPlaying")?.player;
		expect(shown()).toBe("ma/hub");
		await core.invoke("media.clear", { source: "player" }, ui);
		expect(shown()).toBe("ma/room");
		await wait(PAUSED_CLEAR_MS);
		expect(shown()).toBeUndefined();
		publish("playing");
		await wait(0);
		expect(shown()).toBe("ma/hub");
		core.stop();
	});
});
