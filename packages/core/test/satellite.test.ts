import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	MemoryDocumentStore,
	type CoreOptions,
	type SatelliteLink,
	type SatelliteReport,
} from "../src";
import { inProcessLauncher } from "../src/plugins/in-process";
import { addPlugin, assistant, makeCore, ui } from "./helpers";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const settle = (ms = 5) => vi.advanceTimersByTimeAsync(ms);
const seconds = (n: number) => vi.advanceTimersByTimeAsync(n * 1000);
const IDLE: SatelliteReport = {
	ready: true,
	muted: false,
	state: "idle",
	ringing: false,
};

function setup(options: CoreOptions = {}) {
	const asked: string[] = [];
	const link: SatelliteLink = {
		listen: () => asked.push("listen"),
		stop: () => asked.push("stop"),
		hush: () => asked.push("hush"),
		mute: (muted) => asked.push(muted ? "mute" : "unmute"),
		apply: () => {},
	};
	const core = makeCore(options);
	core.satellite.attach(link);
	/** The satellite does this from now on. */
	const does = (patch: Partial<SatelliteReport> = {}) =>
		core.satellite.tell({ ...IDLE, ...patch });
	does();
	return {
		core,
		link,
		does,
		/** What was asked of it since the last time. */
		asked: () => asked.splice(0),
		shown: () => core.state.get("presence.assistant"),
		view: () => core.state.get("presence.satellite"),
		loud: () => core.state.get("settings.loudness"),
	};
}

describe("the hub's own voice satellite (ADR-048)", () => {
	it("is nowhere to be seen where there is none", async () => {
		const core = makeCore();
		expect(core.state.get("presence.satellite")).toBeNull();
		expect(core.state.get("presence.assistant")).toBeNull();
		core.satellite.tell({ ...IDLE, state: "listening" });
		expect(core.state.get("presence.assistant")).toBeNull();
		expect(
			await core.invoke("satellite.microphone", { on: false }, ui),
		).toMatchObject({ status: "failed", code: "unavailable" });
		core.stop();
	});

	it("shows what it does, with any assistant", async () => {
		const { core, does, shown, view } = setup();
		expect(view()).toEqual({ ready: true, microphone: true });
		expect(shown()).toEqual({ state: "idle" });
		does({ state: "listening" });
		does({ state: "thinking", heard: "is the door locked" });
		expect(shown()).toEqual({
			state: "thinking",
			words: { heard: "is the door locked" },
		});
		does({
			state: "speaking",
			heard: "is the door locked",
			said: "Yes, it is.",
		});
		does({ heard: "is the door locked", said: "Yes, it is." });
		expect(shown()?.words?.said).toBe("Yes, it is.");
		await seconds(6);
		expect(shown()).toEqual({ state: "idle" });
		does({ ready: false });
		expect(shown()).toEqual({ state: "idle", lost: true });
		expect(view()).toEqual({ ready: false, microphone: true });
		core.satellite.attach(null);
		expect(shown()).toBeNull();
		expect(view()).toBeNull();
		core.stop();
	});

	it("shows no words while the administrator has them switched off", () => {
		const { core, does, shown } = setup();
		core.settings.update({ assistantWords: false });
		does({ state: "thinking", heard: "hello" });
		expect(shown()).toEqual({ state: "thinking" });
		core.stop();
	});

	it("lowers everything else from the wake word on, but never its own voice", () => {
		const { core, does, loud } = setup();
		does({ state: "listening" });
		expect(loud()).toMatchObject({ media: 0.1, assistant: 1 });
		core.stop();
	});

	it("wakes the display when it listens", async () => {
		const { core, does } = setup();
		await core.invoke("display.sleep", {}, ui);
		expect(core.state.get("display").power).toBe("off");
		does({ state: "listening" });
		await settle();
		expect(core.state.get("display").power).toBe("on");
		core.stop();
	});

	it("is for the panel only", () => {
		const { core } = setup();
		const table = core.commands.exposureTable();
		for (const id of ["listen", "stop", "microphone"])
			expect(table[`satellite.${id}`]).toEqual(["ui"]);
		core.stop();
	});
});

