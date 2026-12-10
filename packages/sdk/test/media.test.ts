import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createMediaChannelPair,
	imageType,
	MEDIA_LIMITS,
	MediaClient,
	MediaServer,
	parseRangeHeader,
	rangeHeader,
	relayResponse,
	type MediaChannel,
	type MediaFrame,
	type MediaHandler,
} from "../src/media";

afterEach(() => vi.useRealTimers());

function setup(handler: MediaHandler) {
	const [hostSide, pluginSide] = createMediaChannelPair();
	const sent: MediaFrame[] = [];
	const spied: MediaChannel = {
		post: (f) => {
			sent.push(f);
			hostSide.post(f);
		},
		onFrame: (l) => hostSide.onFrame(l),
	};
	new MediaServer(pluginSide, handler);
	return { client: new MediaClient(spied), sent };
}

async function readAll(body: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
	const parts: Uint8Array[] = [];
	for await (const p of body) parts.push(p);
	const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.byteLength;
	}
	return out;
}

const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => i % 251);

describe("media path", () => {
	it("serves a whole image in chunks no larger than the limit", async () => {
		const data = bytes(MEDIA_LIMITS.maxChunkBytes * 2 + 10);
		const { client } = setup(async ({ ref }) =>
			ref === "a1:screen"
				? { contentType: "image/jpeg", body: data, maxAge: 60 }
				: null,
		);
		const res = await client.request({ ref: "a1:screen", method: "GET" });
		if (!res.ok) throw new Error(res.code);
		expect(res.head).toEqual({
			contentType: "image/jpeg",
			size: data.byteLength,
			maxAge: 60,
		});
		expect(await readAll(res.body)).toEqual(data);
	});

	it("reports unknown refs and provider failures", async () => {
		const { client } = setup(async ({ ref }) => {
			if (ref === "boom") throw new Error("Immich down");
			return null;
		});
		expect(await client.request({ ref: "nope", method: "GET" })).toEqual({
			ok: false,
			code: "not-found",
		});
		expect(await client.request({ ref: "boom", method: "GET" })).toEqual({
			ok: false,
			code: "provider-error",
		});
	});

	it("slices a byte range from a whole body", async () => {
		const data = bytes(1000);
		const { client } = setup(async () => ({
			contentType: "video/mp4",
			body: data,
		}));
		const res = await client.request({
			ref: "v",
			method: "GET",
			range: { start: 100, end: 199 },
		});
		if (!res.ok) throw new Error(res.code);
		expect(res.head.range).toEqual({ start: 100, end: 199 });
		expect(res.head.size).toBe(1000);
		expect(await readAll(res.body)).toEqual(data.subarray(100, 200));
	});

	it("rejects content types outside the allowlist", async () => {
		const { client } = setup(async () => ({
			contentType: "text/html" as "image/png",
			body: bytes(10),
		}));
		expect(await client.request({ ref: "x", method: "GET" })).toEqual({
			ok: false,
			code: "invalid-response",
		});
	});

	it("sends no more chunks than the credit it holds", async () => {
		const many = (async function* () {
			for (let i = 0; i < 20; i++) yield bytes(10);
		})();
		const { client, sent } = setup(async () => ({
			contentType: "video/mp4",
			body: many,
		}));
		const res = await client.request({
			ref: "v",
			method: "GET",
			range: { start: 0 },
		});
		if (!res.ok) throw new Error(res.code);
		await new Promise((r) => setTimeout(r, 10));
		const iterator = res.body[Symbol.asyncIterator]();
		// Nothing has been read yet, so only the initial credit's worth has been buffered.
		expect(sent.filter((f) => f.type === "credit")).toHaveLength(0);
		const first = await iterator.next();
		expect(first.done).toBe(false);
		expect(sent.filter((f) => f.type === "credit")).toHaveLength(1);
		let count = 1;
		while (!(await iterator.next()).done) count++;
		expect(count).toBe(20);
	});

	it("cancels the provider stream when the consumer stops reading", async () => {
		let finished = false;
		const endless = (async function* () {
			try {
				for (;;) yield bytes(10);
			} finally {
				finished = true;
			}
		})();
		const { client, sent } = setup(async () => ({
			contentType: "video/mp4",
			body: endless,
		}));
		const res = await client.request({
			ref: "v",
			method: "GET",
			range: { start: 0 },
		});
		if (!res.ok) throw new Error(res.code);
		for await (const _ of res.body) break;
		expect(sent.some((f) => f.type === "cancel")).toBe(true);
		await new Promise((r) => setTimeout(r, 10));
		expect(finished).toBe(true);
	});

	it("refuses an unranged response above the size limit", async () => {
		const { client } = setup(async () => ({
			contentType: "video/mp4",
			size: MEDIA_LIMITS.maxUnrangedBytes + 1,
			body: (async function* () {})(),
		}));
		expect(await client.request({ ref: "v", method: "GET" })).toEqual({
			ok: false,
			code: "too-large",
		});
	});

	it("times out when the plugin never answers", async () => {
		vi.useFakeTimers();
		const [hostSide] = createMediaChannelPair();
		const client = new MediaClient(hostSide);
		const pending = client.request({ ref: "slow", method: "GET" });
		await vi.advanceTimersByTimeAsync(MEDIA_LIMITS.headTimeoutMs + 1);
		expect(await pending).toEqual({ ok: false, code: "timeout" });
	});

	it("keeps a stream the consumer has stopped reading, without timing out", async () => {
		vi.useFakeTimers();
		const endless = (async function* () {
			for (;;) yield bytes(10);
		})();
		const { client, sent } = setup(async () => ({
			contentType: "video/mp4",
			body: endless,
		}));
		const pending = client.request({
			ref: "v",
			method: "GET",
			range: { start: 0 },
		});
		await vi.advanceTimersByTimeAsync(0);
		const res = await pending;
		if (!res.ok) throw new Error(res.code);
		// Paused: nothing is read for longer than the idle timeout.
		await vi.advanceTimersByTimeAsync(MEDIA_LIMITS.idleTimeoutMs * 3);
		expect(sent.some((f) => f.type === "cancel")).toBe(false);
		const iterator = res.body[Symbol.asyncIterator]();
		expect((await iterator.next()).done).toBe(false);
		res.body.cancel();
	});

	it("times out a plugin that stops sending while it holds credit", async () => {
		vi.useFakeTimers();
		const stalls = (async function* () {
			yield bytes(10);
			await new Promise(() => {});
		})();
		const { client, sent } = setup(async () => ({
			contentType: "video/mp4",
			body: stalls,
		}));
		const pending = client.request({
			ref: "v",
			method: "GET",
			range: { start: 0 },
		});
		await vi.advanceTimersByTimeAsync(0);
		const res = await pending;
		if (!res.ok) throw new Error(res.code);
		await vi.advanceTimersByTimeAsync(MEDIA_LIMITS.idleTimeoutMs + 1);
		expect(sent.some((f) => f.type === "cancel")).toBe(true);
		const iterator = res.body[Symbol.asyncIterator]();
		expect((await iterator.next()).done).toBe(false);
		await expect(iterator.next()).rejects.toThrow(/timeout/);
	});

	it("rejects a plugin that sends more chunks than its credit", async () => {
		const [hostSide, pluginSide] = createMediaChannelPair();
		const client = new MediaClient(hostSide);
		pluginSide.onFrame((raw) => {
			const f = raw as MediaFrame;
			if (f.type !== "request") return;
			pluginSide.post({ id: f.id, type: "head", contentType: "video/mp4" });
			for (let i = 0; i <= MEDIA_LIMITS.initialCredit; i++)
				pluginSide.post({ id: f.id, type: "chunk", data: bytes(1) });
		});
		const res = await client.request({
			ref: "v",
			method: "GET",
			range: { start: 0 },
		});
		if (!res.ok) throw new Error(res.code);
		const iterator = res.body[Symbol.asyncIterator]();
		await new Promise((r) => setTimeout(r, 10));
		for (let i = 0; i < MEDIA_LIMITS.initialCredit; i++) await iterator.next();
		await expect(iterator.next()).rejects.toThrow(/invalid-response/);
	});

	it("fails requests in flight when the connection closes", async () => {
		const [hostSide] = createMediaChannelPair();
		const client = new MediaClient(hostSide);
		const pending = client.request({ ref: "x", method: "GET" });
		client.close();
		expect(await pending).toEqual({ ok: false, code: "unavailable" });
	});
});

