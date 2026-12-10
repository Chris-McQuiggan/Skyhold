import { inProcessLauncher } from "@skyhold/core";
import type { PluginDefinition } from "@skyhold/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { mountApp, settle } from "./helpers";

afterEach(() => {
	document.body.innerHTML = "";
});

const library = (): PluginDefinition => ({
	pluginId: "lib",
	version: "1",
	provides: ["media.library"],
	start(ctx) {
		ctx.publish("media.library", {
			version: 1,
			categories: ["audiobook"],
			features: { searchSources: false },
			updatedAt: "2026-11-26T00:00:00Z",
		});
	},
	queries: {
		"media.item": () => ({
			item: {
				id: "book1",
				kind: "audiobook",
				name: "The Hobbit",
				playable: true,
				durationSec: 3600,
			},
			children: [],
		}),
		"media.tracks": () => ({
			items: [
				{
					id: "book1",
					kind: "audiobook",
					name: "The Hobbit",
					playable: true,
					durationSec: 3600,
				},
			],
		}),
		"media.playback": () => ({
			ref: "s-book1",
			seek: "range",
			durationSec: 3600,
		}),
	},
});

describe("the hub player in the renderer (ADR-030)", () => {
	it("plays through the root audio element and shows skip buttons for spoken word", async () => {
		const { wrapper, core } = await mountApp({
			pluginLauncher: inProcessLauncher({ lib: library }, { media: true }),
		});
		core.plugins.add({
			instanceId: "lib",
			pluginId: "lib",
			entry: "in-process",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: "/tmp/lib",
		});
		for (let i = 0; i < 20 && core.plugins.status("lib")?.status !== "ok"; i++)
			await new Promise((r) => setTimeout(r, 10));
		const r = await core.invoke(
			"media.enqueue",
			{ player: "hub", item: "lib/book1" },
			{ channel: "ui", source: "ui" },
		);
		expect(r.status).toBe("ok");
		await settle();
		const audio = wrapper.get("[data-hub-audio]").element as HTMLAudioElement;
		expect(audio.getAttribute("src")).toMatch(/_media\/lib\/s-book1$/);
		const np = wrapper.find("[data-hub-now-playing]");
		expect(np.exists()).toBe(true);
		expect(np.text()).toContain("The Hobbit");
		expect(np.find('[data-skip="back"]').attributes("aria-label")).toBe(
			"Back 10 s",
		);
		expect(np.find('[data-skip="forward"]').attributes("aria-label")).toBe(
			"Forward 30 s",
		);
		core.stop();
	});
});
