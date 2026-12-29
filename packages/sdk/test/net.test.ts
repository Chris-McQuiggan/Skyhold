import { afterEach, describe, expect, it, vi } from "vitest";
import { validateManifest } from "../src/manifest";
import {
	assertNetworkAllowed,
	checkedFetch,
	checkedWebSocket,
	hostAllowed,
	installNetworkPolicy,
	isLanHost,
	NetworkRefused,
	resolveNetwork,
	trimTrailingSlashes,
} from "../src/net";
import { runPlugin } from "../src/runtime";

afterEach(() => {
	installNetworkPolicy(null);
	vi.unstubAllGlobals();
});

describe("network declarations (ADR-035)", () => {
	it("resolves hosts named by settings, patterns, lan and any", () => {
		expect(
			resolveNetwork(
				{
					network: [
						{ setting: "url" },
						{ setting: "mirrors" },
						{ setting: "unset" },
						"API.example.org",
						"*.cdn.example.org",
						"lan",
					],
				},
				{
					url: "http://HA.local:8123/",
					mirrors: [
						"https://a.example.net/x",
						"not a url",
						"https://[2001:DB8::1]:8443",
					],
				},
			),
		).toEqual({
			hosts: [
				"ha.local",
				"a.example.net",
				"2001:db8::1",
				"api.example.org",
				"*.cdn.example.org",
			],
			lan: true,
		});
		expect(resolveNetwork({ network: ["*"] }, {})).toEqual({
			hosts: [],
			any: true,
		});
		expect(resolveNetwork({}, {})).toEqual({ hosts: [] });
	});

	it("knows the home network's addresses", () => {
		for (const h of [
			"192.168.1.20",
			"10.0.0.1",
			"172.16.5.5",
			"172.31.255.1",
			"127.0.0.1",
			"169.254.1.1",
			"239.255.255.250",
			"[fd12::1]",
			"fe80::1",
			"::1",
			"homeassistant",
			"ha.local",
			"nas.lan",
			"hub.home.arpa",
		])
			expect(isLanHost(h), h).toBe(true);
		for (const h of [
			"8.8.8.8",
			"172.32.0.1",
			"2001:db8::1",
			"example.org",
			"local.example.org",
		])
			expect(isLanHost(h), h).toBe(false);
	});

	it("allows exact hosts, subdomains of a * pattern, lan and any", () => {
		const policy = { hosts: ["api.tfl.gov.uk", "*.example.org"] };
		expect(hostAllowed(policy, "API.tfl.gov.uk")).toBe(true);
		expect(hostAllowed(policy, "evil-api.tfl.gov.uk")).toBe(false);
		expect(hostAllowed(policy, "a.b.example.org")).toBe(true);
		expect(hostAllowed(policy, "example.org")).toBe(false);
		expect(hostAllowed(policy, "badexample.org")).toBe(false);
		expect(hostAllowed({ hosts: [], lan: true }, "192.168.1.2")).toBe(true);
		expect(hostAllowed({ hosts: [], lan: true }, "1.1.1.1")).toBe(false);
		expect(hostAllowed({ hosts: [], any: true }, "1.1.1.1")).toBe(true);
	});

	it("allows an IPv6 address that a setting names, as its URL writes it", () => {
		const url = "wss://[2001:db8::1]:8443";
		installNetworkPolicy(
			resolveNetwork({ network: [{ setting: "url" }] }, { url }),
		);
		expect(() => assertNetworkAllowed(url)).not.toThrow();
		expect(() => assertNetworkAllowed("wss://[2001:db8::2]:8443")).toThrow(
			NetworkRefused,
		);
	});

	it("refuses and reports a fetch or WebSocket outside the policy; allows all without one", async () => {
		const fetched = vi.fn(async () => new Response("ok"));
		vi.stubGlobal("fetch", fetched);
		const sockets = vi.fn();
		vi.stubGlobal(
			"WebSocket",
			class {
				constructor(url: string) {
					sockets(url);
				}
			},
		);
		const refused: string[] = [];
		installNetworkPolicy({ hosts: ["ha.local"] }, (h) => refused.push(h));
		await expect(checkedFetch("http://ha.local/api/")).resolves.toBeInstanceOf(
			Response,
		);
		await expect(
			checkedFetch("https://elsewhere.test/"),
		).rejects.toBeInstanceOf(NetworkRefused);
		await expect(
			checkedFetch(new Request("https://other.test/")),
		).rejects.toThrow("does not allow contacting other.test");
		expect(() => checkedWebSocket("ws://evil.test/ws")).toThrow(NetworkRefused);
		checkedWebSocket("ws://ha.local/ws");
		expect(fetched).toHaveBeenCalledOnce();
		expect(sockets).toHaveBeenCalledWith("ws://ha.local/ws");
		expect(refused).toEqual(["elsewhere.test", "other.test", "evil.test"]);
		installNetworkPolicy(null);
		await checkedFetch("https://elsewhere.test/");
		expect(fetched).toHaveBeenCalledTimes(2);
	});

	it("is held to what the host sends with hello, and logs a refusal", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("ok")),
		);
		const sent: Array<{ method?: string; params?: unknown }> = [];
		const listeners: Array<(m: unknown) => void> = [];
		let result: Promise<unknown> = Promise.resolve();
		runPlugin(
			{
				pluginId: "demo",
				version: "1.0.0",
				provides: [],
				start() {
					result = checkedFetch("https://not-declared.test/").catch(
						(e: Error) => e.name,
					);
				},
			},
			{
				send: (m) => sent.push(m as { method?: string }),
				onMessage: (l) => listeners.push(l),
			},
		);
		for (const l of listeners)
			l({
				jsonrpc: "2.0",
				id: 1,
				method: "hello",
				params: {
					apiVersion: 1,
					instanceId: "d",
					settings: {},
					credentials: {},
					dataDir: "/tmp/d",
					network: { hosts: ["svc.local"] },
				},
			});
		await vi.waitFor(async () => expect(await result).toBe("NetworkRefused"));
		expect(sent.find((m) => m.method === "log")).toMatchObject({
			params: {
				level: "warn",
				message: "Network request refused: not in the plugin's manifest",
				data: { host: "not-declared.test" },
			},
		});
	});

	it("checks that a host named by a setting is one of the plugin's settings", () => {
		const settings = {
			type: "object",
			additionalProperties: false,
			properties: { url: { type: "string" } },
		};
		const check = (network: unknown) =>
			validateManifest({
				version: "1.0.0",
				skyhold: { apiVersion: { major: 1, minor: 0 }, settings, network },
			});
		expect(check([{ setting: "url" }, "lan", "*", "*.example.org"]).ok).toBe(
			true,
		);
		expect(check([{ setting: "server" }])).toEqual({
			ok: false,
			problems: ["skyhold.network: server is not one of its settings"],
		});
		expect(check(["https://example.org"]).ok).toBe(false);
		expect(check(["exa mple.org"]).ok).toBe(false);
	});
});

describe("trimTrailingSlashes", () => {
	it("drops every trailing slash and nothing else", () => {
		expect(trimTrailingSlashes("https://a.example/x///")).toBe(
			"https://a.example/x",
		);
		expect(trimTrailingSlashes("https://a.example")).toBe("https://a.example");
		expect(trimTrailingSlashes("///")).toBe("");
		expect(trimTrailingSlashes("")).toBe("");
		expect(trimTrailingSlashes(`${"/".repeat(100_000)}x`)).toHaveLength(
			100_001,
		);
	});
});
