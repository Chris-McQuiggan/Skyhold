import type { Chime } from "@skyhold/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope, nextTick, ref } from "vue";
import { useChime } from "../src/overlay/chime";
import { fakeGain } from "./fake-gain";
import { mountApp, settle } from "./helpers";

/** A Web Audio stand-in that records the notes started and how loud its output is. */
class FakeAudioContext {
	static notes = 0;
	static level = 0;
	static open = 0;
	currentTime = 0;
	destination = {};
	constructor() {
		FakeAudioContext.open++;
	}
	resume = () => Promise.resolve();
	close = () => {
		FakeAudioContext.open--;
		return Promise.resolve();
	};
	createGain = () =>
		fakeGain(this.destination, (v) => (FakeAudioContext.level = v));
	createOscillator = () => ({
		type: "sine",
		frequency: { value: 0 },
		connect: (node: unknown) => node,
		start: () => FakeAudioContext.notes++,
		stop: () => {},
	});
}

beforeEach(() => {
	Object.assign(FakeAudioContext, { notes: 0, level: 0, open: 0 });
	vi.stubGlobal("AudioContext", FakeAudioContext);
});
afterEach(() => {
	vi.unstubAllGlobals();
	document.body.innerHTML = "";
});

function listen(loudness = 1) {
	const chime = ref<Chime | null>(null);
	const level = ref(loudness);
	const scope = effectScope();
	scope.run(() => useChime(chime, level));
	return {
		scope,
		level,
		say: async (value: Chime | null) => {
			chime.value = value;
			await nextTick();
		},
	};
}

describe("the chime of an interrupt", () => {
	it("plays each time the core says, and stops when it is over", async () => {
		const { say, scope } = listen();
		await say({ seq: 1 });
		const once = FakeAudioContext.notes;
		expect(once).toBeGreaterThan(0);
		await say({ seq: 2 });
		expect(FakeAudioContext.notes).toBe(2 * once);
		expect(FakeAudioContext.open).toBe(1);
		await say(null);
		expect(FakeAudioContext.open).toBe(0);
		scope.stop();
	});

	it("is as loud as notifications are just then, and silent at 0", async () => {
		const soft = listen(0.5);
		await soft.say({ seq: 1 });
		expect(FakeAudioContext.level).toBe(0.5);
		// A voice assistant listens while it sounds.
		soft.level.value = 0.125;
		await nextTick();
		expect(FakeAudioContext.level).toBe(0.125);
		FakeAudioContext.notes = 0;
		const none = listen(0);
		await none.say({ seq: 1 });
		expect(FakeAudioContext.notes).toBe(0);
		for (const l of [soft, none]) l.scope.stop();
		expect(FakeAudioContext.open).toBe(0);
	});

	it("does without a sound output", async () => {
		vi.stubGlobal("AudioContext", function () {
			throw new Error("no output");
		});
		const { say, scope } = listen();
		await say({ seq: 1 });
		await say(null);
		scope.stop();
	});

	it("sounds in the app for an interrupt, and not for a notice", async () => {
		const { core } = await mountApp();
		const raise = async (urgency: string) => {
			const by = { channel: "ui", source: "test" } as const;
			await core.invoke("notify.raise", { urgency, title: "Front door" }, by);
			await settle();
		};
		await raise("notice");
		expect(FakeAudioContext.notes).toBe(0);
		await raise("interrupt");
		expect(FakeAudioContext.notes).toBeGreaterThan(0);
	});
});
