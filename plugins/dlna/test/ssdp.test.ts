import { EventEmitter } from "node:events";
import type { Socket } from "node:dgram";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseCidr4 } from "../src/access";
import { Ssdp, SSDP_ADDRESS, SSDP_PORT, targets } from "../src/ssdp";

/** A fake UDP socket: records memberships and what is sent where. */
class FakeSocket extends EventEmitter {
	sent: Array<{ text: string; port: number; address: string; via?: string }> =
		[];
	memberships: string[] = [];
	via?: string;
	failJoin = new Set<string>();
	failTtl = false;
	failVia = false;
	closed = false;
	bind(_port: number, cb: () => void) {
		cb();
	}
	addMembership(_group: string, address: string) {
		if (this.failJoin.has(address)) throw new Error("EADDRNOTAVAIL");
		this.memberships.push(address);
	}
	setMulticastTTL() {
		if (this.failTtl) throw new Error("EINVAL");
	}
	setMulticastInterface(address: string) {
		if (this.failVia) throw new Error("gone");
		this.via = address;
	}
	send(text: string, port: number, address: string) {
		this.sent.push({ text, port, address, via: this.via });
	}
	close() {
		if (this.closed) throw new Error("closed");
		this.closed = true;
	}
}

const lan = {
	name: "eth0",
	address: "192.168.1.10",
	cidr: parseCidr4("192.168.1.0/24")!,
};
const wifi = {
	name: "wlan0",
	address: "10.0.0.5",
	cidr: parseCidr4("10.0.0.0/24")!,
};
const SEARCH = (st: string, mx = 2) =>
	`M-SEARCH * HTTP/1.1\r\nHOST: ${SSDP_ADDRESS}:${SSDP_PORT}\r\nMAN: "ssdp:discover"\r\nMX: ${mx}\r\nST: ${st}\r\n\r\n`;

let socket: FakeSocket;
let logs: Array<[string, string, unknown]>;
const make = (o: Partial<ConstructorParameters<typeof Ssdp>[0]> = {}): Ssdp =>
	new Ssdp({
		uuid: "u-1",
		port: 49152,
		maxAge: 1800,
		interfaces: () => [lan, wifi],
		senderAllowed: (a) => !a.endsWith(".66"),
		log: (level, message, data) => logs.push([level, message, data]),
		socket: () => socket as unknown as Socket,
		random: () => 0.5,
		...o,
	});

beforeEach(() => {
	vi.useFakeTimers();
	socket = new FakeSocket();
	logs = [];
});
afterEach(() => vi.useRealTimers());

describe("SSDP discovery", () => {
	it("joins the group on each interface and announces on each, then every max-age / 3", async () => {
		const ssdp = make();
		expect(await ssdp.start()).toEqual([]);
		expect(socket.memberships).toEqual(["192.168.1.10", "10.0.0.5"]);
		const n = targets("u-1").length;
		expect(socket.sent).toHaveLength(2 * n);
		expect(socket.sent[0]).toMatchObject({
			port: SSDP_PORT,
			address: SSDP_ADDRESS,
			via: "192.168.1.10",
		});
		expect(socket.sent[0]!.text).toContain(
			"LOCATION: http://192.168.1.10:49152/description.xml",
		);
		expect(socket.sent.at(-1)!.text).toContain(
			"LOCATION: http://10.0.0.5:49152/description.xml",
		);
		vi.advanceTimersByTime(600_000);
		expect(socket.sent).toHaveLength(4 * n);
		ssdp.stop();
	});

	it("reports interfaces it could not join, and announces only on the others", async () => {
		socket.failJoin.add("10.0.0.5");
		socket.failTtl = true;
		const ssdp = make();
		expect(await ssdp.start()).toEqual(["wlan0"]);
		expect(socket.sent.every((s) => s.via === "192.168.1.10")).toBe(true);
		ssdp.stop();
	});

	it("answers a search after a delay within MX, on the interface it came in on", async () => {
		const ssdp = make();
		await ssdp.start();
		socket.sent = [];
		socket.emit("message", Buffer.from(SEARCH("upnp:rootdevice", 4)), {
			address: "10.0.0.20",
			port: 50000,
		});
		vi.advanceTimersByTime(1999);
		expect(socket.sent).toHaveLength(0);
		vi.advanceTimersByTime(1);
		expect(socket.sent).toHaveLength(1);
		expect(socket.sent[0]).toMatchObject({ port: 50000, address: "10.0.0.20" });
		expect(socket.sent[0]!.text).toMatch(/^HTTP\/1\.1 200 OK/);
		expect(socket.sent[0]!.text).toContain(
			"LOCATION: http://10.0.0.5:49152/description.xml",
		);
		expect(socket.sent[0]!.text).toContain("ST: upnp:rootdevice");
		ssdp.stop();
	});

	it("does not answer refused senders, other networks or other datagrams", async () => {
		const ssdp = make();
		await ssdp.start();
		socket.sent = [];
		ssdp.receive(SEARCH("ssdp:all"), "192.168.1.66", 1);
		ssdp.receive(SEARCH("ssdp:all"), "172.16.0.9", 1);
		ssdp.receive("NOTIFY * HTTP/1.1\r\n\r\n", "192.168.1.20", 1);
		vi.advanceTimersByTime(10_000);
		expect(socket.sent).toHaveLength(0);
		ssdp.stop();
	});

	it("logs socket errors without stopping", async () => {
		const ssdp = make();
		await ssdp.start();
		socket.emit("error", new Error("EPERM"));
		expect(logs).toEqual([["warn", "SSDP socket error", { error: "EPERM" }]]);
		ssdp.stop();
	});

	it("says byebye on stop, stops announcing, and sends nothing after", async () => {
		socket.failVia = true;
		const ssdp = make();
		await ssdp.start();
		socket.sent = [];
		ssdp.stop();
		const n = targets("u-1").length;
		expect(socket.sent).toHaveLength(2 * n);
		expect(socket.sent.every((s) => s.text.includes("NTS: ssdp:byebye"))).toBe(
			true,
		);
		expect(socket.closed).toBe(true);
		vi.advanceTimersByTime(600_000);
		ssdp.receive(SEARCH("ssdp:all"), "192.168.1.20", 1);
		vi.advanceTimersByTime(10_000);
		expect(socket.sent).toHaveLength(2 * n);
		// A second stop does not throw on the closed socket.
		expect(() => ssdp.stop()).not.toThrow();
	});
});
