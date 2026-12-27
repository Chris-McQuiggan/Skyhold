import { checkCameraState } from "@skyhold/sdk";
import { describe, expect, it } from "vitest";
import {
	cameraInfos,
	doorbellNotification,
	parseStillRef,
	rang,
	RingWatch,
} from "../src/doorbell";
import type { HaState } from "../src/mapping";
import { parseSettings } from "../src/settings";

const state = (
	entity_id: string,
	s: string,
	attributes: Record<string, unknown> = {},
): HaState => ({
	entity_id,
	state: s,
	attributes,
	last_changed: "2026-11-23T08:00:00Z",
});

describe("doorbell", () => {
	it("rings on a new event, and on a binary sensor turning on, never on the first state", () => {
		const e = "event.front_door_ding";
		expect(rang(e, undefined, state(e, "2026-11-23T08:00:00.000+00:00"))).toBe(
			false,
		);
		expect(
			rang(
				e,
				state(e, "2026-11-23T08:00:00.000+00:00"),
				state(e, "2026-11-23T08:05:00.000+00:00"),
			),
		).toBe(true);
		expect(rang(e, state(e, "x"), state(e, "unavailable"))).toBe(false);
		const b = "binary_sensor.doorbell";
		expect(rang(b, state(b, "off"), state(b, "on"))).toBe(true);
		expect(rang(b, state(b, "on"), state(b, "on"))).toBe(false);
		expect(rang(b, state(b, "unavailable"), state(b, "on"))).toBe(false);
	});

	it("does not ring again for an old event after the bell was unavailable", () => {
		const e = "event.front";
		const watch = new RingWatch();
		const next = (s: string) => watch.rang(e, state(e, s));
		expect(next("08:00")).toBe(false);
		expect(next("08:05")).toBe(true);
		expect(next("unavailable")).toBe(false);
		expect(next("08:05")).toBe(false);
		expect(next("unavailable")).toBe(false);
		expect(next("unknown")).toBe(false);
		expect(next("08:09")).toBe(true);
		// Unavailable as the plugin starts: the time it comes back with is not a new ring.
		const late = new RingWatch();
		expect(late.rang(e, state(e, "unavailable"))).toBe(false);
		expect(late.rang(e, state(e, "08:05"))).toBe(false);
		// A bell nobody has ever pressed: its first press counts.
		const fresh = new RingWatch();
		expect(fresh.rang(e, state(e, "unknown"))).toBe(false);
		expect(fresh.rang(e, state(e, "08:05"))).toBe(true);
		const b = "binary_sensor.bell";
		expect(watch.rang(b, state(b, "off"))).toBe(false);
		expect(watch.rang(b, state(b, "on"))).toBe(true);
		expect(watch.rang(b, state(b, "unavailable"))).toBe(false);
		expect(watch.rang(b, state(b, "on"))).toBe(false);
	});

	it("raises an interrupt with the first camera and a two-minute downgrade", () => {
		expect(
			doorbellNotification(
				{
					entity: "event.front",
					key: "doorbell",
					cameras: ["camera.door_fluent", "camera.door_clear"],
				},
				"ha",
				"Front door",
			),
		).toEqual({
			key: "doorbell",
			urgency: "interrupt",
			title: "Front door",
			content: { kind: "camera", ref: "ha/camera.door_fluent" },
			interruptPolicy: {
				pauseMedia: true,
				resumeOnDismiss: true,
				downgradeAfterMs: 120_000,
			},
		});
	});

	it("publishes cameras with stills and stream types", () => {
		const cameras = cameraInfos(
			["camera.door", "camera.garden", "camera.door"],
			{
				"camera.door": state("camera.door", "idle", {
					friendly_name: "Door",
					frontend_stream_type: "web_rtc",
				}),
				"camera.garden": state("camera.garden", "unavailable"),
			},
		);
		expect(cameras).toEqual([
			{
				id: "camera.door",
				name: "Door",
				available: true,
				still: "camera.door:still",
				stillSmall: "camera.door:small",
				streams: ["webrtc"],
			},
			{
				id: "camera.garden",
				name: "camera.garden",
				available: false,
				still: "camera.garden:still",
				stillSmall: "camera.garden:small",
			},
		]);
		expect(
			checkCameraState({
				version: 1,
				cameras,
				updatedAt: "2026-01-01T08:00:00Z",
			}),
		).toBeNull();
		expect(parseStillRef("camera.door:still")).toEqual({
			entity: "camera.door",
			small: false,
		});
		expect(parseStillRef("camera.door:small")).toEqual({
			entity: "camera.door",
			small: true,
		});
		expect(parseStillRef("../etc:still")).toBeNull();
	});

	it("shows one view's qualities as one camera, best still second", () => {
		const entities = [
			"camera.garden_fluent",
			"camera.door_clear",
			"camera.door_fluent",
			"camera.door_snapshots_clear",
		];
		const states = Object.fromEntries(
			entities.map((e) => [
				e,
				state(e, "idle", {
					friendly_name: e.slice(7).replaceAll("_", " "),
				}),
			]),
		);
		const cameras = cameraInfos(entities, states);
		expect(cameras).toMatchObject([
			{
				id: "camera.garden_fluent",
				name: "garden",
				still: "camera.garden_fluent:still",
			},
			{
				id: "camera.door_fluent",
				name: "door",
				still: "camera.door_fluent:still",
				stillHigh: "camera.door_clear:still",
			},
			{ id: "camera.door_snapshots_clear", name: "door snapshots" },
		]);
		expect(cameras[0]).not.toHaveProperty("stillHigh");
		expect(
			checkCameraState({
				version: 1,
				cameras,
				updatedAt: "2026-01-01T08:00:00Z",
			}),
		).toBeNull();
		// One quality down: the camera carries on with the other.
		const door = (down: string) =>
			cameraInfos(entities, {
				...states,
				[down]: state(down, "unavailable"),
			}).find((c) => c.id === "camera.door_fluent")!;
		expect(door("camera.door_fluent")).toMatchObject({
			available: true,
			still: "camera.door_clear:still",
		});
		expect(door("camera.door_clear")).not.toHaveProperty("stillHigh");
	});

	it("keeps the id and still of every camera a doorbell names", () => {
		const entities = ["camera.door_fluent", "camera.door_clear"];
		const states = Object.fromEntries(
			entities.map((e) => [e, state(e, "idle")]),
		);
		expect(cameraInfos(entities, states, ["camera.door_clear"])).toMatchObject([
			{ id: "camera.door_clear", still: "camera.door_clear:still" },
		]);
		expect(cameraInfos(entities, states, entities).map((c) => c.id)).toEqual(
			entities,
		);
	});

	it("parses doorbell settings and refuses other domains", () => {
		const s = parseSettings({
			url: "http://ha.local:8123",
			doorbells: [
				{
					entity: "event.front_door_ding",
					key: "doorbell",
					cameras: ["camera.door"],
				},
			],
		});
		expect(s.doorbells).toEqual([
			{
				entity: "event.front_door_ding",
				key: "doorbell",
				cameras: ["camera.door"],
			},
		]);
		expect(() =>
			parseSettings({
				url: "http://ha",
				doorbells: [{ entity: "light.hall" }],
			}),
		).toThrow(/event or binary_sensor/);
	});
});
