/**
 * SSDP discovery (DLNA plugin document "Integration", SSDP): joins 239.255.255.250:1900 on each
 * chosen interface, announces `ssdp:alive` at start and every max-age / 3, answers M-SEARCH after
 * a random delay within MX with a LOCATION on the interface the request arrived on, and says
 * `ssdp:byebye` on a clean stop. IPv4 only. Senders outside the allowed set get no answer.
 */
import { createSocket, type Socket } from "node:dgram";
import { DEVICE_TYPE, SERVICES } from "./upnp";
import { inCidr4, type Cidr4 } from "./access";

export const SSDP_ADDRESS = "239.255.255.250";
export const SSDP_PORT = 1900;
const SERVER = "Linux UPnP/1.0 Skyhold/1 DLNADOC/1.50";

export interface SsdpInterface {
	name: string;
	address: string;
	cidr: Cidr4;
}

/** Every notification type the device announces, with its USN. */
export function targets(uuid: string): Array<{ nt: string; usn: string }> {
	const udn = `uuid:${uuid}`;
	return [
		{ nt: "upnp:rootdevice", usn: `${udn}::upnp:rootdevice` },
		{ nt: udn, usn: udn },
		{ nt: DEVICE_TYPE, usn: `${udn}::${DEVICE_TYPE}` },
		...SERVICES.map((s) => ({ nt: s.type, usn: `${udn}::${s.type}` })),
	];
}

export function notifyMessage(
	kind: "alive" | "byebye",
	t: { nt: string; usn: string },
	location: string,
	maxAge: number,
): string {
	return [
		"NOTIFY * HTTP/1.1",
		`HOST: ${SSDP_ADDRESS}:${SSDP_PORT}`,
		...(kind === "alive"
			? [
					`CACHE-CONTROL: max-age=${maxAge}`,
					`LOCATION: ${location}`,
					`SERVER: ${SERVER}`,
				]
			: []),
		`NT: ${t.nt}`,
		`NTS: ssdp:${kind}`,
		`USN: ${t.usn}`,
		"",
		"",
	].join("\r\n");
}

export function searchResponse(
	t: { nt: string; usn: string },
	location: string,
	maxAge: number,
	date: Date,
): string {
	return [
		"HTTP/1.1 200 OK",
		`CACHE-CONTROL: max-age=${maxAge}`,
		`DATE: ${date.toUTCString()}`,
		"EXT:",
		`LOCATION: ${location}`,
		`SERVER: ${SERVER}`,
		`ST: ${t.nt}`,
		`USN: ${t.usn}`,
		"",
		"",
	].join("\r\n");
}

/** Parse an M-SEARCH; null when the datagram is anything else. */
export function parseSearch(text: string): { st: string; mx: number } | null {
	const lines = text.split(/\r?\n/);
	if (!/^M-SEARCH \* HTTP\/1\.1$/i.test(lines[0]?.trim() ?? "")) return null;
	const h: Record<string, string> = {};
	for (const line of lines.slice(1)) {
		const i = line.indexOf(":");
		if (i > 0)
			h[line.slice(0, i).trim().toUpperCase()] = line.slice(i + 1).trim();
	}
	if (h.MAN?.replace(/"/g, "") !== "ssdp:discover" || !h.ST) return null;
	const mx = Number(h.MX ?? 1);
	return {
		st: h.ST,
		mx: Number.isFinite(mx) ? Math.min(Math.max(mx, 1), 5) : 1,
	};
}

/** The targets an ST asks for; a version-1 device answers ST for its own version only. */
export function matching(
	st: string,
	uuid: string,
): Array<{ nt: string; usn: string }> {
	const all = targets(uuid);
	if (st === "ssdp:all") return all;
	return all.filter((t) => t.nt === st);
}

export interface SsdpOptions {
	uuid: string;
	port: number;
	maxAge: number;
	interfaces: () => SsdpInterface[];
	senderAllowed: (address: string) => boolean;
	log: (
		level: "info" | "warn",
		message: string,
		data?: Record<string, unknown>,
	) => void;
	socket?: () => Socket;
	random?: () => number;
}

export class Ssdp {
	private socket: Socket | null = null;
	private timer: ReturnType<typeof setInterval> | null = null;
	private joined: string[] = [];

	constructor(private readonly o: SsdpOptions) {}

	private location(address: string): string {
		return `http://${address}:${this.o.port}/description.xml`;
	}

	/** Join the group on each interface; returns the interfaces that could not be joined. */
	start(): Promise<string[]> {
		return new Promise((resolve) => {
			const socket =
				this.o.socket?.() ?? createSocket({ type: "udp4", reuseAddr: true });
			this.socket = socket;
			socket.on("message", (msg, rinfo) =>
				this.receive(msg.toString("utf8"), rinfo.address, rinfo.port),
			);
			socket.on("error", (e) =>
				this.o.log("warn", "SSDP socket error", { error: e.message }),
			);
			socket.bind(SSDP_PORT, () => {
				const failed: string[] = [];
				this.joined = [];
				for (const i of this.o.interfaces()) {
					try {
						socket.addMembership(SSDP_ADDRESS, i.address);
						this.joined.push(i.address);
					} catch {
						failed.push(i.name);
					}
				}
				try {
					socket.setMulticastTTL(2);
				} catch {
					// Not fatal.
				}
				this.announce("alive");
				this.timer = setInterval(
					() => this.announce("alive"),
					(this.o.maxAge / 3) * 1000,
				);
				resolve(failed);
			});
		});
	}

	private send(
		text: string,
		port: number,
		address: string,
		via?: string,
	): void {
		const s = this.socket;
		if (!s) return;
		try {
			if (via) s.setMulticastInterface(via);
		} catch {
			// The interface went away.
		}
		s.send(text, port, address);
	}

	private announce(kind: "alive" | "byebye"): void {
		for (const i of this.o.interfaces()) {
			if (!this.joined.includes(i.address)) continue;
			for (const t of targets(this.o.uuid))
				this.send(
					notifyMessage(kind, t, this.location(i.address), this.o.maxAge),
					SSDP_PORT,
					SSDP_ADDRESS,
					i.address,
				);
		}
	}

	receive(text: string, address: string, port: number): void {
		const search = parseSearch(text);
		if (!search || !this.o.senderAllowed(address)) return;
		const iface = this.o.interfaces().find((i) => inCidr4(address, i.cidr));
		if (!iface) return;
		const delay = (this.o.random ?? Math.random)() * search.mx * 1000;
		setTimeout(() => {
			for (const t of matching(search.st, this.o.uuid))
				this.send(
					searchResponse(
						t,
						this.location(iface.address),
						this.o.maxAge,
						new Date(),
					),
					port,
					address,
				);
		}, delay);
	}

	stop(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
		this.announce("byebye");
		try {
			this.socket?.close();
		} catch {
			// Already closed.
		}
		this.socket = null;
	}
}
