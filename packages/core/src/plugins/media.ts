/**
 * Media service (ADR-019). Turns provider media refs into page-relative URLs, and answers
 * requests for those URLs by asking the owning plugin instance over its media port.
 *
 * Only refs the core has issued (seen in validated capability data or query results) are served,
 * so a consumer cannot ask a plugin for arbitrary refs. The shell adapts `fetch` to its custom
 * scheme handler; nothing here knows about Electron.
 */
import {
	isMediaRef,
	MEDIA_LIMITS,
	TEXT_TRACK_TYPE,
	parseRangeHeader,
	type MediaClientResult,
	type MediaErrorCode,
} from "@skyhold/sdk";
import type { Logger } from "../log";
import type { PluginHost } from "./host";

export const MEDIA_PATH_PREFIX = "/_media/";

/** Refs remembered per instance; the oldest are forgotten first. */
const ISSUED_PER_INSTANCE = 50_000;

export interface MediaHttpRequest {
	/** URL path, for example `/_media/immich/a1:screen`. */
	path: string;
	method: string;
	/** The `Range` header, if any. */
	range?: string | null;
}

export interface MediaHttpResponse {
	status: number;
	headers: Record<string, string>;
	body?: AsyncIterable<Uint8Array> & { cancel(): void };
}

const INSTANCE_ID = /^[A-Za-z0-9._-]{1,64}$/;

const STATUS: Record<MediaErrorCode, number> = {
	"not-found": 404,
	unavailable: 503,
	timeout: 504,
	"provider-error": 502,
	"invalid-response": 502,
	"too-large": 502,
	cancelled: 499,
	busy: 429,
};

export class MediaService {
	private readonly issued = new Map<string, Map<string, true>>();
	private readonly waiting = new Map<string, Array<() => void>>();
	private readonly active = new Map<string, number>();

	constructor(
		private readonly host: PluginHost,
		private readonly log: Logger,
		/** Where media URLs point: page-relative by default (ADR-019). */
		private readonly baseUrl: string = MEDIA_PATH_PREFIX,
	) {}

	/** Issue a URL for a provider ref. Invalid refs give an empty string, which loads nothing. */
	url(instanceId: string, ref: string): string {
		if (!INSTANCE_ID.test(instanceId) || !isMediaRef(ref)) return "";
		let refs = this.issued.get(instanceId);
		if (!refs) this.issued.set(instanceId, (refs = new Map()));
		refs.delete(ref);
		refs.set(ref, true);
		if (refs.size > ISSUED_PER_INSTANCE)
			refs.delete(refs.keys().next().value as string);
		return `${this.baseUrl}${instanceId}/${ref}`;
	}

	/**
	 * Issue again a URL this service issued before a restart, which the core kept in one of its
	 * own documents (for example the hub player's queue). Refs are remembered only in memory, so
	 * without this the URL answers 404 after a restart. Only for URLs the core itself stored:
	 * never for one a consumer supplies. Gives an empty string for anything else.
	 */
	reissue(url: string): string {
		const at = url.indexOf(MEDIA_PATH_PREFIX);
		const parsed = at < 0 ? null : parsePath(url.slice(at));
		return parsed ? this.url(parsed.instanceId, parsed.ref) : "";
	}

	/** Forget an instance's refs (instance removed). */
	forget(instanceId: string): void {
		this.issued.delete(instanceId);
	}

