import { describe, expect, it } from "vitest";
import { adminProblems } from "../src/admin/config";
import { lockoutProblem } from "../src/admin/config-change";
import {
	allowed,
	allowFromProblems,
	clientAddress,
	connectionAllowed,
	inCidr,
	isPrivateRange,
	localRanges,
	normaliseAddress,
	parseCidr,
	resolveAllowFrom,
} from "../src/admin/net";

describe("CIDR matching", () => {
	it("matches IPv4, IPv6 and IPv4-mapped addresses", () => {
		const v4 = parseCidr("192.168.1.0/24")!;
		expect(inCidr("192.168.1.77", v4)).toBe(true);
		expect(inCidr("192.168.2.1", v4)).toBe(false);
		expect(inCidr("::ffff:192.168.1.5", v4)).toBe(true);
		const v6 = parseCidr("fd12:3456::/64")!;
		expect(inCidr("fd12:3456::1", v6)).toBe(true);
		expect(inCidr("fd12:3456:0:0:ffff::9", v6)).toBe(true);
		expect(inCidr("fd12:3457::1", v6)).toBe(false);
		expect(inCidr("fe80::1%eth0", parseCidr("fe80::/10")!)).toBe(true);
		expect(inCidr("192.168.1.5", v6)).toBe(false);
		expect(inCidr("10.0.0.1", parseCidr("0.0.0.0/0")!)).toBe(true);
	});

	it("reads an embedded IPv4 tail, and stays fast on a long run of digits", () => {
		const nat64 = parseCidr("64:ff9b::c000:200/120")!;
		expect(inCidr("64:ff9b::192.0.2.1", nat64)).toBe(true);
		expect(inCidr("64:ff9b::198.51.100.1", nat64)).toBe(false);
		const started = performance.now();
		expect(inCidr(`::${"0".repeat(50_000)}`, nat64)).toBe(false);
		expect(performance.now() - started).toBeLessThan(500);
	});

	it("refuses invalid ranges", () => {
		expect(parseCidr("192.168.1.0/33")).toBeNull();
		expect(parseCidr("hello/8")).toBeNull();
		expect(parseCidr("10.0.0.0/x")).toBeNull();
		expect(normaliseAddress("::FFFF:10.0.0.1")).toBe("10.0.0.1");
	});

	it("knows private ranges, and refuses public ones without allowPublic", () => {
		expect(isPrivateRange(parseCidr("192.168.10.0/24")!)).toBe(true);
		expect(isPrivateRange(parseCidr("fd12:3456::/64")!)).toBe(true);
		expect(isPrivateRange(parseCidr("10.0.0.0/7")!)).toBe(false);
		expect(isPrivateRange(parseCidr("8.8.8.0/24")!)).toBe(false);
		expect(allowFromProblems(["local", "8.8.8.0/24"], false)).toHaveLength(1);
		expect(allowFromProblems(["8.8.8.0/24"], true)).toEqual([]);
		expect(allowFromProblems(["nonsense"], true)).toHaveLength(1);
		expect(
			adminProblems({ proxy: { trusted: ["x"], publicOrigin: "https://h" } }),
		).toHaveLength(1);
	});

	it("resolves local to every interface's subnet, without container bridges", () => {
		const ranges = localRanges({
			eth0: [
				{
					address: "192.168.1.50",
					netmask: "255.255.255.0",
					family: "IPv4",
					mac: "",
					internal: false,
					cidr: "192.168.1.50/24",
				},
			],
			vlan20: [
				{
					address: "10.20.0.5",
					netmask: "255.255.0.0",
					family: "IPv4",
					mac: "",
					internal: false,
					cidr: "10.20.0.5/16",
				},
			],
			docker0: [
				{
					address: "172.17.0.1",
					netmask: "255.255.0.0",
					family: "IPv4",
					mac: "",
					internal: false,
					cidr: "172.17.0.1/16",
				},
			],
		});
		expect(allowed("192.168.1.9", ranges)).toBe(true);
		expect(allowed("10.20.9.9", ranges)).toBe(true);
		expect(allowed("127.0.0.1", ranges)).toBe(true);
		expect(allowed("::1", ranges)).toBe(true);
		expect(allowed("172.17.0.2", ranges)).toBe(false);
		expect(allowed("192.168.2.1", ranges)).toBe(false);
	});
});

describe("proxy rules", () => {
	const proxy = {
		trusted: ["192.168.1.20"],
		publicOrigin: "https://hub.home.example",
		only: true,
	};
	it("takes the rightmost forwarded address only from a trusted proxy", () => {
		expect(
			clientAddress("192.168.1.20", "1.2.3.4, 192.168.1.33", proxy),
		).toEqual({
			address: "192.168.1.33",
			viaProxy: true,
		});
		expect(clientAddress("192.168.1.99", "192.168.1.33", proxy)).toEqual({
			address: "192.168.1.99",
			viaProxy: false,
		});
		expect(clientAddress("192.168.1.99", "10.0.0.1", null).address).toBe(
			"192.168.1.99",
		);
	});

	it("allows only the proxy to connect with proxy.only", () => {
		const ranges = resolveAllowFrom(["192.168.0.0/16"]);
		expect(connectionAllowed("192.168.1.20", ranges, proxy)).toBe(true);
		expect(connectionAllowed("192.168.1.21", ranges, proxy)).toBe(false);
		expect(
			connectionAllowed("192.168.1.21", ranges, { ...proxy, only: false }),
		).toBe(true);
		expect(connectionAllowed("10.0.0.1", ranges, null)).toBe(false);
	});
});

describe("lock-out guard", () => {
	const local = () => [parseCidr("192.168.1.0/24")!];
	const direct = {
		address: "192.168.1.10",
		peer: "192.168.1.10",
		viaProxy: false,
	};
	it("refuses ranges, proxies and disabling that would shut out this browser", () => {
		expect(lockoutProblem({ admin: {} }, direct, local)).toBeNull();
		expect(
			lockoutProblem({ admin: { allowFrom: ["10.0.0.0/8"] } }, direct, local)
				?.text,
		).toMatch(/exclude/);
		expect(
			lockoutProblem(
				{
					admin: {
						proxy: { trusted: ["192.168.1.20"], publicOrigin: "https://h" },
					},
				},
				direct,
				local,
			)?.text,
		).toMatch(/proxy/);
		const viaProxy = {
			address: "192.168.1.10",
			peer: "192.168.1.20",
			viaProxy: true,
		};
		expect(
			lockoutProblem(
				{
					admin: {
						proxy: { trusted: ["192.168.1.21"], publicOrigin: "https://h" },
					},
				},
				viaProxy,
				local,
			)?.text,
		).toMatch(/no longer trust/);
		expect(
			lockoutProblem({ admin: { enabled: false } }, direct, local)?.text,
		).toMatch(/lock you out/);
		expect(
			lockoutProblem({ admin: { allowFrom: ["10.0.0.0/8"] } }, direct, local)
				?.says,
		).toEqual({
			key: "api.lockout.ranges",
			params: { address: "192.168.1.10" },
		});
	});
});
