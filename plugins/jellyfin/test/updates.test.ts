import { describe, expect, it, vi } from "vitest";
import type { Connection } from "../src/connection";
import type { LiveTv } from "../src/live-tv";
import { GUIDE_REFRESH_MS } from "../src/live-tv";
import { Updates } from "../src/updates";

/** Intervals run by hand: `tick(ms)` runs each one whose period is `ms`. */
function clock() {
	const timers = new Map<number, { fn: () => void; ms: number }>();
	let next = 1;
	return {
		setInterval: (fn: () => void, ms: number) => {
			timers.set(next, { fn, ms });
			return next++;
		},
		clearInterval: (h: unknown) => void timers.delete(h as number),
		tick: async (ms: number) => {
			for (const t of [...timers.values()]) if (t.ms === ms) t.fn();
			await new Promise((r) => setTimeout(r, 0));
		},
		count: () => timers.size,
	};
}

class FakeSocket {
	static made: FakeSocket[] = [];
	static fail = false;
	readyState = 1;
	sent: string[] = [];
	onmessage?: (e: { data: unknown }) => void;
	onclose?: () => void;
	onerror?: () => void;
	closed = false;
	constructor(public url: string) {
		if (FakeSocket.fail) throw new Error("bad url");
		FakeSocket.made.push(this);
	}
	send(text: string) {
		this.sent.push(text);
	}
	close() {
		this.closed = true;
		this.onclose?.();
	}
	message(m: unknown) {
		this.onmessage?.({ data: typeof m === "string" ? m : JSON.stringify(m) });
	}
}

function setup(over: { socket?: unknown } = {}) {
	FakeSocket.made = [];
	FakeSocket.fail = false;
	const c = clock();
	const errors: string[] = [];
	const conn = {
		api: { socketUrl: () => "ws://jf/socket?api_key=x" },
		down: false,
		notAllowed: false,
		access: () => ({ allowed: true }),
		logError: (what: string) => errors.push(what),
		deps: {
			setInterval: c.setInterval,
			clearInterval: c.clearInterval,
			WebSocket: "socket" in over ? over.socket : FakeSocket,
		},
	} as unknown as Connection & { down: boolean; notAllowed: boolean };
	const tv = {
		available: true,
		publish: vi.fn(),
		scheduledRefresh: vi.fn(),
		refreshGuide: vi.fn(async () => {}),
	} as unknown as LiveTv & { available: boolean };
	const hooks = {
		changed: vi.fn(),
		refreshUser: vi.fn(async () => {}),
		connect: vi.fn(async () => true),
	};
	const updates = new Updates(conn, tv, hooks);
	return { c, conn, tv, hooks, updates, errors };
}

