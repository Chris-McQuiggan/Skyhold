import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryDocumentStore, type CoreOptions } from "../src";
import { inProcessLauncher } from "../src/plugins/in-process";
import { addPlugin, assistant, makeCore, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const settle = (ms = 5) => vi.advanceTimersByTimeAsync(ms);
const seconds = (n: number) => vi.advanceTimersByTimeAsync(n * 1000);
const VERITY = { name: "Verity", colour: "#336699" };

async function setup(options: CoreOptions = {}) {
	const speaker = assistant();
	const core = makeCore({
		pluginLauncher: inProcessLauncher({ assistant: speaker.definition }),
		...options,
	});
	addPlugin(core, "assistant");
	await settle();
	return {
		core,
		speaker,
		shown: () => core.state.get("presence.assistant"),
		words: () => core.state.get("presence.assistant")?.words,
		loud: () => core.state.get("settings.loudness"),
		/** The assistant does this from now on. */
		does: async (...args: Parameters<typeof speaker.does>) => {
			speaker.does(...args);
			await settle();
		},
		says: async (...args: Parameters<typeof speaker.words>) => {
			speaker.words(...args);
			await settle();
		},
	};
}

describe("who is answering (ADR-047)", () => {
	it("shows who answers and what they do, and nothing without an assistant", async () => {
		const { core, shown, does } = await setup();
		expect(shown()).toBeNull();
		await does("idle");
		expect(shown()).toEqual({ state: "idle" });
		await does("listening", { ...VERITY, picture: "ear", pictures: ["ear"] });
		const url = expect.stringMatching(/^\/_media\/assistant\/ear/);
		expect(shown()).toEqual({
			state: "listening",
			character: { ...VERITY, picture: url, pictures: [url] },
		});
		void core.plugins.remove("assistant");
		await seconds(5);
		expect(shown()).toBeNull();
		core.stop();
	});

	it("shows who answered last while the assistant cannot be reached", async () => {
		const { core, speaker, shown, does, says } = await setup();
		await does("speaking", VERITY);
		await says({ heard: "hello", said: "Good evening." });
		speaker.reach(false);
		await settle();
		expect(shown()).toEqual({ state: "idle", character: VERITY, lost: true });
		speaker.reach(true);
		await settle();
		// What was said is gone for good, and what it does is as it says.
		expect(shown()).toEqual({ state: "speaking", character: VERITY });
		core.stop();
	});

	it.each([
		["listening", 30],
		["thinking", 60],
		["speaking", 300],
	] as const)(
		"takes %s for over after %i seconds, in case its end was lost",
		async (state, limit) => {
			const { core, shown, does } = await setup();
			await does(state);
			await seconds(limit - 1);
			expect(shown()).toEqual({ state });
			await seconds(1);
			expect(shown()).toEqual({ state: "idle" });
			await does("idle");
			await does(state);
			expect(shown()).toEqual({ state });
			core.stop();
		},
	);
});

describe("what was heard and said (ADR-047)", () => {
	it("shows each as it is known, until a few seconds after it is over", async () => {
		const { core, words, does, says } = await setup();
		await does("listening", VERITY);
		await says({ heard: "open the calendar" });
		expect(words()).toEqual({ heard: "open the calendar" });
		await does("thinking", VERITY);
		const both = { heard: "open the calendar", said: "Calendar is open." };
		await says(both);
		await does("speaking", VERITY);
		await seconds(40);
		expect(words()).toEqual(both);
		await does("idle", VERITY);
		await seconds(4.5);
		expect(words()).toEqual(both);
		await seconds(1);
		expect(words()).toBeUndefined();
		core.stop();
	});

	it("keeps a question on screen while it listens for the answer", async () => {
		const { core, words, does, says } = await setup();
		await does("speaking");
		await says({ heard: "set a timer", said: "For how long?" });
		await does("idle");
		await seconds(1);
		await does("listening");
		await seconds(14);
		expect(words()).toEqual({ heard: "set a timer", said: "For how long?" });
		await says({ heard: "ten minutes" });
		expect(words()).toEqual({ heard: "ten minutes" });
		core.stop();
	});

	it("takes them away at once when the words were not for the assistant", async () => {
		const { core, words, does, says } = await setup();
		await does("thinking");
		await says({ heard: "and then she said no" });
		await says(null);
		expect(words()).toBeUndefined();
		core.stop();
	});

	it("leaves time to read a reply that is not spoken, but no more than half a minute", async () => {
		const { core, words, does, says } = await setup();
		await does("idle");
		await says({ said: "x".repeat(200) });
		await seconds(14.5);
		expect(words()).toBeDefined();
		await seconds(1);
		expect(words()).toBeUndefined();
		await says({ said: "x".repeat(4000) });
		await seconds(29.5);
		expect(words()).toBeDefined();
		await seconds(1);
		expect(words()).toBeUndefined();
		core.stop();
	});

	it("does not wait for ever for an answer", async () => {
		const { core, words, does, says } = await setup();
		await does("idle");
		await says({ heard: "hello" });
		await seconds(9.5);
		expect(words()).toBeDefined();
		await seconds(1);
		expect(words()).toBeUndefined();
		core.stop();
	});

	it("shows none while the administrator has them switched off, and says so to the assistant", async () => {
		const { core, speaker, words, does, says } = await setup();
		expect(speaker.now()?.words).toBe(true);
		await does("thinking");
		await says({ heard: "a secret" });
		core.settings.update({ assistantWords: false });
		expect(words()).toBeUndefined();
		await settle(200);
		expect(speaker.now()?.words).toBe(false);
		await says({ heard: "another secret" });
		expect(words()).toBeUndefined();
		// One that was not shown does not come up later.
		core.settings.update({ assistantWords: true });
		await settle(200);
		expect(words()).toBeUndefined();
		expect(speaker.now()?.words).toBe(true);
		expect(
			await core.invoke("settings.update", { assistantWords: false }, ui),
		).toMatchObject({ status: "rejected" });
		core.settings.restore({ assistantWords: "no" } as never);
		expect(core.settings.get().assistantWords).toBe(true);
		core.stop();
	});

	it("shows them as plain text of a length that fits, and only those of a voice assistant", async () => {
		const { core, words, does, says } = await setup();
		await does("thinking");
		await says({ heard: "a\u0007b\nc", said: "y".repeat(5000) });
		expect(words()?.heard).toBe("ab c");
		expect(words()?.said).toHaveLength(4000);
		await says({ heard: 7, said: {} } as never);
		expect(words()).toBeUndefined();
		core.stop();

		const other = assistant([]);
		const without = makeCore({
			pluginLauncher: inProcessLauncher({ assistant: other.definition }),
		});
		addPlugin(without, "assistant");
		await settle();
		other.does("thinking");
		other.words({ heard: "a secret" });
		await settle();
		expect(without.state.get("presence.assistant")).toEqual({
			state: "thinking",
		});
		const warned = JSON.stringify(without.logs.list());
		expect(warned).toContain("not a voice assistant");
		expect(warned).not.toContain("a secret");
		without.stop();
	});

	it("keeps them nowhere else", async () => {
		const store = new MemoryDocumentStore();
		const saved = vi.spyOn(store, "write");
		const printed: unknown[] = [];
		const { core, words, does, says } = await setup({
			store,
			logSink: (entry) => printed.push(entry),
		});
		core.settings.update({ logLevel: "debug" });
		const events: unknown[] = [];
		core.events.on("*", (event) => events.push(event));
		await does("listening", VERITY);
		await says({ heard: "xylophone" });
		await does("speaking", VERITY);
		await says({ heard: "xylophone", said: "glockenspiel" });
		await does("idle", VERITY);
		expect(words()).toBeDefined();
		await seconds(60);
		core.settings.update({ theme: "dark" });
		await seconds(5);
		core.stop();
		expect(saved).toHaveBeenCalled();
		const everything = JSON.stringify([
			core.state.get("presence"),
			core.logs.list(),
			printed,
			events,
			saved.mock.calls,
		]);
		expect(everything).toContain("dark");
		expect(everything).not.toMatch(/xylophone|glockenspiel/);
	});
});

describe("making way for the assistant (ADR-048)", () => {
	const FULL = { media: 1, alarms: 1, notifications: 1, assistant: 1 };
	const finishTimer = async (
		core: Awaited<ReturnType<typeof setup>>["core"],
	) => {
		await core.invoke("timer.start", { durationMs: 1000 }, ui);
		await seconds(1);
		expect(core.state.get("notifications.ringing")).not.toBeNull();
	};

	it("lowers everything at once, and brings it back gently once it is over", async () => {
		const { core, loud, does } = await setup();
		expect(loud()).toEqual(FULL);
		await does("listening");
		const lowered = { ...FULL, media: 0.1, alarms: 0.25, notifications: 0.25 };
		expect(loud()).toEqual(lowered);
		await does("thinking");
		await seconds(5);
		await does("speaking");
		expect(loud()).toEqual(lowered);
		await does("idle");
		await settle(600);
		expect(loud()).toEqual(lowered);
		const heard: number[] = [];
		const off = core.state.subscribe("settings.loudness", (l) =>
			heard.push((l as typeof FULL).media),
		);
		await seconds(2);
		off();
		expect(loud()).toEqual(FULL);
		expect(heard.length).toBeGreaterThan(5);
		expect(heard).toEqual([...heard].sort((a, b) => a - b));
		core.stop();
	});

	it("has media go silent when the administrator wants that, and brings it back the same way", async () => {
		const { core, loud, does } = await setup();
		core.settings.update({ assistantMedia: "muted" });
		await does("listening");
		expect(loud()).toEqual({
			...FULL,
			media: 0,
			alarms: 0.25,
			notifications: 0.25,
		});
		await does("speaking");
		expect(loud()?.media).toBe(0);
		await does("idle");
		await settle(900);
		expect(loud()?.media).toBeGreaterThan(0.1);
		expect(loud()?.media).toBeLessThan(1);
		await seconds(3);
		expect(loud()).toEqual(FULL);
		core.stop();
	});

	it("has only the admin remote set what media does, and keeps to what it knows", async () => {
		const { core } = await setup();
		expect(
			await core.invoke("settings.update", { assistantMedia: "muted" }, ui),
		).toMatchObject({ status: "rejected" });
		core.settings.restore({ assistantMedia: "loud" } as never);
		expect(core.settings.get().assistantMedia).toBe("lowered");
		core.stop();
	});

	it("stays low when it listens again for an answer", async () => {
		const { core, loud, does } = await setup();
		await does("speaking");
		await does("idle");
		await settle(500);
		const least: number[] = [];
		core.state.subscribe("settings.loudness", (l) =>
			least.push((l as typeof FULL).media),
		);
		await does("listening");
		await seconds(3);
		expect(Math.max(...least)).toBe(0.1);
		// One that was coming back is lowered again at once.
		await does("idle");
		await settle(1000);
		expect(loud()?.media).toBeGreaterThan(0.1);
		expect(loud()?.media).toBeLessThan(1);
		await does("listening");
		expect(loud()?.media).toBe(0.1);
		core.stop();
	});

	it("leaves the volumes that people set alone, and follows them", async () => {
		const { core, loud, does } = await setup();
		await does("speaking");
		await core.invoke("audio.volume", { category: "media", level: 50 }, ui);
		expect(core.state.get("settings.audio").volumes.media).toBe(50);
		expect(loud()?.media).toBeCloseTo(0.0125);
		await does("idle");
		await seconds(3);
		expect(loud()?.media).toBeCloseTo(0.125);
		core.stop();
	});

	it("never lowers an alarm to silence, nor makes a quiet one louder", async () => {
		const { core, loud, does } = await setup();
		await does("listening");
		const at = async (level: number) => {
			await core.invoke("audio.volume", { category: "alarms", level }, ui);
			return loud()?.alarms;
		};
		expect(await at(100)).toBe(0.25);
		expect(await at(40)).toBe(0.02);
		expect(await at(20)).toBeCloseTo(0.008);
		expect(await at(0)).toBe(0);
		core.stop();
	});

	it("lowers an alarm for half a minute at most, and one that starts meanwhile too", async () => {
		const { core, loud, does } = await setup();
		await finishTimer(core);
		expect(loud()?.alarms).toBe(1);
		await does("speaking");
		expect(loud()?.alarms).toBe(0.25);
		await seconds(29);
		expect(loud()?.alarms).toBe(0.25);
		await seconds(3);
		expect(loud()).toEqual({ ...FULL, media: 0.1 });
		await does("idle");
		await seconds(3);
		const [timer] = Object.keys(core.state.get("timers.items"));
		await core.invoke("timer.dismiss", { timerId: timer }, ui);

		await does("speaking");
		await seconds(100);
		await finishTimer(core);
		expect(loud()?.alarms).toBe(0.25);
		await seconds(33);
		expect(loud()?.alarms).toBe(1);
		core.stop();
	});

	it("brings everything back when the assistant is lost", async () => {
		const { core, speaker, loud, does } = await setup();
		await does("speaking");
		speaker.reach(false);
		await seconds(3);
		expect(loud()).toEqual(FULL);
		core.stop();
	});
});
