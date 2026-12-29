import { afterEach, describe, expect, it, vi } from "vitest";
import { failure } from "../src/widgets/cast/useCastPlayback";
import { mountApp, settle } from "./helpers";

afterEach(() => {
	vi.restoreAllMocks();
	document.body.innerHTML = "";
});

describe("cast session in the renderer (DLNA plugin)", () => {
	it("plays an audio cast in the background player and shows it in Now playing", async () => {
		const { wrapper, core } = await mountApp();
		core.cast.receive("dlna", "cast.load", {
			ref: "m1",
			mediaClass: "audio",
			title: "Radio",
			sender: "Kitchen phone",
		});
		core.cast.transport("play", undefined, "sender");
		await settle();
		const audio = wrapper.get("[data-cast-audio]").element as HTMLAudioElement;
		expect(audio.getAttribute("src")).toMatch(/_media\/dlna\/m1$/);
		const np = wrapper.find("[data-cast-now-playing]");
		expect(np.exists()).toBe(true);
		expect(np.text()).toContain("Radio");
		expect(np.text()).toContain("Playing from Kitchen phone");
		core.cast.transport("stop", undefined, "sender");
		await settle();
		expect(wrapper.find("[data-cast-now-playing]").exists()).toBe(false);
		core.stop();
	});

	it("opens the Media widget for a picture", async () => {
		const { wrapper, core } = await mountApp();
		core.cast.receive("dlna", "cast.load", {
			ref: "p1",
			mediaClass: "image",
			title: "Snapshot",
			sender: "Home Assistant",
		});
		core.cast.transport("play", undefined, "sender");
		expect(core.cast.current()).toMatchObject({ widgetId: expect.any(String) });
		for (
			let i = 0;
			i < 10 && !wrapper.find("[data-cast-widget]").exists();
			i++
		) {
			await new Promise((r) => setTimeout(r, 20));
			await settle();
		}
		const widget = wrapper.find("[data-cast-widget]");
		expect(widget.exists()).toBe(true);
		expect(widget.find("img").attributes("src")).toMatch(/_media\/dlna\/p1$/);
		expect(widget.text()).toContain("Playing from Home Assistant");
		core.stop();
	});

	it("shows a video's seek bar once its length is known, and the Media volume in full", async () => {
		const { wrapper, core } = await mountApp();
		core.cast.receive("dlna", "cast.load", {
			ref: "v1",
			mediaClass: "video",
			sender: "Phone",
			maxVolume: 60,
		});
		core.cast.transport("play", undefined, "sender");
		for (
			let i = 0;
			i < 20 && !wrapper.find("[data-cast-volume]").exists();
			i++
		) {
			await new Promise((r) => setTimeout(r, 20));
			await settle();
		}
		// The panel may go above the cap a sender is held to (ADR-036).
		expect(wrapper.get("[data-cast-volume]").attributes("max")).toBe("100");
		expect(wrapper.find("[data-cast-seek]").exists()).toBe(false);
		core.cast.report({
			generation: core.cast.current()!.generation,
			state: "playing",
			positionSec: 5,
			durationSec: 100,
		});
		await settle();
		await wrapper.get("[data-cast-seek] input").setValue("42");
		await settle();
		expect(core.cast.current()!.seek).toMatchObject({ seconds: 42 });
		core.stop();
	});

	it("mutes a video beside its volume, and shows what its sender muted", async () => {
		const { wrapper, core } = await mountApp();
		core.cast.receive("dlna", "cast.load", {
			ref: "v1",
			mediaClass: "video",
			sender: "Phone",
		});
		core.cast.transport("play", undefined, "sender");
		const mute = () => wrapper.find("[data-cast-widget] [data-media-mute]");
		for (let i = 0; i < 20 && !mute().exists(); i++) {
			await new Promise((r) => setTimeout(r, 20));
			await settle();
		}
		const video = wrapper.get("[data-cast-widget] video")
			.element as HTMLVideoElement;
		expect(mute().attributes("aria-label")).toBe("Mute");
		await mute().trigger("click");
		await settle();
		expect(core.cast.current()).toMatchObject({ muted: true });
		expect(video.muted).toBe(true);
		expect(mute().attributes("aria-label")).toBe("Turn the sound on");
		core.cast.receive("dlna", "cast.volume", { muted: false });
		await settle();
		expect(video.muted).toBe(false);
		expect(mute().attributes("aria-label")).toBe("Mute");
		core.stop();
	});

	it("asks about a new sender on the panel, and passes the answer back", async () => {
		const { wrapper, core } = await mountApp();
		const answer = core.cast.authorise("dlna", {
			sender: "Phone",
			address: "192.168.1.9",
		});
		await settle();
		const ask = wrapper.get('[data-cast-prompt="authorise"]');
		expect(ask.text()).toContain("Phone (192.168.1.9)");
		await ask.get('[data-cast-answer="block"]').trigger("click");
		expect(await answer).toBe("block");
		await settle();
		expect(wrapper.find("[data-cast-prompt]").exists()).toBe(false);
		core.stop();
	});

	it("names a sender known only by its address once", async () => {
		const { wrapper, core } = await mountApp();
		void core.cast.authorise("dlna", {
			sender: "192.168.1.9",
			address: "192.168.1.9",
		});
		await settle();
		expect(wrapper.get('[data-cast-prompt="authorise"]').text()).toContain(
			"Play from 192.168.1.9?",
		);
		core.stop();
	});

	it("names what each place would replace when every place is in use", async () => {
		const { wrapper, core } = await mountApp();
		const ui = { channel: "ui", source: "ui" } as const;
		for (const [type, zone] of [
			["lists", "adult"],
			["draw", "shared"],
		]) {
			const r = await core.invoke<{ widgetId: string }>(
				"widget.open",
				{ type, target: { zone } },
				ui,
			);
			if (r.status === "ok") core.widgets.hold(r.value.widgetId, true);
		}
		await settle();
		core.cast.receive("dlna", "cast.load", {
			ref: "v1",
			mediaClass: "video",
			sender: "Phone",
		});
		core.cast.transport("play", undefined, "sender");
		await settle();
		const ask = wrapper.get('[data-cast-prompt="busy"]');
		expect(ask.text()).toContain("In place of Draw (in use)");
		await ask.get('[data-cast-answer="sound"]').trigger("click");
		await settle();
		const audio = wrapper.get("[data-cast-audio]").element as HTMLAudioElement;
		expect(audio.getAttribute("src")).toMatch(/_media\/dlna\/v1$/);
		core.stop();
	});

	it("keeps playing when a pause or a new item interrupts the start", async () => {
		// Chromium rejects a pending play() with AbortError when pause() or load() interrupts it.
		const play = vi
			.spyOn(HTMLMediaElement.prototype, "play")
			.mockRejectedValue(new DOMException("interrupted", "AbortError"));
		const { core } = await mountApp();
		const report = vi.spyOn(core.cast, "report");
		core.cast.receive("dlna", "cast.load", {
			ref: "m1",
			mediaClass: "audio",
			sender: "Music",
		});
		core.cast.transport("play", undefined, "sender");
		await settle();
		expect(play).toHaveBeenCalled();
		const cast = core.state.get("media.cast")!;
		expect(cast.desired).toBe("playing");
		expect(cast.error).toBeUndefined();
		expect(report.mock.calls.some(([r]) => r.error !== undefined)).toBe(false);
		core.stop();
	});

	it("stops a cast that cannot play, and says why", async () => {
		vi.spyOn(HTMLMediaElement.prototype, "play").mockRejectedValue(
			new DOMException("No supported source", "NotSupportedError"),
		);
		const { core } = await mountApp();
		core.cast.receive("dlna", "cast.load", {
			ref: "m1",
			mediaClass: "audio",
			sender: "Music",
		});
		core.cast.transport("play", undefined, "sender");
		await settle();
		const cast = core.state.get("media.cast")!;
		expect(cast.desired).toBe("stopped");
		expect(cast.error).toBe(
			"The hub could not play this (NotSupportedError: No supported source)",
		);
		core.stop();
	});
});

describe("cast failure reasons", () => {
	it("names a media error's kind and the browser's words", () => {
		expect(failure({ code: 2, message: "net::ERR_FAILED" })).toBe(
			"The hub could not play this (network: net::ERR_FAILED)",
		);
		expect(failure({ code: 4, message: "" })).toBe(
			"The hub could not play this (unsupported)",
		);
		expect(failure(null)).toBe("The hub could not play this");
		expect(failure({ code: 3, message: "x".repeat(300) })).toHaveLength(200);
	});
});