describe("Jellyfin updates", () => {
	it("acts on the socket's notifications, and ignores the rest", async () => {
		const s = setup();
		s.updates.openSocket();
		const ws = FakeSocket.made[0]!;
		expect(ws.url).toBe("ws://jf/socket?api_key=x");
		ws.message({ MessageType: "LibraryChanged" });
		ws.message({ MessageType: "UserDataChanged" });
		expect(s.hooks.changed).toHaveBeenCalledTimes(2);
		ws.message({ MessageType: "UserUpdated" });
		expect(s.hooks.refreshUser).toHaveBeenCalled();
		ws.message({ MessageType: "TimerCreated" });
		await new Promise((r) => setTimeout(r, 0));
		expect(s.tv.refreshGuide).toHaveBeenCalled();
		expect(s.tv.publish).toHaveBeenCalled();
		ws.message({ MessageType: "Sessions" });
		ws.message("not json");
		expect(s.hooks.changed).toHaveBeenCalledTimes(2);
	});

	it("logs a failed user or guide refresh", async () => {
		const s = setup();
		vi.mocked(s.hooks.refreshUser).mockRejectedValueOnce(new Error("x"));
		vi.mocked(s.tv.refreshGuide).mockRejectedValueOnce(new Error("y"));
		s.updates.openSocket();
		FakeSocket.made[0]!.message({ MessageType: "UserUpdated" });
		FakeSocket.made[0]!.message({ MessageType: "SeriesTimerCancelled" });
		await new Promise((r) => setTimeout(r, 0));
		expect(s.errors).toEqual(["Refreshing the user", "Refreshing the guide"]);
	});

	it("keeps the socket alive at half the period the server asks, at least ten seconds", async () => {
		const s = setup();
		s.updates.openSocket();
		const ws = FakeSocket.made[0]!;
		ws.message({ MessageType: "ForceKeepAlive", Data: 2 });
		await s.c.tick(5000);
		expect(ws.sent).toEqual(['{"MessageType":"KeepAlive"}']);
		// A new period replaces the old one.
		ws.message({ MessageType: "ForceKeepAlive", Data: 60 });
		expect(s.c.count()).toBe(1);
		await s.c.tick(30_000);
		ws.readyState = 3;
		await s.c.tick(30_000);
		expect(ws.sent).toHaveLength(2);
		ws.close();
		expect(s.c.count()).toBe(0);
	});

	it("opens no socket without one, without the API, or while down; logs one that fails", () => {
		const none = setup({ socket: null });
		none.updates.openSocket();
		expect(FakeSocket.made).toHaveLength(0);
		const down = setup();
		down.conn.down = true;
		down.updates.openSocket();
		expect(FakeSocket.made).toHaveLength(0);
		const failing = setup();
		FakeSocket.fail = true;
		failing.updates.openSocket();
		expect(failing.errors).toEqual(["Opening the socket"]);
	});

	it("publishes now and next each minute and refreshes the guide on schedule", async () => {
		const s = setup();
		s.updates.schedule();
		await s.c.tick(60_000);
		expect(s.tv.publish).toHaveBeenCalledTimes(1);
		s.tv.available = false;
		await s.c.tick(60_000);
		expect(s.tv.publish).toHaveBeenCalledTimes(1);
		await s.c.tick(GUIDE_REFRESH_MS);
		expect(s.tv.scheduledRefresh).toHaveBeenCalled();
	});

	it("polls: reopens a lost socket, and reconnects once the schedule allows", async () => {
		const s = setup();
		s.updates.schedule();
		await s.c.tick(5 * 60_000);
		expect(FakeSocket.made).toHaveLength(1);
		expect(s.hooks.changed).toHaveBeenCalledTimes(1);
		// With the socket open, the poll does nothing.
		await s.c.tick(5 * 60_000);
		expect(FakeSocket.made).toHaveLength(1);
		s.conn.notAllowed = true;
		await s.c.tick(5 * 60_000);
		expect(s.hooks.connect).toHaveBeenCalledTimes(1);
		s.conn.access = () => ({ allowed: false }) as never;
		await s.c.tick(5 * 60_000);
		expect(s.hooks.connect).toHaveBeenCalledTimes(1);
		s.conn.down = true;
		await s.c.tick(5 * 60_000);
		expect(s.hooks.connect).toHaveBeenCalledTimes(1);
	});

	it("retries a failed start every minute until it connects", async () => {
		const s = setup();
		vi.mocked(s.hooks.connect).mockResolvedValueOnce(false);
		s.updates.retry();
		await s.c.tick(60_000);
		expect(s.c.count()).toBe(1);
		await s.c.tick(60_000);
		expect(s.c.count()).toBe(0);
		expect(s.hooks.connect).toHaveBeenCalledTimes(2);
	});

	it("stops retrying once Jellyfin is down or not allowed", async () => {
		const s = setup();
		s.updates.retry();
		s.conn.down = true;
		await s.c.tick(60_000);
		expect(s.c.count()).toBe(0);
		expect(s.hooks.connect).not.toHaveBeenCalled();
	});

	it("stops every timer and closes the socket", async () => {
		const s = setup();
		s.updates.schedule();
		s.updates.openSocket();
		FakeSocket.made[0]!.message({ MessageType: "ForceKeepAlive", Data: 30 });
		s.updates.stop();
		expect(s.c.count()).toBe(0);
		expect(FakeSocket.made[0]!.closed).toBe(true);
	});
});
