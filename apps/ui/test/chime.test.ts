import type { Chime } from "@skyhold/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope, nextTick, ref } from "vue";
import { useChime } from "../src/overlay/chime";
import { mountApp, settle } from "./helpers";

/** A Web Audio stand-in that records the notes started and the loudest peak asked for. */
class FakeAudioContext {
	static notes = 0;
	static peak = 0;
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
	createGain = () => ({
		gain: {
			value: 1,
			setValueAtTime: () => {},
			linearRampToValueAtTime: (v: number) => {
				FakeAudioContext.peak = Math.max(FakeAudioContext.peak, v);
			},
			exponentialRampToValueAtTime: () => {},
		},
		connect: (node: unknown) => node,
		disconnect: () => {},
	});
	createOscillator = () => ({
		type: "sine",
		frequency: { value: 0 },
		connect: (node: unknown) => node,
		start: () => FakeAudioContext.notes++,
		stop: () => {},
	});
}

beforeEach(() => {
	Object.assign(FakeAudioContext, { notes: 0, peak: 0, open: 0 });
	vi.stubGlobal("AudioContext", FakeAudioContext);
});
afterEach(() => {
	vi.unstubAllGlobals();
	document.body.innerHTML = "";
});

function listen(level = 1) {
	const chime = ref<Chime | null>(null);
	const scope = effectScope();
	scope.run(() => useChime(chime, ref(level)));
	return {
		scope,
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

	it("follows the Notifications volume, and is silent at 0", async () => {
		const loud = listen(1);
		await loud.say({ seq: 1 });
		const peak = FakeAudioContext.peak;
		FakeAudioContext.peak = 0;
		const soft = listen(0.5);
		await soft.say({ seq: 1 });
		expect(FakeAudioContext.peak).toBeCloseTo(peak / 2);
		FakeAudioContext.notes = 0;
		const none = listen(0);
		await none.say({ seq: 1 });
		expect(FakeAudioContext.notes).toBe(0);
		for (const l of [loud, soft, none]) l.scope.stop();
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
