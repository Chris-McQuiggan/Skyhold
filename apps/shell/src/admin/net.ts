/**
 * Address rules for the admin remote (admin remote design "Network access" and "Behind a reverse
 * proxy"). Node.js built-ins only. Addresses are normalised first: IPv4-mapped IPv6 addresses
 * (`::ffff:192.168.1.5`) become IPv4, and IPv6 zone ids are dropped.
 */
import { isIP } from "node:net";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import { message, type HealthMessage } from "@skyhold/core";

export interface Cidr {
	family: 4 | 6;
	bits: bigint;
	prefix: number;
	text: string;
}

export function normaliseAddress(address: string): string {
	let a = address.trim();
	const zone = a.indexOf("%");
	if (zone >= 0) a = a.slice(0, zone);
	const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(a);
	if (mapped) return mapped[1]!;
	return a.toLowerCase();
}

function v4ToBits(a: string): bigint {
	return a
		.split(".")
		.reduce((acc, part) => (acc << 8n) | BigInt(Number(part)), 0n);
}

function v6ToBits(a: string): bigint {
	let text = a;
	// An embedded IPv4 tail (::ffff:1.2.3.4 or 64:ff9b::1.2.3.4).
	// Split at the last colon and test the anchored remainder: an unanchored /(\d+\.…)$/
	// backtracks quadratically on a long run of digits.
	const last = text.lastIndexOf(":");
	const tail = text.slice(last + 1);
	if (/^\d+\.\d+\.\d+\.\d+$/.test(tail)) {
		const v4 = v4ToBits(tail);
		text =
			text.slice(0, last + 1) +
			`${(v4 >> 16n).toString(16)}:${(v4 & 0xffffn).toString(16)}`;
	}
	const [head, rest] = text.split("::") as [string, string | undefined];
	const h = head ? head.split(":") : [];
	const r = rest !== undefined && rest !== "" ? rest.split(":") : [];
	const fill = rest === undefined ? 0 : 8 - h.length - r.length;
	const groups = [...h, ...Array(fill).fill("0"), ...r];
	if (groups.length !== 8) throw new Error("invalid IPv6 address");
	return groups.reduce((acc, g) => (acc << 16n) | BigInt(parseInt(g, 16)), 0n);
}

/** Parse an address into its family and bits, or null when it is not an IP address. */
export function parseAddress(
	address: string,
): { family: 4 | 6; bits: bigint } | null {
	const a = normaliseAddress(address);
	const family = isIP(a);
	if (family === 4) return { family: 4, bits: v4ToBits(a) };
	if (family === 6) return { family: 6, bits: v6ToBits(a) };
	return null;
}

export function parseCidr(text: string): Cidr | null {
	const [addr, prefixText] = text.trim().split("/") as [string, string?];
	const parsed = parseAddress(addr);
	if (!parsed) return null;
	const max = parsed.family === 4 ? 32 : 128;
	const prefix = prefixText === undefined ? max : Number(prefixText);
	if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) return null;
	if (prefixText !== undefined && !/^\d{1,3}$/.test(prefixText)) return null;
	const shift = BigInt(max - prefix);
	return {
		family: parsed.family,
		bits: (parsed.bits >> shift) << shift,
		prefix,
		text: text.trim(),
	};
}

export function inCidr(address: string, cidr: Cidr): boolean {
	const a = parseAddress(address);
	if (!a || a.family !== cidr.family) return false;
	const shift = BigInt((cidr.family === 4 ? 32 : 128) - cidr.prefix);
	return a.bits >> shift === cidr.bits >> shift;
}

/** Private address space (RFC 1918, RFC 4193, link-local, loopback, CGNAT is not included). */
const PRIVATE = [
	"10.0.0.0/8",
	"172.16.0.0/12",
	"192.168.0.0/16",
	"169.254.0.0/16",
	"127.0.0.0/8",
	"fc00::/7",
	"fe80::/10",
	"::1/128",
].map((c) => parseCidr(c)!);