describe("parseRangeHeader", () => {
	it("parses single ranges and ignores the rest", () => {
		expect(parseRangeHeader("bytes=0-")).toEqual({ start: 0 });
		expect(parseRangeHeader("bytes=100-199")).toEqual({ start: 100, end: 199 });
		expect(parseRangeHeader("bytes=5-1")).toBeUndefined();
		expect(parseRangeHeader("bytes=0-1,5-9")).toBeUndefined();
		expect(parseRangeHeader("items=0-1")).toBeUndefined();
		expect(parseRangeHeader(null)).toBeUndefined();
	});
});

describe("audio and unbounded streams (ADR-019)", () => {
	function unbounded(
		allow: boolean,
		contentType = "audio/mpeg",
		endless = false,
	) {
		const [hostSide, pluginSide] = createMediaChannelPair();
		new MediaServer(pluginSide, async () => ({
			contentType: contentType as never,
			unbounded: true,
			size: 999,
			body: (async function* () {
				// More than the 32 MiB cap, in chunk-sized pieces.
				const chunk = new Uint8Array(MEDIA_LIMITS.maxChunkBytes);
				const n = endless
					? Infinity
					: MEDIA_LIMITS.maxUnrangedBytes / chunk.byteLength + 4;
				for (let i = 0; i < n; i++) yield chunk;
			})(),
		}));
		return new MediaClient(hostSide, undefined, () => allow);
	}

	it("carries audio and an unbounded stream past the cap, without size or ranges", async () => {
		const client = unbounded(true);
		const r = await client.request({
			ref: "r",
			method: "GET",
			range: { start: 100 },
		});
		expect(r.ok).toBe(true);
		if (!r.ok) return;
		expect(r.head).toEqual({ contentType: "audio/mpeg", unbounded: true });
		let total = 0;
		for await (const p of r.body) total += p.byteLength;
		expect(total).toBeGreaterThan(MEDIA_LIMITS.maxUnrangedBytes);
	});

	it("refuses unbounded streams from instances without permission, and for images", async () => {
		expect(await unbounded(false).request({ ref: "r", method: "GET" })).toEqual(
			{
				ok: false,
				code: "invalid-response",
			},
		);
		expect(
			await unbounded(true, "image/jpeg").request({ ref: "r", method: "GET" }),
		).toMatchObject({
			ok: false,
		});
	});

	it("allows at most four open unbounded streams per instance", async () => {
		const client = unbounded(true, "audio/flac", true);
		const open = [];
		for (let i = 0; i < 4; i++)
			open.push(await client.request({ ref: "r", method: "GET" }));
		expect(open.every((r) => r.ok)).toBe(true);
		expect(await client.request({ ref: "r", method: "GET" })).toEqual({
			ok: false,
			code: "busy",
		});
		for (const r of open) if (r.ok) r.body.cancel();
		expect((await client.request({ ref: "r", method: "GET" })).ok).toBe(true);
	});
});

