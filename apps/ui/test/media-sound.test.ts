import { DEFAULT_AUDIO_PROCESSING } from "@skyhold/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetMediaSound } from "../src/mediaSound";
import { fakeState, mountApp, settle } from "./helpers";

/** Enough of Web Audio to see what the graph is set to and how it is wired. */
class FakeParam {
	value = 0;
	setTargetAtTime(v: number) {
		this.value = v;
	}
	setValueAtTime(v: number) {
		this.value = v;
	}
}
class FakeNode {
	readonly outputs = new Set<unknown>();
	constructor(readonly kind: string) {}
	connect(to: unknown) {
		this.outputs.add(to);
		return to;
	}
	disconnect() {
		this.outputs.clear();
	}
}
let contexts: FakeContext[] = [];
let startable = true;
class FakeContext {
	state: AudioContextState = "suspended";
	currentTime = 0;
	destination = new FakeNode("destination");
	gain = Object.assign(new FakeNode("gain"), { gain: new FakeParam() });
	limiter = Object.assign(new FakeNode("limiter"), {
		threshold: new FakeParam(),
		knee: new FakeParam(),
		ratio: new FakeParam(),
		attack: new FakeParam(),
		release: new FakeParam(),
	});
	sources = new Map<HTMLMediaElement, FakeNode>();
	/** Each element's own gain, after the first gain (the boost). */
	elementGains: Array<FakeNode & { gain: FakeParam }> = [];
	private boostMade = false;
	constructor() {
		contexts.push(this);
	}
	createGain() {
		if (!this.boostMade) {
			this.boostMade = true;
			return this.gain;
		}
		const g = Object.assign(new FakeNode("element-gain"), {
			gain: new FakeParam(),
		});
		this.elementGains.push(g);
		return g;
	}
	createDynamicsCompressor() {
		return this.limiter;
	}
	createMediaElementSource(el: HTMLMediaElement) {
		if (this.sources.has(el))
			throw new DOMException("taken", "InvalidStateError");
		const node = new FakeNode("source");
		this.sources.set(el, node);
		return node;
	}
	resume() {
		if (startable) this.state = "running";
		return Promise.resolve();
	}
	close() {
		return Promise.resolve();
	}
}

afterEach(() => {
	resetMediaSound();
	contexts = [];
	startable = true;
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	document.body.innerHTML = "";
});

async function playCast() {
	vi.stubGlobal("AudioContext", FakeContext);
	vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (
		this: HTMLMediaElement,
	) {
		this.dispatchEvent(new Event("play"));
		return Promise.resolve();
	});
	const mounted = await mountApp();
	mounted.core.cast.receive("dlna", "cast.load", {
		ref: "m1",
		mediaClass: "audio",
		sender: "Music",
	});
	mounted.core.cast.transport("play", undefined, "sender");
	await settle();
	await new Promise((r) => setTimeout(r, 0));
	const audio = mounted.wrapper.get("[data-cast-audio]")
		.element as HTMLAudioElement;
	return { ...mounted, audio };
}

describe("the hub's media sound path", () => {
	it("plays a cast through the boost and the limiter, as the admin set them", async () => {
		const { core, audio } = await playCast();
		const ctx = contexts[0]!;
		const source = ctx.sources.get(audio)!;
		const own = ctx.elementGains[0]!;
		expect(source.outputs.has(own)).toBe(true);
		expect(own.outputs.has(ctx.gain)).toBe(true);
		expect(ctx.gain.outputs.has(ctx.limiter)).toBe(true);
		expect(ctx.limiter.outputs.has(ctx.destination)).toBe(true);
		// +9 dB by default, limited at −3 dBFS.
		expect(ctx.gain.gain.value).toBeCloseTo(10 ** (9 / 20));
		expect(ctx.limiter.threshold.value).toBe(-3);
		expect(ctx.limiter.attack.value).toBeCloseTo(0.003);

		core.settings.update({
			audioProcessing: {
				...DEFAULT_AUDIO_PROCESSING,
				gainDb: 12,
				limiter: {
					...DEFAULT_AUDIO_PROCESSING.limiter,
					enabled: false,
				},
			},
		});
		await settle();
		expect(ctx.gain.gain.value).toBeCloseTo(10 ** (12 / 20));
		// Off: the boost goes straight to the output.
		expect(ctx.gain.outputs.has(ctx.destination)).toBe(true);
		expect(ctx.gain.outputs.has(ctx.limiter)).toBe(false);
		core.stop();
	});

	it("gives each element the Media volume times its instance's level (ADR-036)", async () => {
		const { core, audio } = await playCast();
		const own = contexts[0]!.elementGains[0]!;
		expect(own.gain.value).toBe(1);
		expect(audio.volume).toBe(1);
		await core.invoke(
			"audio.volume",
			{ level: 50, category: "media" },
			{ channel: "ui", source: "test" },
		);
		await settle();
		// The cubic volume curve, as the master volume's (ADR-036).
		expect(own.gain.value).toBeCloseTo(0.125);
		fakeState(core, "plugins.instances", { dlna: { level: 160 } });
		await settle();
		expect(own.gain.value).toBeCloseTo(0.2);
		core.stop();
	});

	it("uses the element's volume, at most 1, when it cannot join", async () => {
		startable = false;
		const { core, audio } = await playCast();
		await new Promise((r) => setTimeout(r, 600));
		fakeState(core, "plugins.instances", { dlna: { level: 200 } });
		await core.invoke(
			"audio.volume",
			{ level: 30, category: "media" },
			{ channel: "ui", source: "test" },
		);
		await settle();
		expect(audio.volume).toBeCloseTo(0.054);
		await core.invoke(
			"audio.volume",
			{ level: 90, category: "media" },
			{ channel: "ui", source: "test" },
		);
		await settle();
		expect(audio.volume).toBe(1);
		core.stop();
	});

	it("plays as before when the audio context cannot start", async () => {
		startable = false;
		const { core, audio } = await playCast();
		await new Promise((r) => setTimeout(r, 600));
		expect(contexts[0]!.sources.has(audio)).toBe(false);
		core.stop();
	});

	it("is not something the panel can change", async () => {
		const { core } = await playCast();
		const result = await core.invoke(
			"settings.update",
			{ audioProcessing: DEFAULT_AUDIO_PROCESSING },
			{ channel: "ui", source: "test" },
		);
		expect(result.status).not.toBe("ok");
		core.stop();
	});
});
