import { describe, expect, it } from "vitest";
import { makeCore } from "./helpers";

// An app of a web widget type whose plugin instance is deleted, or only turned off, has no type
// while the instance is not running. It is stored, not shown, and sent back with every save.
const orphan = {
	id: "web-yt-other-youtube",
	type: "web-yt-other-youtube",
	name: "yt-other",
};
const withOrphan = (pinnedApps: string[] = []) => {
	const core = makeCore();
	core.settings.restore({
		...core.settings.get(),
		widgets: [orphan],
		pinnedApps,
	} as never);
	return core;
};
const stored = (core: ReturnType<typeof makeCore>) =>
	core.settings.get().widgets.map((w) => w.id);

describe("apps whose plugin is not running", () => {
	it("do not stop other apps from being saved, and are kept", () => {
		const core = withOrphan();
		core.settings.update({
			widgets: [orphan, { id: "lists", type: "lists", name: "Shopping" }],
		});
		expect(stored(core)).toEqual([orphan.id, "lists"]);
	});

	it("keep their place in the dock while other apps are saved", () => {
		const core = withOrphan(["draw", orphan.id]);
		core.settings.update({
			widgets: [orphan, { id: "lists", type: "lists", name: "S" }],
		});
		expect(core.settings.get().pinnedApps).toEqual(["draw", orphan.id]);
		core.settings.update({ pinnedApps: [orphan.id] });
		expect(core.settings.get().pinnedApps).toEqual([orphan.id]);
	});

	it("can be removed, but not changed or added", () => {
		const core = withOrphan();
		for (const bad of [
			[{ ...orphan, name: "Changed" }],
			[orphan, { id: "x", type: "web-nope-site" }],
		])
			expect(() => core.settings.update({ widgets: bad })).toThrow(
				"can be opened",
			);
		expect(() =>
			core.settings.update({ pinnedApps: ["web-nope-site"] }),
		).toThrow();
		core.settings.update({ widgets: [] });
		expect(stored(core)).toEqual([]);
	});

	it("do not stop an instance from being forgotten", () => {
		const core = withOrphan();
		core.settings.restore({
			...core.settings.get(),
			widgets: [
				orphan,
				{
					id: "lists",
					type: "lists",
					sources: { lists: { mode: "all", instances: ["gone", "ha"] } },
				},
			],
		} as never);
		core.configuredWidgets.forgetMissing(["ha", "yt-other"]);
		expect(core.settings.get().widgets[1]!.sources).toEqual({
			lists: { mode: "all", instances: ["ha"] },
		});
	});

	it("go when their instance is no longer configured, with their place in the dock", () => {
		const core = withOrphan(["draw", orphan.id]);
		// Turned off is still configured.
		core.configuredWidgets.forgetMissing(["youtube", "yt-other"]);
		expect(stored(core)).toEqual([orphan.id]);
		core.configuredWidgets.forgetMissing(["youtube"]);
		expect(stored(core)).toEqual([]);
		expect(core.settings.get().pinnedApps).toEqual(["draw"]);
	});

	it("forget a deleted instance named only by chosen items", () => {
		const core = makeCore();
		core.settings.update({
			widgets: [
				{
					id: "commute",
					type: "commute",
					items: {
						"transit.status": [
							{ instance: "gone", id: "a" },
							{ instance: "uk", id: "b" },
						],
					},
				},
			],
		});
		core.configuredWidgets.forgetMissing(["uk"]);
		expect(core.settings.get().widgets[0]!.items).toEqual({
			"transit.status": [{ instance: "uk", id: "b" }],
		});
	});
});
