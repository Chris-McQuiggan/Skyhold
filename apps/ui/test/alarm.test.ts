import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope, nextTick, ref } from "vue";
import { useAlarm } from "../src/overlay/alarm";

/** A Web Audio stand-in that counts the sounds it starts. */
class FakeAudioContext {
	static started = 0;
	currentTime = 0;
	destination = {};
	resume = () => Promise.resolve();
	createGain = () => ({
		gain: { value: 1 },
		connect: (node: unknown) => node,
		disconnect: () => {},
	});
	createBufferSource = () => ({
		buffer: null,
		connect: (node: unknown) => node,
		start: () => FakeAudioContext.started++,
		stop: () => {},
	});
	decodeAudioData = () => Promise.resolve({ duration: 1 });
}

/** Sound files that arrive only when the test lets them. */
let arrive: Array<() => void> = [];
const settle = async () => {
	for (let i = 0; i < 20; i++) await Promise.resolve();
};

beforeEach(() => {
	FakeAudioContext.started = 0;
	arrive = [];
	vi.stubGlobal("AudioContext", FakeAudioContext);
	vi.stubGlobal(
		"fetch",
		() =>
			new Promise((resolve) =>
				arrive.push(() =>
					resolve({
						ok: true,
						arrayBuffer: () => Promise.resolve(new ArrayBuffer(1)),
					}),
				),
			),
	);
});
afterEach(() => vi.unstubAllGlobals());

describe("the alarm sound", () => {
	it("stays silent when the alarm ends while its sound loads", async () => {
		const active = ref(true);
		const scope = effectScope();
		scope.run(() => useAlarm(active, ref("door.ogg")));
		active.value = false;
		await nextTick();
		arrive.shift()!();
		await settle();
		expect(FakeAudioContext.started).toBe(0);
		scope.stop();
	});

	it("rings once a round when the alarm stops and starts while its sound loads", async () => {
		const active = ref(true);
		const scope = effectScope();
		scope.run(() => useAlarm(active, ref("door.ogg")));
		active.value = false;
		await nextTick();
		active.value = true;
		await nextTick();
		for (const next of arrive.splice(0)) next();
		await settle();
		expect(FakeAudioContext.started).toBe(1);
		active.value = false;
		await nextTick();
		scope.stop();
	});
});
