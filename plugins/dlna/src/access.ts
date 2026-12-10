/**
 * Who may cast (D1), and which URLs the plugin may fetch (DLNA plugin document "Security and
 * privacy"). IPv4 only, like the rest of the plugin in v1.
 */
import { isIP } from "node:net";
import type { NetworkInterfaceInfo } from "node:os";

export interface Cidr4 {
	base: number;
	bits: number;
}

export function ipv4(address: string): number | null {
	const a = address.replace(/^::ffff:/i, "");
	if (isIP(a) !== 4) return null;
	return a.split(".").reduce((n, p) => (n << 8) + Number(p), 0) >>> 0;
}

export function parseCidr4(text: string): Cidr4 | null {
	const [addr, prefix] = text.trim().split("/");
	const base = ipv4(addr ?? "");
	const bits = prefix === undefined ? 32 : Number(prefix);
	if (base === null || !Number.isInteger(bits) || bits < 0 || bits > 32)
		return null;
	const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
	return { base: (base & mask) >>> 0, bits };
}

export function inCidr4(address: string, c: Cidr4): boolean {
	const a = ipv4(address);
	if (a === null) return false;
	const mask = c.bits === 0 ? 0 : (0xffffffff << (32 - c.bits)) >>> 0;
	return (a & mask) >>> 0 === c.base;
}

const PRIVATE = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"].map((c) =>
	parseCidr4(c)!,
);

/** The hub's own private IPv4 interfaces, with their subnets. */
export function privateInterfaces(
	interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>,
	only?: string[],
): Array<{ name: string; address: string; cidr: Cidr4 }> {
	const out: Array<{ name: string; address: string; cidr: Cidr4 }> = [];
	for (const [name, infos] of Object.entries(interfaces)) {
		if (only?.length && !only.includes(name)) continue;
		if (/^(docker|br-|veth|virbr|lxc)/.test(name)) continue;
		for (const i of infos ?? []) {
			if (i.family !== "IPv4" || i.internal || !i.cidr) continue;
			if (!PRIVATE.some((p) => inCidr4(i.address, p))) continue;
			const cidr = parseCidr4(i.cidr);
			if (cidr) out.push({ name, address: i.address, cidr });
		}
	}
	return out;
}

/** D1: the hub's own subnets plus listed ones, or only the listed addresses. */
export function senderAllowed(
	address: string,
	rules: { own: Cidr4[]; extra: Cidr4[]; only: Cidr4[] },
): boolean {
	if (rules.only.length) return rules.only.some((c) => inCidr4(address, c));
	return [...rules.own, ...rules.extra].some((c) => inCidr4(address, c));
}

const FORBIDDEN = [
	"0.0.0.0/8",
	"127.0.0.0/8",
	"169.254.0.0/16",
	"224.0.0.0/4",
	"240.0.0.0/4",
].map((c) => parseCidr4(c)!);

/**
 * Whether the plugin may fetch from this address: not loopback, link-local (cloud metadata
 * services), unspecified, multicast, or one of the hub's own addresses. IPv6 literals are refused
 * in v1.
 */
export function fetchAddressAllowed(address: string, own: string[]): boolean {
	if (isIP(address) === 6) return false;
	if (ipv4(address) === null) return false;
	if (own.includes(address)) return false;
	return !FORBIDDEN.some((c) => inCidr4(address, c));
}
