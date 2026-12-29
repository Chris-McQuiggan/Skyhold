import { describe, expect, it } from "vitest";
import {
	STATE_SCRIPT,
	seekScript,
	volumeGuardScript,
	volumeScript,
} from "../src/web-views";

/** A page as the volume bridge sees it: media elements and a Web Audio context (ADR-036). */
function page(
	elements: Array<{ src: string; crossOrigin?: string; routed?: boolean }>,
	options: { audio?: "running" | "suspended" | "none" } = {},
) {
	class FakeMedia {
		paused = true;
		volume = 0.8;
		constructor(
			public currentSrc: string,
			public src: string,
			public crossOrigin: string | null,
			public routed: boolean,
		) {}
	}
	const els = elements.map(
		(e) =>
			new FakeMedia(e.src, e.src, e.crossOrigin ?? null, e.routed === true),
	);
	const listeners: Record<string, Array<(e: { target: unknown }) => void>> = {};
	const document = {
		querySelectorAll: () => els,
		addEventListener: (type: string, fn: (e: { target: unknown }) => void) =>
			(listeners[type] ??= []).push(fn),
	};
	/** The page plays an element, or sets its volume, as a page's script would. */
	const fire = (type: string, el: FakeMedia) => {
		for (const fn of listeners[type] ?? []) fn({ target: el });
	};
	const gains: Array<{
		value: number;
		connectedTo: string | null;
		history: number[];
	}> = [];
	const state = { value: options.audio ?? "running" };
	class FakeContext {
		currentTime = 0;
		destination = { name: "destination" };
		get state() {
			return state.value;
		}
		resume() {
			return Promise.resolve();
		}
		createMediaElementSource(el: { routed: boolean }) {
			if (el.routed) throw new Error("InvalidStateError");
			el.routed = true;
			return { connect: () => {} };
		}
		createGain() {
			const g = {
				value: 1,
				connectedTo: null as string | null,
				gain: {
					get value() {
						return g.value;
					},
					set value(v: number) {
						g.value = v;
						g.history.push(v);
					},
					setTargetAtTime: (v: number) => {
						g.value = v;
						g.history.push(v);
					},
				},
				/** Every value the gain was given, in order. */
				history: [] as number[],
				connect: (n: { name?: string }) => {
					g.connectedTo = n.name ?? "limiter";
				},
				disconnect: () => {
					g.connectedTo = null;
				},
			};
			gains.push(g);
			return g;
		}
		createDynamicsCompressor() {
			const p = () => ({ value: 0 });
			return {
				threshold: p(),
				knee: p(),
				ratio: p(),
				attack: p(),
				release: p(),
				connect: () => {},
			};
		}
	}
	const window: Record<string, unknown> = {};
	const run = (ceiling: number) =>
		new Function(
			"window",
			"document",
			"location",
			"AudioContext",
			`return ${volumeScript(ceiling)}`,
		)(
			window,
			document,
			{
				href: "https://www.example.com/watch",
				origin: "https://www.example.com",
			},
			options.audio === "none" ? undefined : FakeContext,
		) as Promise<{ elements: number; gain: number; volume: number }>;
	const guard = (ceiling: number) =>
		new Function(
			"window",
			"document",
			"HTMLMediaElement",
			`return ${volumeGuardScript(ceiling)}`,
		)(window, document, FakeMedia) as void;
	return { els, gains, run, guard, fire, state };
}