/** Whether every address in the range is private (the range lies inside a private block). */
export function isPrivateRange(cidr: Cidr): boolean {
	return PRIVATE.some(
		(p) =>
			p.family === cidr.family &&
			cidr.prefix >= p.prefix &&
			inCidr(formatBits(cidr.bits, cidr.family), p),
	);
}

function formatBits(bits: bigint, family: 4 | 6): string {
	if (family === 4)
		return [24n, 16n, 8n, 0n].map((s) => String((bits >> s) & 0xffn)).join(".");
	const groups: string[] = [];
	for (let i = 7; i >= 0; i--)
		groups.push(((bits >> BigInt(i * 16)) & 0xffffn).toString(16));
	return groups.join(":");
}

/** Interfaces that are container or VM bridges, left out of `"local"`. */
const BRIDGE = /^(docker|br-|veth|virbr|cni|flannel|podman|lxc|lxd|vnet|tap)/;

/** `"local"`: the subnets of every network interface, plus loopback; container bridges excluded. */
export function localRanges(
	interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): Cidr[] {
	const out: Cidr[] = [parseCidr("127.0.0.0/8")!, parseCidr("::1/128")!];
	for (const [name, infos] of Object.entries(interfaces)) {
		if (BRIDGE.test(name)) continue;
		for (const info of infos ?? []) {
			if (info.internal) continue;
			const c = info.cidr ? parseCidr(info.cidr) : null;
			if (c) out.push(c);
		}
	}
	return out;
}

/** The allowed ranges for `admin.allowFrom`, resolving `"local"` now. */
export function resolveAllowFrom(
	allowFrom: string[],
	local: () => Cidr[] = localRanges,
): Cidr[] {
	const out: Cidr[] = [];
	for (const entry of allowFrom) {
		if (entry === "local") out.push(...local());
		else {
			const c = parseCidr(entry);
			if (c) out.push(c);
		}
	}
	return out;
}

export function allowed(address: string, ranges: Cidr[]): boolean {
	return ranges.some((r) => inCidr(address, r));
}

/**
 * Problems with `admin.allowFrom`: invalid entries, and public ranges without `allowPublic`,
 * for the reader's language (ADR-043).
 */
export function allowFromProblems(
	allowFrom: string[],
	allowPublic: boolean,
): HealthMessage[] {
	const out: HealthMessage[] = [];
	for (const entry of allowFrom) {
		if (entry === "local") continue;
		const c = parseCidr(entry);
		if (!c) out.push(message("problems.config.notCidr", { entry }));
		else if (!allowPublic && !isPrivateRange(c))
			out.push(message("problems.config.public", { entry }));
	}
	return out;
}

export interface ProxySettings {
	trusted: string[];
	publicOrigin: string;
	only: boolean;
}

export interface ClientAddress {
	/** The client the rules apply to: the browser, or the address the proxy reports. */
	address: string;
	viaProxy: boolean;
}

/**
 * The client address of a request: from a trusted proxy, the rightmost `X-Forwarded-For` entry
 * (the one the proxy added); forwarding headers from anyone else are ignored.
 */
export function clientAddress(
	peer: string,
	forwardedFor: string | undefined,
	proxy: ProxySettings | null,
): ClientAddress {
	const p = normaliseAddress(peer);
	if (!proxy || !isTrustedProxy(p, proxy))
		return { address: p, viaProxy: false };
	const last = forwardedFor?.split(",").pop()?.trim();
	if (last && parseAddress(last))
		return { address: normaliseAddress(last), viaProxy: true };
	return { address: p, viaProxy: true };
}

export function isTrustedProxy(peer: string, proxy: ProxySettings): boolean {
	return proxy.trusted.some((t) => {
		const c = parseCidr(t);
		return c ? inCidr(peer, c) : false;
	});
}

/** Whether a TCP connection from this peer may proceed (before TLS completes). */
export function connectionAllowed(
	peer: string,
	ranges: Cidr[],
	proxy: ProxySettings | null,
): boolean {
	if (proxy && isTrustedProxy(peer, proxy)) return true;
	if (proxy?.only) return false;
	return allowed(peer, ranges);
}
