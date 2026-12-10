import { describe, expect, it } from "vitest";
import { TONES, isTone, playTone, toneLength } from "../src/overlay/tones";

/** Just enough of a Web Audio context to record what a tone schedules. */
function fakeContext() {
	const oscillators: Array<{
		type: string;
		f: number;
		start: number;
		stop: number;
	}> = [];
	const peaks: number[] = [];
	const param = () => ({
		value: 0,
		setValueAtTime() {},
		linearRampToValueAtTime(v: number) {
			peaks.push(v);
		},
		exponentialRampToValueAtTime() {},
	});
	const node = () => ({ connect: (n: unknown) => n, disconnect() {} });
	const ctx = {
		destination: node(),
		createGain: () => ({ ...node(), gain: param() }),
		createBiquadFilter: () => ({ ...node(), type: "", frequency: param() }),
		createOscillator() {
			const o = {
				...node(),
				type: "sine",
				frequency: param(),
				start(t: number) {
					rec.start = t;
				},
				stop(t: number) {
					rec.stop = t;
				},
			};
			const rec = { type: "", f: 0, start: -1, stop: -1 };
			oscillators.push(rec);
			return new Proxy(o, {
				get: (target, key) => {
					if (key === "type") return target.type;
					return target[key as keyof typeof target];
				},
				set: (target, key, value) => {
					(target as Record<string, unknown>)[key as string] = value;
					if (key === "type") rec.type = value as string;
					return true;
				},
			});
		},
	};
	return { ctx: ctx as unknown as BaseAudioContext, oscillators, peaks };
}

describe("the shipped alarm tones (design 4.5)", () => {
	it("each plays within its length, at no more than its volume", () => {
		for (const id of TONES) {
			const { ctx, oscillators, peaks } = fakeContext();
			const length = playTone(ctx, id, 10, 0.5);
			expect(length).toBe(toneLength(id));
			expect(length).toBeGreaterThan(0.5);
			expect(length).toBeLessThan(3);
			expect(oscillators.length).toBeGreaterThan(0);
			for (const o of oscillators) {
				expect(o.start).toBeGreaterThanOrEqual(10);
				expect(o.stop).toBeLessThanOrEqual(10 + length + 0.1);
			}
			expect(Math.max(...peaks)).toBeLessThanOrEqual(0.5);
		}
	});

	it("keeps the original three beeps as the default", () => {
		const { ctx, oscillators } = fakeContext();
		playTone(ctx, "default", 0, 1);
		expect(oscillators.map((o) => o.start)).toEqual([0, 0.35, 0.7]);
	});

	it("never takes a sounds-folder file for a tone", () => {
		expect(isTone("chime")).toBe(true);
		expect(isTone("chime.mp3")).toBe(false);
		expect(isTone(null)).toBe(false);
	});
});