describe("the volume bridge (ADR-036)", () => {
	it("routes the page's own media through a gain set to the ceiling, leaving its volume", async () => {
		const p = page([{ src: "blob:https://www.example.com/1" }]);
		expect(await p.run(0.6)).toEqual({ elements: 1, gain: 1, volume: 0 });
		expect(p.gains[0]!.value).toBe(0.6);
		expect(p.gains[0]!.connectedTo).toBe("destination");
		// The page's own volume is untouched.
		expect(p.els[0]!.volume).toBe(0.8);
		// A level above 100 goes through the limiter.
		await p.run(1.5);
		expect(p.gains).toHaveLength(1);
		expect(p.gains[0]!.value).toBe(1.5);
		expect(p.gains[0]!.connectedTo).toBe("limiter");
	});

	it("sets the volume of media it cannot route, capped at 1", async () => {
		const p = page([
			{ src: "https://cdn.other.net/a.mp4" },
			{ src: "https://www.example.com/b.mp3", routed: true },
		]);
		expect(await p.run(1.4)).toEqual({ elements: 2, gain: 0, volume: 2 });
		expect(p.els.map((e) => e.volume)).toEqual([1, 1]);
		await p.run(0.3);
		expect(p.els.map((e) => e.volume)).toEqual([0.3, 0.3]);
	});

	it("routes cross-origin media that asks for CORS", async () => {
		const p = page([
			{ src: "https://cdn.other.net/a.mp4", crossOrigin: "anonymous" },
		]);
		expect(await p.run(0.5)).toMatchObject({ gain: 1 });
	});

	it("holds by volume until its audio context runs, then routes and gives the volume back", async () => {
		const p = page([{ src: "https://www.example.com/a.mp4" }], {
			audio: "suspended",
		});
		expect(await p.run(0.5)).toMatchObject({ gain: 0, volume: 1 });
		expect(p.els[0]!.volume).toBe(0.5);
		p.state.value = "running";
		expect(await p.run(0.5)).toMatchObject({ gain: 1, volume: 0 });
		expect(p.els[0]!.volume).toBe(0.8);
	});

	it("starts a routed gain at the ceiling, never at full", async () => {
		const p = page([{ src: "blob:https://www.example.com/1" }]);
		await p.run(0.3);
		expect(p.gains[0]!.history[0]).toBe(0.3);
		expect(Math.max(...p.gains[0]!.history)).toBe(0.3);
	});

	it("holds a page's media to the ceiling from the moment it plays, before the bridge runs", async () => {
		const p = page([
			{ src: "blob:https://www.example.com/1" },
			{ src: "https://cdn.other.net/a.mp4" },
		]);
		const [video, other] = p.els;
		// Already playing when the document is ready: held at once.
		other!.paused = false;
		p.guard(0.3);
		expect(other!.volume).toBe(0.3);
		expect(video!.volume).toBe(0.8);
		// Starting to play, then the page turning itself up, are both held.
		p.fire("play", video!);
		expect(video!.volume).toBe(0.3);
		video!.volume = 1;
		p.fire("volumechange", video!);
		expect(video!.volume).toBe(0.3);
		// Once the bridge routes it through its gain, the page's own volume is given back.
		expect(await p.run(0.3)).toEqual({ elements: 2, gain: 1, volume: 1 });
		expect(video!.volume).toBe(1);
		expect(p.gains[0]!.value).toBe(0.3);
		// After that the guard leaves the routed one alone, and follows a new ceiling for the other.
		video!.volume = 0.9;
		p.fire("volumechange", video!);
		expect(video!.volume).toBe(0.9);
		p.guard(0.1);
		expect(other!.volume).toBe(0.1);
	});

	it("lets a page that started while the hub was quieter be as loud as it asked for, before the bridge runs", async () => {
		const p = page([{ src: "blob:https://www.example.com/1" }]);
		const video = p.els[0]!;
		const guard = (ceiling: number) => {
			p.guard(ceiling);
			p.fire("volumechange", video);
			return video.volume;
		};
		video.paused = false;
		expect(guard(0.03)).toBe(0.03);
		expect(guard(0.3)).toBe(0.3);
		expect(guard(0)).toBe(0);
		// Never louder than the page wants to be.
		expect(guard(1)).toBe(0.8);
		video.volume = 0.2;
		p.fire("volumechange", video);
		expect(guard(0.1)).toBe(0.1);
		expect(guard(1)).toBe(0.2);
		guard(0.1);
		await p.run(0.1);
		expect(video.volume).toBe(0.2);
	});

	it("remembers what a page asked for while its volume is held by the bridge", async () => {
		const p = page([{ src: "https://www.example.com/a.mp4" }], {
			audio: "suspended",
		});
		const video = p.els[0]!;
		video.paused = false;
		for (const ceiling of [0.5, 0.05, 0.5]) {
			p.guard(ceiling);
			await p.run(ceiling);
			p.fire("volumechange", video);
			expect(video.volume).toBe(ceiling);
		}
		p.state.value = "running";
		await p.run(0.5);
		expect(video.volume).toBe(0.8);
	});

	it("reports no elements when the page has none, so the shell mutes it", async () => {
		expect(await page([]).run(1)).toEqual({ elements: 0, gain: 0, volume: 0 });
	});

	it("keeps the ceiling within 0 to 2", () => {
		expect(volumeScript(5)).toMatch(/\}\)\(2\)$/);
		expect(volumeScript(-1)).toMatch(/\}\)\(0\)$/);
		expect(volumeScript(Number.NaN)).toMatch(/\}\)\(1\)$/);
	});
});

describe("the media bridge's seek (ADR-022)", () => {
	const run = (
		els: Array<{
			paused: boolean;
			ended?: boolean;
			currentTime: number;
			duration: number;
		}>,
		to: { seconds?: number; relative?: number },
	) =>
		new Function("document", `return ${seekScript(to)}`)({
			querySelectorAll: () => els,
		}) as boolean;

	it("moves the playing element to a place, or by an amount, within its length", () => {
		const els = [
			{ paused: true, currentTime: 0, duration: 100 },
			{ paused: false, currentTime: 30, duration: 100 },
		];
		expect(run(els, { seconds: 60 })).toBe(true);
		expect(els[1]!.currentTime).toBe(60);
		expect(run(els, { seconds: 0, relative: -90 })).toBe(true);
		expect(els[1]!.currentTime).toBe(0);
		expect(run(els, { seconds: 500 })).toBe(true);
		expect(els[1]!.currentTime).toBe(100);
		expect(els[0]!.currentTime).toBe(0);
	});

	it("moves a paused element that had played, and says when there is none", () => {
		const paused = [{ paused: true, currentTime: 12, duration: 100 }];
		expect(run(paused, { relative: 10 })).toBe(true);
		expect(paused[0]!.currentTime).toBe(22);
		expect(run([], { seconds: 5 })).toBe(false);
	});
});

describe("what the media bridge reports as playing (ADR-022)", () => {
	type El = {
		tagName: string;
		paused: boolean;
		ended?: boolean;
		muted: boolean;
		volume: number;
		currentTime: number;
		videoWidth: number;
	};
	const state = (els: El[]) =>
		new Function("document", "navigator", `return ${STATE_SCRIPT}`)(
			{ querySelectorAll: () => els },
			{},
		) as { media: string; position?: number };
	const video = (o: Partial<El>): El => ({
		tagName: "VIDEO",
		paused: false,
		muted: false,
		volume: 1,
		currentTime: 5,
		videoWidth: 640,
		...o,
	});

	it("ignores a muted autoplay preview, but keeps a video its viewer muted", () => {
		delete (globalThis as { __fhHeard?: unknown }).__fhHeard;
		const preview = video({ muted: true, currentTime: 3 });
		expect(state([preview]).media).toBe("none");
		const watched = video({ currentTime: 40 });
		expect(state([preview, watched])).toMatchObject({
			media: "playing",
			position: 40,
		});
		// Muted with the page's own button: still what is playing.
		watched.muted = true;
		expect(state([preview, watched])).toMatchObject({
			media: "playing",
			position: 40,
		});
	});
});
