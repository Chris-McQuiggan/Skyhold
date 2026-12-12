import { inProcessLauncher } from "@skyhold/core";
import type { PluginDefinition } from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountApp, settle } from "./helpers";

afterEach(() => {
	vi.unstubAllGlobals();
	document.body.innerHTML = "";
});

function fakeDoorbell(): PluginDefinition {
	return {
		pluginId: "dev-ha",
		version: "0",
		provides: ["camera.stream"],
		media: async () => ({
			contentType: "image/png",
			body: new Uint8Array([137, 80, 78, 71]),
		}),
		start(ctx) {
			ctx.publish("camera.stream", {
				version: 1,
				cameras: [
					{
						id: "camera.door",
						name: "Front door",
						available: true,
						still: "camera.door:still",
					},
				],
				updatedAt: "2026-01-01T08:00:00Z",
			});
			setTimeout(
				() =>
					void ctx.invoke("notify.raise", {
						key: "doorbell",
						urgency: "interrupt",
						title: "Front door",
						content: { kind: "camera", ref: `${ctx.instanceId}/camera.door` },
					}),
				10,
			);
		},
	};
}

describe("doorbell interrupt", () => {
	it("shows the camera's still, and keeps the first one on the unanswered notice", async () => {
		const fetched: string[] = [];
		vi.stubGlobal("fetch", async (url: string) => {
			fetched.push(url);
			return new Response(new Uint8Array([1]), {
				headers: { "content-type": "image/png" },
			});
		});
		// Each still fetched gets its own URL, numbered in the order the camera gave them.
		const numbers = new WeakMap<object, number>();
		let seen = 0;
		vi.stubGlobal(
			"URL",
			Object.assign(URL, {
				createObjectURL: (blob: object) => {
					if (!numbers.has(blob)) numbers.set(blob, ++seen);
					return `blob:still-${numbers.get(blob)}`;
				},
				revokeObjectURL: () => {},
			}),
		);
		const { wrapper, core } = await mountApp({
			pluginLauncher: inProcessLauncher(
				{ "dev-ha": () => fakeDoorbell() },
				{ media: true },
			),
		});
		core.plugins.add({
			instanceId: "ha",
			pluginId: "dev-ha",
			entry: "x",
			settings: {},
			credentials: {},
			grants: ["notify.raise:interrupt"],
			dataDir: "",
		});
		await new Promise((r) => setTimeout(r, 100));
		await settle();
		const camera = wrapper.get(".interrupt__camera");
		expect(camera.get("img").attributes("src")).toBe("blob:still-1");
		expect(fetched[0]).toBe("/_media/ha/camera.door:still");
		// Unanswered, it becomes a notice with the first picture, though the camera refreshed.
		await core.invoke(
			"notify.raise",
			{
				key: "doorbell",
				urgency: "interrupt",
				title: "Front door",
				content: { kind: "camera", ref: "ha/camera.door" },
				interruptPolicy: {
					pauseMedia: true,
					resumeOnDismiss: true,
					downgradeAfterMs: 2_500,
				},
			},
			{ channel: "ui", source: "ui" },
		);
		await new Promise((r) => setTimeout(r, 0));
		for (let i = 0; i < 100 && !wrapper.find(".card__picture").exists(); i++) {
			await new Promise((r) => setTimeout(r, 50));
			await settle();
		}
		expect(wrapper.find(".interrupt").exists()).toBe(false);
		expect(seen).toBeGreaterThan(1);
		expect(wrapper.get(".card__picture").attributes("src")).toBe(
			"blob:still-1",
		);
		// Nothing was playing, so there is nothing to resume.
		expect(wrapper.find("[data-notice-resume]").exists()).toBe(false);
		core.notifications.dismissKey("doorbell");
		await settle();
		expect(wrapper.find(".card__picture").exists()).toBe(false);
		core.stop();
	});
});
