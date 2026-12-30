import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Registries } from "../src/registries";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function house() {
	const h = {
		entity: [
			{ entity_id: "light.lamp", device_id: "d1" },
			{ entity_id: "light.shelf", device_id: "d1", area_id: "hall" },
			{ entity_id: "light.loose", device_id: null },
		] as unknown[],
		device: [{ id: "d1", name: "Lamp", area_id: "kitchen" }] as unknown[],
		area: [
			{ area_id: "kitchen", name: "Kitchen" },
			{ area_id: "hall", name: "Hall" },
		] as unknown[],
		fails: false,
		onRead: vi.fn(),
		log: vi.fn(),
	};
	const list = vi.fn(async (kind: "entity" | "device" | "area") => {
		if (h.fails) throw { code: "unauthorized", message: "No" };
		return h[kind];
	});
	const registries = new Registries({
		list: list as never,
		onRead: h.onRead,
		log: h.log,
	});
	const areaOf = (id: string) => registries.entities.get(id)?.area_id;
	/** How often they were read. */
	const reads = () => list.mock.calls.length / 3;
	return { h, registries, areaOf, reads };
}

describe("the registries", () => {
	it("say in which area an entity is: its own, else its device's", async () => {
		const { h, registries, areaOf } = house();
		await registries.read();
		expect(["lamp", "shelf", "loose"].map((l) => areaOf(`light.${l}`))).toEqual(
			["kitchen", "hall", undefined],
		);
		expect(registries.areas.get("hall")).toBe("Hall");
		expect(h.onRead).toHaveBeenCalledExactlyOnceWith(h.entity, h.device);
	});

	it("are read again once, a moment after the last of several changes", async () => {
		const { h, registries, areaOf, reads } = house();
		await registries.read();
		h.entity = [{ entity_id: "light.lamp", area_id: "hall" }];
		for (let i = 0; i < 5; i++) {
			registries.changed();
			await vi.advanceTimersByTimeAsync(900);
		}
		expect(reads()).toBe(1);
		await vi.advanceTimersByTimeAsync(100);
		expect(reads()).toBe(2);
		expect(areaOf("light.lamp")).toBe("hall");
		expect(registries.entities.has("light.shelf")).toBe(false);
	});

	it("are tried again when they cannot be read, and that is told once", async () => {
		const { h, registries, areaOf, reads } = house();
		h.fails = true;
		await registries.read();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(reads()).toBe(3);
		expect(h.log.mock.calls).toEqual([
			[
				"Entity registry unavailable; all included entities are shown",
				{ error: "unauthorized: No" },
			],
		]);
		h.fails = false;
		await vi.advanceTimersByTimeAsync(30_000);
		expect(areaOf("light.lamp")).toBe("kitchen");
		// What is known stays.
		h.fails = true;
		registries.changed();
		await vi.advanceTimersByTimeAsync(1_000);
		expect(areaOf("light.lamp")).toBe("kitchen");
		expect(h.log).toHaveBeenLastCalledWith(
			"Entity registry unavailable; what has changed in it is not shown",
			{ error: "unauthorized: No" },
		);
		registries.stop();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(h.log).toHaveBeenCalledTimes(2);
	});
});
