import { describe, expect, it } from "vitest";
import { mediaRequestOf, toWebResponse } from "../src/media";

const req = (url: string, range?: string, method = "GET") => ({
	url,
	method,
	headers: { get: (n: string) => (n === "range" ? (range ?? null) : null) },
});

describe("media requests", () => {
	it("recognises only skyhold://ui/_media/ URLs", () => {
		expect(
			mediaRequestOf(req("skyhold://ui/_media/immich/a1:screen", "bytes=0-")),
		).toEqual({
			path: "/_media/immich/a1:screen",
			method: "GET",
			range: "bytes=0-",
		});
		expect(mediaRequestOf(req("skyhold://ui/index.html"))).toBeNull();
		expect(mediaRequestOf(req("skyhold://other/_media/immich/a1"))).toBeNull();
		expect(mediaRequestOf(req("https://ui/_media/immich/a1"))).toBeNull();
	});
});

describe("toWebResponse", () => {
	it("streams the body with status and headers", async () => {
		const chunks = [Uint8Array.from([1, 2]), Uint8Array.from([3])];
		const body = Object.assign(
			(async function* () {
				yield* chunks;
			})(),
			{ cancel: () => {} },
		);
		const res = toWebResponse({
			status: 206,
			headers: { "Content-Type": "video/mp4", "Content-Range": "bytes 0-2/10" },
			body,
		});
		expect(res.status).toBe(206);
		expect(res.headers.get("content-range")).toBe("bytes 0-2/10");
		expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([1, 2, 3]);
	});

	it("cancels the transfer when the reader goes away", async () => {
		let cancelled = false;
		const body = Object.assign(
			(async function* () {
				for (;;) yield Uint8Array.from([0]);
			})(),
			{ cancel: () => (cancelled = true) },
		);
		const res = toWebResponse({ status: 200, headers: {}, body });
		const reader = res.body!.getReader();
		await reader.read();
		await reader.cancel();
		expect(cancelled).toBe(true);
	});

	it("answers without a body for errors", () => {
		expect(toWebResponse({ status: 404, headers: {} }).status).toBe(404);
	});
});
