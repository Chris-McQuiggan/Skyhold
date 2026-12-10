/**
 * Fetching what senders point at (DLNA plugin document "Security and privacy", "Data flow"):
 * `http` and `https` only, redirects followed at most three times, and every connection checked
 * against the address it actually connects to (through the `lookup` hook, so a name cannot
 * resolve to a forbidden address after it was checked). Loopback, link-local, unspecified,
 * multicast and the hub's own addresses are refused. URLs are never logged: only the host and a
 * short hash.
 */
import { createHash } from "node:crypto";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import type { IncomingMessage } from "node:http";
import { checkedRequest } from "@skyhold/sdk/node-http";
import { isIP } from "node:net";
import { fetchAddressAllowed } from "./access";

export class FetchRefused extends Error {
	constructor(message: string) {
		super(message);
		this.name = "FetchRefused";
	}
}

export interface Opened {
	status: number;
	contentType: string;
	/** The whole resource's size, when known. */
	size?: number;
	/** For a 206: the range served. */
	range?: { start: number; end: number };
	acceptsRanges: boolean;
	body: IncomingMessage;
}

/** For logs: the host and a hash, never the URL (it can carry a token). */
export function describeUrl(url: string): string {
	try {
		const u = new URL(url);
		return `${u.host}#${createHash("sha256").update(url).digest("hex").slice(0, 8)}`;
	} catch {
		return "invalid";
	}
}

export interface FetcherOptions {
	/** The hub's own addresses, refused as targets. */
	ownAddresses: () => string[];
	timeoutMs?: number;
}

export function createFetcher(o: FetcherOptions) {
	const timeoutMs = o.timeoutMs ?? 15_000;

	const guardedLookup = (
		hostname: string,
		options: object,
		callback: (
			err: NodeJS.ErrnoException | null,
			address: string | LookupAddress[],
			family?: number,
		) => void,
	) => {
		dnsLookup(
			hostname,
			{ ...options, all: true, family: 4 },
			(err, addresses) => {
				if (err) return callback(err, "", 4);
				const list = addresses;
				const bad = list.find(
					(a) => !fetchAddressAllowed(a.address, o.ownAddresses()),
				);
				if (bad || !list.length)
					return callback(
						Object.assign(new Error("That address may not be fetched"), {
							code: "EREFUSED_ADDRESS",
						}),
						"",
						4,
					);
				if ((options as { all?: boolean }).all) callback(null, list);
				else callback(null, list[0]!.address, 4);
			},
		);
	};

	function once(
		url: URL,
		method: "GET" | "HEAD",
		range: { start: number; end?: number } | undefined,
	): Promise<IncomingMessage> {
		if (url.protocol !== "http:" && url.protocol !== "https:")
			return Promise.reject(
				new FetchRefused("Only http and https can be played"),
			);
		const host = url.hostname.replace(/^\[|\]$/g, "");
		if (isIP(host) && !fetchAddressAllowed(host, o.ownAddresses()))
			return Promise.reject(
				new FetchRefused("That address may not be fetched"),
			);
		return new Promise((resolve, reject) => {
			const req = checkedRequest(
				url,
				{
					method,
					lookup: guardedLookup,
					headers: {
						"User-Agent": "Skyhold/1 UPnP/1.0 DLNADOC/1.50",
						...(range
							? { Range: `bytes=${range.start}-${range.end ?? ""}` }
							: {}),
					},
					timeout: timeoutMs,
				},
				resolve,
			);
			req.on("timeout", () => req.destroy(new Error("timeout")));
			req.on("error", (e: NodeJS.ErrnoException) =>
				reject(e.code === "EREFUSED_ADDRESS" ? new FetchRefused(e.message) : e),
			);
			req.end();
		});
	}

	/** Open a URL, following at most three redirects and checking each target. */
	async function open(
		url: string,
		method: "GET" | "HEAD" = "GET",
		range?: { start: number; end?: number },
	): Promise<Opened> {
		let current: URL;
		try {
			current = new URL(url);
		} catch {
			throw new FetchRefused("Not a URL");
		}
		for (let hop = 0; hop <= 3; hop++) {
			const res = await once(current, method, range);
			const status = res.statusCode ?? 0;
			if (status >= 300 && status < 400 && res.headers.location) {
				res.resume();
				current = new URL(res.headers.location, current);
				continue;
			}
			if (status < 200 || status >= 300) {
				res.resume();
				throw new Error(`HTTP ${status}`);
			}
			const contentType = String(res.headers["content-type"] ?? "")
				.split(";")[0]!
				.trim()
				.toLowerCase();
			const out: Opened = {
				status,
				contentType,
				acceptsRanges:
					status === 206 ||
					/bytes/i.test(String(res.headers["accept-ranges"] ?? "")),
				body: res,
			};
			const cr = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(
				String(res.headers["content-range"] ?? ""),
			);
			if (status === 206 && cr) {
				out.range = { start: Number(cr[1]), end: Number(cr[2]) };
				if (cr[3] !== "*") out.size = Number(cr[3]);
			} else if (res.headers["content-length"]) {
				const n = Number(res.headers["content-length"]);
				if (Number.isFinite(n) && n >= 0) out.size = n;
			}
			return out;
		}
		throw new FetchRefused("Too many redirects");
	}

	/** The content type and size, and whether ranges work: HEAD, else a one-byte ranged GET. */
	async function probe(
		url: string,
	): Promise<{ contentType: string; size?: number; ranges: boolean }> {
		try {
			const h = await open(url, "HEAD");
			h.body.resume();
			if (h.contentType) {
				const r = await open(url, "GET", { start: 0, end: 0 }).catch(
					() => null,
				);
				r?.body.destroy();
				return {
					contentType: h.contentType,
					...(h.size !== undefined ? { size: h.size } : {}),
					ranges: !!r && r.status === 206,
				};
			}
		} catch (error) {
			if (error instanceof FetchRefused) throw error;
		}
		const g = await open(url, "GET", { start: 0, end: 0 });
		g.body.destroy();
		return {
			contentType: g.contentType,
			...(g.size !== undefined ? { size: g.size } : {}),
			ranges: g.status === 206,
		};
	}

	return { open, probe };
}

export type Fetcher = ReturnType<typeof createFetcher>;