describe("with a voice plugin as well", () => {
	async function both() {
		const speaker = assistant();
		const s = setup({
			pluginLauncher: inProcessLauncher({ assistant: speaker.definition }),
		});
		addPlugin(s.core, "assistant");
		await settle();
		return {
			...s,
			plugin: async (...args: Parameters<typeof speaker.does>) => {
				speaker.does(...args);
				await settle();
			},
			says: async (...args: Parameters<typeof speaker.words>) => {
				speaker.words(...args);
				await settle();
			},
		};
	}

	it("says who answers, and leaves out what comes late", async () => {
		const { core, does, shown, plugin, says } = await both();
		const who = { name: "Verity" };
		await plugin("idle", who);
		does({ state: "listening" });
		await plugin("listening", who);
		does({ state: "speaking", said: "Good evening" });
		expect(shown()).toEqual({
			state: "speaking",
			character: who,
			words: { said: "Good evening" },
		});
		await says({ heard: "hello", said: "Good evening." });
		expect(shown()?.words).toEqual({ heard: "hello", said: "Good evening." });
		does();
		await plugin("speaking", who);
		expect(shown()?.state).toBe("idle");
		await plugin("idle", who);
		// The next exchange starts with nothing of this one.
		does({ state: "listening" });
		expect(shown()?.words).toBeUndefined();
		core.stop();
	});

	it("shows what another satellite in the room does", async () => {
		const { core, does, shown, plugin } = await both();
		await plugin("idle");
		does({ state: "listening" });
		does();
		await seconds(4);
		await plugin("listening");
		expect(shown()?.state).toBe("listening");
		await plugin("speaking");
		expect(shown()?.state).toBe("speaking");
		core.stop();
	});

	it("takes the plugin's word when the satellite cannot be used", async () => {
		const { core, does, shown, plugin } = await both();
		await plugin("idle");
		does({ ready: false });
		await plugin("speaking");
		expect(shown()).toEqual({ state: "speaking" });
		core.stop();
	});
});

describe("a touch", () => {
	it("starts a request, or ends the one going on", async () => {
		const { core, does, asked } = setup();
		await core.invoke("satellite.listen", {}, ui);
		await core.invoke("satellite.stop", {}, ui);
		expect(asked()).toEqual(["listen", "stop"]);
		does({ ready: false });
		expect(await core.invoke("satellite.listen", {}, ui)).toMatchObject({
			code: "unavailable",
		});
		core.stop();
	});

	it("switches the microphone off for good, whatever the satellite says", async () => {
		const store = new MemoryDocumentStore();
		const { core, does, asked, view } = setup({ store });
		core.start();
		await core.invoke("satellite.microphone", { on: false }, ui);
		expect(view()).toEqual({ ready: true, microphone: false });
		expect(asked()).toEqual(["mute"]);
		expect(await core.invoke("satellite.listen", {}, ui)).toMatchObject({
			code: "microphone-off",
		});
		does({ muted: true });
		does({ muted: false });
		does({ muted: false });
		expect(asked()).toEqual(["mute"]);
		expect(view()?.microphone).toBe(false);
		core.stop();

		const again = setup({ store });
		again.core.start();
		again.does({ ready: false });
		again.does();
		expect(again.asked()).toContain("mute");
		expect(again.view()?.microphone).toBe(false);
		await again.core.invoke("satellite.microphone", { on: true }, ui);
		expect(again.view()?.microphone).toBe(true);
		// Switched off in Home Assistant.
		again.does({ muted: true });
		expect(again.view()?.microphone).toBe(false);
		again.core.stop();
	});
});

