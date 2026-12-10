import type { InstanceStatus } from "@skyhold/core";
import { describe, expect, it } from "vitest";
import { webInstances } from "../src/admin/hub-services";

const status = (
	instanceId: string,
	pluginId: string,
	names: string[] = [],
): InstanceStatus => ({
	instanceId,
	pluginId,
	status: "ok",
	restarts: 0,
	provides: [],
	queries: [],
	media: false,
	commands: [],
	webWidgets: names.map((name) => ({
		key: "k",
		name,
		startUrl: "https://x.example/",
		scope: { kind: "domain", host: "x.example" },
	})),
});

describe("instances with web widget partitions", () => {
	it("lists running web widget instances and every declarative one, enabled or not", () => {
		const list = webInstances(
			{
				plugins: [
					{ instanceId: "ha", plugin: "home-assistant" },
					{ instanceId: "media", plugin: "jellyfin" },
					{ instanceId: "media-kids", plugin: "jellyfin" },
					{ instanceId: "kids-tv", plugin: "youtube", enabled: false },
				],
			},
			[
				status("ha", "home-assistant"),
				status("media", "jellyfin", ["Jellyfin"]),
				status("media-kids", "jellyfin"),
			],
			{
				"home-assistant": "/app/plugins/home-assistant/dist/plugin.mjs",
				jellyfin: "/app/plugins/jellyfin/dist/plugin.mjs",
				youtube: "/app/plugins/youtube/package.json",
			},
		);
		expect(list).toEqual([
			{ instanceId: "media", plugin: "jellyfin", apps: ["Jellyfin"] },
			{ instanceId: "kids-tv", plugin: "youtube", apps: [] },
		]);
	});
});
