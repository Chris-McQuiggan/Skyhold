/**
 * Network declarations (ADR-035 item 5). A plugin's manifest lists the hosts it may contact in
 * `network`: host patterns (`api.tfl.gov.uk`, `*.example.org`), hosts named by a setting
 * (`{ "setting": "url" }`: the host of that instance's URL), `lan` (addresses on the home
 * network) and `*` (any host, for a plugin that fetches what others point it at). The host
 * resolves them for each instance (`resolveNetwork`) and sends the result with `hello`, `probe`,
 * `lookup` and `signIn`; the SDK's checked `fetch`, `WebSocket` and HTTP request refuse anything
 * else and report it. This is transparency, not a sandbox: a plugin could still reach the network
 * another way, which the bundled plugins' tests forbid (design 15).
 */
import type { PluginManifest } from "./manifest";

/** An instance's resolved network policy. */
export interface NetworkPolicy {
	/** Host patterns, lower case: exact hosts and `*.` suffixes. */
	hosts: string[];
	/** Addresses on the home network (`isLanHost`). */
	lan?: boolean;
	/** Any host. */
	any?: boolean;
}

/** One entry of a manifest's `network`. */
export type NetworkEntry = string | { setting: string };

/** A host as policies hold it: lower case, and an IPv6 address without its brackets. */
const plainHost = (host: string) => host.toLowerCase().replace(/^\[|\]$/g, "");

const hostOf = (value: unknown): string | null => {
	if (typeof value !== "string" || !value) return null;
	try {
		return plainHost(new URL(value).hostname) || null;
	} catch {
		return null;
	}
};

/**
 * An instance's policy from its plugin's `network` and its settings. A setting holding a URL (or
 * a list of them) gives that URL's host; one that is unset gives nothing.
 */
export function resolveNetwork(
	manifest: Pick<PluginManifest, "network">,
	settings: Record<string, unknown>,
): NetworkPolicy {
	const hosts = new Set<string>();
	const policy: NetworkPolicy = { hosts: [] };
	for (const entry of manifest.network ?? []) {
		if (typeof entry === "string") {
			if (entry === "lan") policy.lan = true;
			else if (entry === "*") policy.any = true;
			else hosts.add(entry.toLowerCase());
			continue;
		}
		const value = settings[entry.setting];
		for (const v of Array.isArray(value) ? value : [value]) {
			const host = hostOf(v);
			if (host) hosts.add(host);
		}
	}
	policy.hosts = [...hosts];
	return policy;
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/**
 * An address on the home network: a private, loopback or link-local IPv4 address, an IPv6
 * unique-local, link-local or loopback address, or a local name (one label, or ending `.local`,
 * `.lan`, `.home.arpa` or `.internal`). Multicast is local too (SSDP).
 */
export function isLanHost(host: string): boolean {
	const h = plainHost(host);
	const v4 = IPV4.exec(h);
	if (v4) {
		const [a, b] = [Number(v4[1]), Number(v4[2])];
		return (
			a === 10 ||
			a === 127 ||
			(a === 172 && b >= 16 && b <= 31) ||
			(a === 192 && b === 168) ||
			(a === 169 && b === 254) ||
			(a >= 224 && a <= 239)
		);
	}
	if (h.includes(":"))
		return (
			h === "::1" ||
			/^f[cd][0-9a-f]{0,2}:/.test(h) ||
			/^fe[89ab][0-9a-f]?:/.test(h) ||
			/^ff[0-9a-f]{0,2}:/.test(h)
		);
	return !h.includes(".") || /\.(local|lan|home\.arpa|internal)$/.test(h);
}

/** Whether a policy lets a plugin contact this host. */
export function hostAllowed(policy: NetworkPolicy, host: string): boolean {
	const h = plainHost(host);
	if (policy.any) return true;
	if (policy.lan && isLanHost(h)) return true;
	return policy.hosts.some((p) =>
		p.startsWith("*.") ? h.endsWith(p.slice(1)) : h === p,
	);
}

/** Thrown by the checked helpers for a host outside the instance's network declaration. */
export class NetworkRefused extends Error {
	constructor(readonly host: string) {
		super(`The plugin's manifest does not allow contacting ${host}`);
		this.name = "NetworkRefused";
	}
}

let current: NetworkPolicy | null = null;
let onRefused: (host: string) => void = () => {};

/**
 * Set by the SDK runtime from what the host sends. `null` (a host that sends none, or a test)
 * allows everything: there is no declaration to hold the plugin to.
 */
export function installNetworkPolicy(
	policy: NetworkPolicy | null,
	refused?: (host: string) => void,
): void {
	current = policy;
	if (refused) onRefused = refused;
}

/** Throws `NetworkRefused` (and reports it) unless the instance may contact this URL's host. */
export function assertNetworkAllowed(url: string | URL): void {
	if (!current) return;
	const host = new URL(String(url)).hostname;
	if (hostAllowed(current, host)) return;
	onRefused(host);
	throw new NetworkRefused(host);
}

const urlOf = (input: string | URL | Request): string =>
	typeof input === "string"
		? input
		: input instanceof URL
			? input.href
			: input.url;

/** `fetch`, refused for a host outside the instance's network declaration. */
export const checkedFetch: typeof fetch = (input, init) => {
	try {
		assertNetworkAllowed(urlOf(input));
	} catch (error) {
		return Promise.reject(error);
	}
	return fetch(input, init);
};

/** The global `WebSocket`, refused for a host outside the instance's network declaration. */
export function checkedWebSocket(
	url: string | URL,
	protocols?: string | string[],
): WebSocket {
	assertNetworkAllowed(url);
	return new WebSocket(url, protocols);
}

/**
 * `text` without trailing slashes. A loop rather than `/\/+$/`, which backtracks quadratically on
 * a long run of slashes followed by anything else.
 */
export function trimTrailingSlashes(text: string): string {
	let end = text.length;
	while (end > 0 && text.charCodeAt(end - 1) === 47) end--;
	return text.slice(0, end);
}
