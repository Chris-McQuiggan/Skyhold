import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope, nextTick, ref } from "vue";
import { useAlarm } from "../src/overlay/alarm";

/** A Web Audio stand-in that counts the sounds it starts. */
class FakeAudioContext {
	static started = 0;
	static opened = 0;
	static closed = 0;
	/** Its output has gone: the clock stands still. */
	static stalled = false;
	private time = 0;
	constructor() {
		FakeAudioContext.opened++;
	}
	get currentTime() {
		return FakeAudioContext.stalled ? this.time : ++this.time;
	}
	destination = {};
	resume = () => Promise.resolve();
	close = () => {
		FakeAudioContext.closed++;
		return Promise.resolve();
	};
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
	Object.assign(FakeAudioContext, {
		started: 0,
		opened: 0,
		closed: 0,
		stalled: false,
	});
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

	it("opens a new context when the output went, or the outputs changed, while it rings", async () => {
		vi.useFakeTimers();
		const devices = new EventTarget();
		vi.stubGlobal("navigator", { mediaDevices: devices });
		const active = ref(true);
		const scope = effectScope();
		scope.run(() => useAlarm(active, ref("door.ogg")));
		arrive.shift()!();
		await settle();
		const round = async () => {
			await vi.advanceTimersByTimeAsync(2_000);
			await settle();
		};
		await round();
		expect(FakeAudioContext.opened).toBe(1);
		// The display's sound went with it: the clock stops.
		FakeAudioContext.stalled = true;
		await round();
		expect({ ...FakeAudioContext }).toMatchObject({ opened: 2, closed: 1 });
		FakeAudioContext.stalled = false;
		await round();
		expect(FakeAudioContext.opened).toBe(2);
		devices.dispatchEvent(new Event("devicechange"));
		await round();
		expect({ ...FakeAudioContext }).toMatchObject({ opened: 3, closed: 2 });
		expect(FakeAudioContext.started).toBe(5);
		active.value = false;
		await nextTick();
		scope.stop();
		vi.useRealTimers();
	});
});