describe("going on after a reply", () => {
	const waits = { state: "listening", again: true, speech: false } as const;

	it("ends when nobody begins to speak", async () => {
		const { core, does, asked } = setup();
		does({ state: "speaking", said: "It is six." });
		does(waits);
		await seconds(4.9);
		expect(asked()).toEqual([]);
		await seconds(0.2);
		expect(asked()).toEqual(["stop"]);
		core.stop();
	});

	it("never cuts off someone who speaks, or when it cannot tell", async () => {
		const { core, does, asked } = setup();
		does({ state: "speaking" });
		does(waits);
		await seconds(4);
		does({ ...waits, speech: true });
		await seconds(20);
		does({ state: "speaking" });
		does({ state: "listening", again: true });
		await seconds(20);
		// Nor a request that began with the wake word.
		does();
		does({ state: "listening", speech: false });
		await seconds(20);
		expect(asked()).toEqual([]);
		core.stop();
	});

	it("ends at once while the hub plays, but not after a question", async () => {
		const { core, does, asked } = setup();
		vi.spyOn(core.hubPlayer, "playing").mockReturnValue(true);
		const goesOn = async (said: string) => {
			does({ state: "speaking", said });
			does({ ...waits, said });
			await settle();
			const at = asked();
			does();
			return at;
		};
		expect(await goesOn("The light is on.")).toEqual(["stop"]);
		does({ state: "speaking", said: "For how long?" });
		does({ ...waits, said: "For how long?" });
		await seconds(9.9);
		expect(asked()).toEqual([]);
		await seconds(0.2);
		expect(asked()).toEqual(["stop"]);
		core.stop();
	});

	it("gives a question longer", async () => {
		const { core, does, asked } = setup();
		does({ state: "speaking", said: "For how long?" });
		does(waits);
		await seconds(9.9);
		expect(asked()).toEqual([]);
		await seconds(0.2);
		expect(asked()).toEqual(["stop"]);
		core.stop();
	});

	it("waits as long as the assistant says, for that reply only", async () => {
		const speaker = assistant();
		const { core, does, asked } = setup({
			pluginLauncher: inProcessLauncher({ assistant: speaker.definition }),
		});
		addPlugin(core, "assistant");
		await settle();
		expect(speaker.now()?.endsWait).toBe(true);
		does({ state: "listening" });
		does({ state: "thinking" });
		speaker.wait(3000);
		await settle();
		// It asks nothing, whatever it looks like.
		does({ state: "speaking", said: "Anything else?" });
		does(waits);
		await seconds(3.1);
		expect(asked()).toEqual(["stop"]);
		does();
		does({ state: "speaking", said: "It is six." });
		does(waits);
		await seconds(3.1);
		expect(asked()).toEqual([]);
		await seconds(2);
		expect(asked()).toEqual(["stop"]);
		// Without a satellite of its own, the hub ends nothing.
		core.satellite.attach(null);
		await settle(200);
		expect(speaker.now()).not.toHaveProperty("endsWait");
		core.stop();
	});
});

describe("a timer that both have", () => {
	async function ringing() {
		const s = setup();
		const timer = await s.core.invoke(
			"timer.start",
			{ label: "Tea", durationMs: 1000 },
			ui,
		);
		expect(timer.status).toBe("ok");
		await seconds(2);
		s.does({ ringing: true });
		return s;
	}
	const left = (core: ReturnType<typeof makeCore>) =>
		Object.values(core.state.get("timers.items")).length;

	it("is heard from the hub alone, which still lets the satellite speak", async () => {
		const { core, does, loud } = await ringing();
		expect(loud().assistant).toBe(0);
		does({ ringing: true, state: "speaking" });
		expect(loud().assistant).toBe(1);
		core.stop();
	});

	it("is heard from the satellite when the hub has none", () => {
		const { core, does, loud } = setup();
		does({ ringing: true });
		expect(loud().assistant).toBe(1);
		core.stop();
	});

	it("ends on both, by touch or by voice", async () => {
		const touched = await ringing();
		const [id] = Object.keys(touched.core.state.get("timers.items"));
		await touched.core.invoke("timer.dismiss", { timerId: id }, ui);
		expect(touched.asked()).toEqual(["hush"]);
		touched.core.stop();

		const said = await ringing();
		expect(left(said.core)).toBe(1);
		said.core.satellite.stopped();
		await settle();
		expect(left(said.core)).toBe(0);
		said.core.stop();
	});
});
