import { describe, expect, it } from "vitest";
import {
	failureFields,
	restClient,
	RestError,
	restUrl,
	type RestOptions,
} from "../src/rest";

interface Call {
	url: string;
	init: RequestInit;
}

/** A fetch answering every request with `answer`, keeping what was asked. */
function server(answer: (call: Call) => Response | Promise<Response>) {
	const calls: Call[] = [];
	const fetch: typeof globalThis.fetch = async (input, init = {}) => {
		const call = { url: String(input), init };
		calls.push(call);
		return answer(call);
	};
	return { calls, fetch };
}

const client = (
	fetch: typeof globalThis.fetch,
	options: Partial<RestOptions> = {},
) =>
	restClient({
		service: "Shelf",
		baseUrl: "https://shelf.test/api/",
		headers: { "x-api-key": "k" },
		fetch,
		...options,
	});

const headersOf = (c: Call | undefined) =>
	c?.init.headers as Record<string, string>;

/** A server that never answers: the request ends only when it is aborted. */
const hanging: typeof fetch = (_input, init) =>
	new Promise((_, reject) => {
		init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
	});

/** A body that arrives after `ms`, or fails if the request is aborted first. */
const lateBody = (signal: AbortSignal | null | undefined, ms: number) =>
	new ReadableStream<Uint8Array>({
		start(controller) {
			const timer = setTimeout(() => {
				controller.enqueue(new TextEncoder().encode('{"late":true}'));
				controller.close();
			}, ms);
			signal?.addEventListener("abort", () => {
				clearTimeout(timer);
				controller.error(signal.reason);
			});
		},
	});

const failure = (p: Promise<unknown>) =>
	p.then(
		() => null,
		(e: unknown) => e,
	);

describe("REST URLs", () => {
	it("adds the path and query, leaving out undefined values and repeating arrays", () => {
		expect(
			restUrl("https://shelf.test/api", "/items", {
				limit: 5,
				desc: true,
				missing: undefined,
				tags: ["a b", "c"],
			}),
		).toBe("https://shelf.test/api/items?limit=5&desc=true&tags=a+b&tags=c");
	});
});

