import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Following } from "../src/following";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const settle = () => vi.advanceTimersByTimeAsync(0);

/** An entity that can be followed, unless it is refused. */
function entity() {
	const said: Array<(event: string) => void> = [];
	const h = {
		connected: true,
		refuse: null as unknown,
		said,
		stops: 0,
		heard: [] as string[],
		refused: [] as string[],
		says: (event: string) => said.at(-1)!(event),
	};
	const following = new Following<string>({
		connected: () => h.connected,
		subscribe: async (on) => {
			if (h.refuse !== null) throw h.refuse;
			said.push(on);
			return async () => {
				h.stops++;
				throw new Error("unknown subscription");
			};
		},
		hear: (event) => h.heard.push(event),
		refused: (why) => h.refused.push(why),
	});
	return { h, following };
}

describe("following an entity", () => {
	it("begins once the entity is there, and only once", async () => {
		const { h, following } = entity();
		following.follow();
		await settle();
		expect(h.said).toHaveLength(0);
		following.is(true);
		following.is(true);
		await settle();
		following.is(true);
		following.follow();
		h.says("a");
		expect(h.said).toHaveLength(1);
		expect(h.heard).toEqual(["a"]);
	});

	it("begins anew when the entity was away, and hears nothing of what it followed before", async () => {
		const { h, following } = entity();
		following.is(true);
		await settle();
		const old = h.said[0]!;
		following.is(false);
		expect(h.stops).toBe(1);
		following.is(true);
		await settle();
		old("old");
		h.says("new");
		expect(h.heard).toEqual(["new"]);
	});

	it("begins anew after the connection was lost", async () => {
		const { h, following } = entity();
		following.is(true);
		await settle();
		h.connected = false;
		following.leave();
		following.is(true);
		await settle();
		expect(h.said).toHaveLength(1);
		h.connected = true;
		following.follow();
		await settle();
		expect(h.said).toHaveLength(2);
	});

	it("asks again when it was refused, and says why once that goes on", async () => {
		const { h, following } = entity();
		h.refuse = { code: "invalid_entity_id", message: "Not found" };
		following.is(true);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(h.refused).toEqual([]);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(h.refused).toEqual(["invalid_entity_id: Not found"]);
		h.refuse = null;
		await vi.advanceTimersByTimeAsync(10_000);
		expect(h.said).toHaveLength(1);
		// The next time it goes on is told as well.
		following.is(false);
		h.refuse = 3;
		following.is(true);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(h.refused).toEqual(["invalid_entity_id: Not found", "3"]);
	});

	it("does not ask while the entity is away", async () => {
		const { h, following } = entity();
		h.refuse = new Error("starting");
		following.is(true);
		await settle();
		following.is(false);
		h.refuse = null;
		await vi.advanceTimersByTimeAsync(60_000);
		expect(h.said).toHaveLength(0);
	});

	it("stops what was left before it was accepted", async () => {
		const { h, following } = entity();
		following.is(true);
		following.leave();
		await settle();
		expect(h.stops).toBe(1);
	});
});