describe("image types from their first bytes", () => {
	const bytes = (...parts: Array<string | number[]>) =>
		Uint8Array.from(
			parts.flatMap((p) =>
				typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p,
			),
		);

	it("recognises JPEG, PNG, GIF, WebP and AVIF, and nothing else", () => {
		expect(imageType(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
		expect(imageType(bytes([0x89], "PNG\r\n"))).toBe("image/png");
		expect(imageType(bytes("GIF89a"))).toBe("image/gif");
		expect(imageType(bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 "))).toBe(
			"image/webp",
		);
		expect(imageType(bytes([0, 0, 0, 28], "ftypavif"))).toBe("image/avif");
		// An AVI video is RIFF too.
		expect(imageType(bytes("RIFF", [0, 0, 0, 0], "AVI LIST"))).toBeNull();
		expect(imageType(bytes("<svg"))).toBeNull();
		expect(imageType(new Uint8Array())).toBeNull();
	});
});

describe("relaying a provider's streamed response", () => {
	const collect = async (body: Uint8Array | AsyncIterable<Uint8Array>) => {
		if (body instanceof Uint8Array) return [...body];
		const out: number[] = [];
		for await (const chunk of body) out.push(...chunk);
		return out;
	};

	it("asks for a range in the Range header's form", () => {
		expect(rangeHeader({ start: 100, end: 199 })).toBe("bytes=100-199");
		expect(rangeHeader({ start: 100 })).toBe("bytes=100-");
	});

	it("describes a partial answer by its Content-Range", async () => {
		const res = new Response(new Uint8Array([5, 6, 7]), {
			status: 206,
			headers: { "content-range": "bytes 5-7/10", "content-length": "3" },
		});
		const out = await relayResponse(
			res,
			{ method: "GET", range: { start: 5, end: 7 } },
			"audio/mpeg",
		);
		expect(out).toMatchObject({
			contentType: "audio/mpeg",
			range: { start: 5, end: 7 },
			size: 10,
			maxAge: 0,
		});
		expect(await collect(out.body)).toEqual([5, 6, 7]);
	});

	it("describes the whole resource when the provider ignored the range", async () => {
		const res = new Response(new Uint8Array([1, 2, 3, 4]), {
			headers: { "content-length": "4" },
		});
		const out = await relayResponse(
			res,
			{ method: "GET", range: { start: 2 } },
			"video/mp4",
		);
		expect(out).toMatchObject({ size: 4, range: { start: 0, end: 3 } });
	});

	it("sends no body for HEAD, and neither size nor range when unbounded", async () => {
		const head = await relayResponse(
			new Response(new Uint8Array([1, 2]), {
				headers: { "content-length": "2" },
			}),
			{ method: "HEAD" },
			"video/mp4",
		);
		expect(await collect(head.body)).toEqual([]);
		expect(head.size).toBe(2);
		const live = await relayResponse(
			new Response(new Uint8Array([9]), { headers: { "content-length": "1" } }),
			{ method: "GET" },
			"video/mp4",
			true,
		);
		expect(live).not.toHaveProperty("size");
		expect(live).not.toHaveProperty("range");
		expect(live.unbounded).toBe(true);
		expect(await collect(live.body)).toEqual([9]);
	});
});