describe("the REST client for plugins", () => {
	it("sends the service's headers, asks for JSON, and sends a body as JSON", async () => {
		const s = server(() => Response.json({ id: 1 }));
		const api = client(s.fetch);
		expect(api.baseUrl).toBe("https://shelf.test/api");
		await expect(
			api.json("/items", {
				method: "POST",
				body: { name: "x" },
				query: { a: 1 },
			}),
		).resolves.toEqual({ id: 1 });
		expect(s.calls[0]?.url).toBe("https://shelf.test/api/items?a=1");
		expect(s.calls[0]?.init).toMatchObject({
			method: "POST",
			body: '{"name":"x"}',
		});
		expect(headersOf(s.calls[0])).toEqual({
			"x-api-key": "k",
			Accept: "application/json",
			"Content-Type": "application/json",
		});
		expect(s.calls[0]?.init.redirect).toBeUndefined();
	});

	it("asks for any type of bytes, with a range when given", async () => {
		const s = server(
			() =>
				new Response(new Uint8Array([1, 2, 3]), {
					status: 206,
					headers: { "content-range": "bytes 0-2/10" },
				}),
		);
		const r = await client(s.fetch).bytes("/file", { range: "bytes=0-2" });
		expect([...r.bytes]).toEqual([1, 2, 3]);
		expect(r.status).toBe(206);
		expect(r.headers.get("content-range")).toBe("bytes 0-2/10");
		expect(headersOf(s.calls[0])).toMatchObject({
			Accept: "*/*",
			Range: "bytes=0-2",
		});
	});

	it("refuses redirects when asked to", async () => {
		const s = server(() => new Response(""));
		await client(s.fetch, { noRedirects: true }).text("/x");
		expect(s.calls[0]?.init.redirect).toBe("error");
	});

	it("turns a failing status into an error kind with the service's name", async () => {
		const cases: Array<[number, string, string]> = [
			[401, "auth", "Shelf refused the credential"],
			[403, "forbidden", "Shelf refused that"],
			[404, "not-found", "Not found in Shelf"],
			[502, "unavailable", "Shelf is not available"],
			[503, "unavailable", "Shelf is not available"],
			[504, "unavailable", "Shelf is not available"],
			[500, "http", "Shelf answered 500"],
		];
		for (const [status, kind, message] of cases) {
			const s = server(() => new Response("no", { status }));
			const error = await failure(client(s.fetch).json("/x"));
			expect(error).toBeInstanceOf(RestError);
			expect(error).toMatchObject({ kind, message, status });
		}
	});

	it("uses the service's own words and kinds for a status", async () => {
		const s = server(() => new Response("", { status: 403 }));
		const error = await failure(
			client(s.fetch, {
				kinds: { 403: "auth" },
				messages: { 403: "Shelf rejected the key" },
			}).json("/x"),
		);
		expect(error).toMatchObject({
			kind: "auth",
			message: "Shelf rejected the key",
			status: 403,
		});
	});

	it("tells an empty answer from one that is not JSON", async () => {
		const empty = server(() => new Response(null, { status: 204 }));
		await expect(client(empty.fetch).optionalJson("/x")).resolves.toBe(
			undefined,
		);
		expect(await failure(client(empty.fetch).json("/x"))).toMatchObject({
			kind: "http",
			message: "Shelf sent no data",
		});
		const plain = server(() => new Response("OK"));
		expect(await failure(client(plain.fetch).json("/x"))).toMatchObject({
			kind: "http",
			message: "Shelf sent an answer that is not JSON",
		});
		// `false` is data, not an empty answer.
		const no = server(() => Response.json(false));
		await expect(client(no.fetch).json("/x")).resolves.toBe(false);
	});

	it("calls a request that runs out of time a timeout, not a network failure", async () => {
		const error = await failure(client(hanging).withTimeout(20).json("/items"));
		expect(error).toBeInstanceOf(RestError);
		expect(error).toMatchObject({
			kind: "timeout",
			message: "Shelf did not answer in time",
		});
	});

	it("calls a broken connection a network failure", async () => {
		const broken: typeof fetch = async () => {
			throw new TypeError("fetch failed");
		};
		expect(await failure(client(broken).json("/items"))).toMatchObject({
			kind: "network",
			message: "Cannot reach Shelf (TypeError)",
		});
	});

	it("applies the time limit to reading the body too", async () => {
		const s = server((c) => new Response(lateBody(c.init.signal, 200)));
		expect(
			await failure(client(s.fetch, { timeoutMs: 20 }).json("/items")),
		).toMatchObject({ kind: "timeout" });
	});

	it("applies a stream's time limit to its headers only", async () => {
		const s = server((c) => new Response(lateBody(c.init.signal, 60)));
		const res = await client(s.fetch, { streamTimeoutMs: 20 }).stream("/file");
		await expect(res.text()).resolves.toBe('{"late":true}');
		expect(headersOf(s.calls[0])).toMatchObject({ Accept: "*/*" });
		expect(
			await failure(client(hanging, { streamTimeoutMs: 20 }).stream("/file")),
		).toMatchObject({ kind: "timeout" });
	});

	it("keeps its service, headers and options with another time limit", async () => {
		const s = server(() => new Response("", { status: 401 }));
		const error = await failure(
			client(s.fetch, { messages: { 401: "Shelf refused the key" } })
				.withTimeout(1000)
				.text("/x"),
		);
		expect(error).toMatchObject({ message: "Shelf refused the key" });
		expect(headersOf(s.calls[0])).toMatchObject({ "x-api-key": "k" });
	});
});

describe("logging a failure", () => {
	it("gives the kind and status, never the message", () => {
		expect(
			failureFields(new RestError("auth", "Shelf refused the key", 401)),
		).toEqual({
			kind: "auth",
			status: 401,
		});
		expect(
			failureFields(new RestError("timeout", "Shelf did not answer")),
		).toEqual({
			kind: "timeout",
		});
		expect(failureFields(new Error("token abc in a URL"))).toEqual({
			kind: "error",
		});
	});
});