	async fetch(request: MediaHttpRequest): Promise<MediaHttpResponse> {
		const method = request.method.toUpperCase();
		if (method !== "GET" && method !== "HEAD") return plain(405);
		const parsed = parsePath(request.path);
		if (!parsed || !this.issued.get(parsed.instanceId)?.has(parsed.ref))
			return plain(404);
		const client = this.host.media(parsed.instanceId);
		if (!client) return plain(503);
		const range = parseRangeHeader(request.range);

		await this.acquire(parsed.instanceId);
		let result: MediaClientResult;
		try {
			result = await client.request({
				ref: parsed.ref,
				method,
				...(range ? { range } : {}),
			});
		} finally {
			this.release(parsed.instanceId);
		}
		if (!result.ok) {
			if (result.code !== "not-found")
				this.log.warn("Media request failed", {
					instanceId: parsed.instanceId,
					ref: parsed.ref,
					code: result.code,
				});
			return plain(STATUS[result.code]);
		}

		const { head } = result;
		const text = head.contentType === TEXT_TRACK_TYPE;
		let body = result.body;
		// A text track must be WebVTT (ADR-019): read it whole and check the header.
		if (text && method === "GET") {
			const checked = await readWebVtt(body);
			if (!checked) {
				this.log.warn("Media request failed", {
					instanceId: parsed.instanceId,
					ref: parsed.ref,
					code: "invalid-response",
				});
				return plain(502);
			}
			body = checked;
		}
		const headers: Record<string, string> = {
			"Content-Type": text
				? `${TEXT_TRACK_TYPE}; charset=utf-8`
				: head.contentType,
			"Cache-Control": head.unbounded
				? "no-store"
				: `private, max-age=${head.maxAge ?? MEDIA_LIMITS.defaultMaxAgeSeconds}`,
			"X-Content-Type-Options": "nosniff",
		};
		// An unbounded stream plays but cannot seek (ADR-019).
		if (head.unbounded) headers["Accept-Ranges"] = "none";
		else if (
			head.contentType.startsWith("video/") ||
			head.contentType.startsWith("audio/")
		)
			headers["Accept-Ranges"] = "bytes";
		let status = 200;
		if (head.range) {
			status = 206;
			headers["Content-Range"] =
				`bytes ${head.range.start}-${head.range.end}/${head.size ?? "*"}`;
			headers["Content-Length"] = String(head.range.end - head.range.start + 1);
		} else if (head.size !== undefined) {
			headers["Content-Length"] = String(head.size);
		}
		if (method === "HEAD") {
			body.cancel();
			return { status, headers };
		}
		return { status, headers, body };
	}

	/**
	 * At most `concurrentPerInstance` requests per instance wait for a plugin's first answer.
	 * A finished request hands its slot straight to the next waiter.
	 */
	private async acquire(instanceId: string): Promise<void> {
		const n = this.active.get(instanceId) ?? 0;
		if (n < MEDIA_LIMITS.concurrentPerInstance) {
			this.active.set(instanceId, n + 1);
			return;
		}
		let queue = this.waiting.get(instanceId);
		if (!queue) this.waiting.set(instanceId, (queue = []));
		await new Promise<void>((r) => queue.push(r));
	}

	private release(instanceId: string): void {
		const next = this.waiting.get(instanceId)?.shift();
		if (next) next();
		else this.active.set(instanceId, (this.active.get(instanceId) ?? 1) - 1);
	}
}

type Body = AsyncIterable<Uint8Array> & { cancel(): void };

const WEBVTT = [0x57, 0x45, 0x42, 0x56, 0x54, 0x54];

/**
 * The whole text track, when it starts with `WEBVTT` after an optional byte order mark and is
 * followed by a space, tab or line break, or ends there; else null.
 */
async function readWebVtt(body: Body): Promise<Body | null> {
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		for await (const chunk of body) {
			chunks.push(chunk);
			size += chunk.byteLength;
		}
	} catch {
		return null;
	}
	const all = new Uint8Array(size);
	let at = 0;
	for (const c of chunks) {
		all.set(c, at);
		at += c.byteLength;
	}
	const start = all[0] === 0xef && all[1] === 0xbb && all[2] === 0xbf ? 3 : 0;
	if (!WEBVTT.every((b, i) => all[start + i] === b)) return null;
	const after = all[start + WEBVTT.length];
	if (after !== undefined && ![0x20, 0x09, 0x0a, 0x0d].includes(after))
		return null;
	return {
		async *[Symbol.asyncIterator]() {
			yield all;
		},
		cancel: () => {},
	};
}

function plain(status: number): MediaHttpResponse {
	return { status, headers: { "Cache-Control": "no-store" } };
}

/** Parse `/_media/<instanceId>/<ref>`. */
export function parsePath(
	path: string,
): { instanceId: string; ref: string } | null {
	if (!path.startsWith(MEDIA_PATH_PREFIX)) return null;
	const rest = path.slice(MEDIA_PATH_PREFIX.length).split("/");
	if (rest.length !== 2) return null;
	let instanceId: string;
	let ref: string;
	try {
		instanceId = decodeURIComponent(rest[0]!);
		ref = decodeURIComponent(rest[1]!);
	} catch {
		return null;
	}
	return INSTANCE_ID.test(instanceId) && isMediaRef(ref)
		? { instanceId, ref }
		: null;
}
