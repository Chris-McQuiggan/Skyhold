import { describe, expect, it, vi } from "vitest";
import { StateTree } from "../src/state";

describe("StateTree", () => {
	it("has the design's state roots", () => {
		const s = new StateTree();
		for (const root of [
			"display",
			"layout",
			"widgets",
			"plugins",
			"timers",
			"notifications",
			"media",
			"presence",
			"settings",
			"health",
		])
			expect(s.get(root)).toEqual({});
		expect(() => s.get("unknown.x")).toThrow();
	});

	it("notifies ancestors, descendants and exact paths only", () => {
		const s = new StateTree();
		const root = vi.fn();
		const leaf = vi.fn();
		const other = vi.fn();
		s.subscribe("widgets", root, { immediate: false });
		s.subscribe("widgets.things.a", leaf, { immediate: false });
		s.subscribe("layout", other, { immediate: false });
		s.set("widgets.things", { a: { id: "a" } });
		expect(root).toHaveBeenCalledOnce();
		expect(leaf).toHaveBeenCalledWith({ id: "a" }, "widgets.things.a");
		expect(other).not.toHaveBeenCalled();
	});

	it("hands out frozen copies that later writes do not change", () => {
		const s = new StateTree();
		const input = { list: [1, 2] };
		s.set("timers.things", input);
		input.list.push(3);
		const value = s.get("timers.things") as { list: number[] };
		expect(value.list).toEqual([1, 2]);
		expect(Object.isFrozen(value.list)).toBe(true);
		s.set("timers.things", { list: [9] });
		expect(value.list).toEqual([1, 2]);
	});

	it("batches notifications", () => {
		const s = new StateTree();
		const fn = vi.fn();
		s.subscribe("media", fn, { immediate: false });
		s.batch(() => {
			s.set("media.a", 1);
			s.set("media.b", 2);
		});
		expect(fn).toHaveBeenCalledOnce();
	});

	it("rejects non-JSON values and survives a failing listener", () => {
		const errors: unknown[] = [];
		const s = new StateTree((e) => errors.push(e));
		expect(() => s.set("media.x", new Map())).toThrow();
		const good = vi.fn();
		s.subscribe(
			"media",
			() => {
				throw new Error("boom");
			},
			{ immediate: false },
		);
		s.subscribe("media", good, { immediate: false });
		s.set("media.y", 1);
		expect(good).toHaveBeenCalled();
		expect(errors).toHaveLength(1);
	});
});
