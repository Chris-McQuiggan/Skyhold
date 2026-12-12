import {
	createMediaChannelPair,
	MEDIA_LIMITS,
	QUERY_LIMITS,
	runPlugin,
	type PhotoAsset,
	type PhotosState,
	type PluginDefinition,
} from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BridgeClient, createPortPair } from "../src";
import type { PluginInstanceConfig, SdkConnection } from "../src/plugins/host";
import { makeCore } from "./helpers";

afterEach(() => vi.useRealTimers());

interface Control {
	hang: boolean;
	crash?: () => void;
	/** Params of every query the host sent to the plugin. */
	sent?: unknown[];
}

/** An in-process plugin behind an SdkConnection with a media port, like the shell's launcher. */
function inProcess(
	definition: PluginDefinition,
	control: Control = { hang: false },
) {
	return (_config: PluginInstanceConfig): SdkConnection => {
		const toPlugin: Array<(m: unknown) => void> = [];
		const toHost: Array<(m: unknown) => void> = [];
		const exits: Array<(r: string) => void> = [];
		const [hostMedia, pluginMedia] = createMediaChannelPair();
		let alive = true;
		runPlugin(definition, {
			send: (m) =>
				alive &&
				queueMicrotask(() => toHost.forEach((l) => l(structuredClone(m)))),
			onMessage: (l) => toPlugin.push(l),
			onMediaChannel: (l) => l(pluginMedia),
		});
		control.crash = () => exits.forEach((l) => l("crashed"));
		return {
			send: (m) => {
				if (!alive) return;
				const method = (m as { method?: string }).method;
				if (method === "capability.query")
					control.sent?.push(
						(m as { params?: { params?: unknown } }).params?.params,
					);
				if (control.hang && method === "capability.query") return;
				queueMicrotask(() => toPlugin.forEach((l) => l(structuredClone(m))));
			},
			onMessage: (l) => toHost.push(l),
			onExit: (l) => exits.push(l),
			kill: () => {
				alive = false;
			},
			media: hostMedia,
		} as SdkConnection;
	};
}

const asset = (id: string): PhotoAsset => ({
	id,
	kind: "image",
	takenAt: "2024-08-17T14:32:00+01:00",
	width: 4000,
	height: 3000,
	image: { small: `${id}:small`, screen: `${id}:screen`, full: `${id}:full` },
});

const state: PhotosState = {
	version: 1,
	features: {
		people: true,
		tags: true,
		folders: false,
		places: true,
		markers: false,
		textSearch: false,
		memories: false,
		video: true,
	},
	sources: [{ id: "al1", kind: "album", name: "Summer", cover: "a1:small" }],
	updatedAt: "2026-11-22T10:00:00Z",
};

const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const video = Uint8Array.from({ length: 1000 }, (_, i) => i % 256);

function photosPlugin(
	overrides: Partial<PluginDefinition> = {},
): PluginDefinition {
	return {
		pluginId: "test-photos",
		version: "1.0.0",
		provides: ["photos"],
		queries: {
			"photos.list": (params) => {
				const { limit = 2 } = params as { limit?: number };
				return {
					assets: [asset("a1"), asset("a2")].slice(0, limit),
					nextCursor: "c2",
				};
			},
			"photos.get": () => ({
				...asset("a1"),
				people: [],
				tags: [],
				// A required field of the wrong type refuses the answer (ADR-041).
				albums: "none",
				rating: 42,
			}),
		},
		media: async ({ ref }) => {
			if (ref === "a1:screen") return { contentType: "image/jpeg", body: jpeg };
			if (ref === "a1:small")
				return { contentType: "image/jpeg", body: jpeg, maxAge: 60 };
			if (ref === "v1") return { contentType: "video/mp4", body: video };
			return null;
		},
		start(ctx) {
			ctx.publish("photos", state);
		},
		...overrides,
	};
}

const config: PluginInstanceConfig = {
	instanceId: "immich",
	pluginId: "test-photos",
	entry: "in-process",
	settings: {},
	credentials: { apiKey: "secret" },
	grants: [],
	dataDir: "/tmp/immich",
};

async function setup(
	definition = photosPlugin(),
	control: Control = { hang: false },
) {
	const core = makeCore({ pluginLauncher: inProcess(definition, control) });
	core.plugins.add(config);
	await vi.advanceTimersByTimeAsync(0);
	const [server, clientPort] = createPortPair();
	core.connect(server, "ui");
	const client = new BridgeClient(clientPort);
	return { core, client };
}

async function body(res: {
	body?: AsyncIterable<Uint8Array>;
}): Promise<number[]> {
	const out: number[] = [];
	for await (const chunk of res.body ?? []) out.push(...chunk);
	return out;
}

describe("capability queries", () => {
	it("passes on only the contract's fields, with text normalised (ADR-041)", async () => {
		const { core, client } = await setup(
			photosPlugin({
				queries: {
					"photos.list": () => ({
						assets: [{ ...asset("a1"), exif: { secret: "x" } }],
						debug: "dropped",
					}),
					"photos.get": () => ({
						...asset("a1"),
						people: [{ id: "p1", name: "Sam\u0000\nJones", tracking: 1 }],
						tags: [],
						albums: [],
						description: "Line one\r\nLine two\u0007",
					}),
				},
				start(ctx) {
					ctx.publish("photos", {
						...state,
						sources: [
							{ ...state.sources[0], name: "Sum\u0000mer", owner: "x" },
						],
						telemetry: true,
					});
				},
			}),
		);
		const data = core.state.get("plugins.capabilities.photos") as {
			data: Record<string, unknown>;
		};
		expect(data.data).not.toHaveProperty("telemetry");
		expect(data.data.sources).toEqual([
			{
				id: "immich/al1",
				kind: "album",
				name: "Summer",
				cover: "/_media/immich/a1:small",
			},
		]);
		const list = client.query("photos", "photos.list", {});
		await vi.advanceTimersByTimeAsync(0);
		const listed = (await list) as {
			ok: true;
			result: Record<string, unknown>;
		};
		expect(listed.result).not.toHaveProperty("debug");
		expect(listed.result.assets).toEqual([
			expect.not.objectContaining({ exif: expect.anything() }),
		]);
		const get = client.query("photos", "photos.get", { id: "immich/a1" });
		await vi.advanceTimersByTimeAsync(0);
		expect(await get).toMatchObject({
			ok: true,
			result: {
				people: [{ id: "immich/p1", name: "Sam Jones" }],
				description: "Line one\nLine two",
			},
		});
		const got = (await get) as { ok: true; result: { people: object[] } };
		expect(got.result.people[0]).not.toHaveProperty("tracking");
	});

	it("drops a bad optional value, keeping the rest of the answer (ADR-041)", async () => {
		const { client } = await setup(
			photosPlugin({
				queries: {
					"photos.list": () => ({ assets: [] }),
					"photos.get": () => ({
						...asset("a1"),
						timeZone: "Mars/Olympus",
						people: [{ id: "p1", name: "Sam", face: "https://x.example/f" }],
						tags: [],
						albums: [],
					}),
				},
			}),
		);
		const get = client.query("photos", "photos.get", { id: "immich/a1" });
		await vi.advanceTimersByTimeAsync(0);
		const got = (await get) as {
			ok: true;
			result: { timeZone?: string; people: Array<Record<string, unknown>> };
		};
		expect(got.ok).toBe(true);
		expect(got.result).not.toHaveProperty("timeZone");
		expect(got.result.people).toEqual([{ id: "immich/p1", name: "Sam" }]);
	});

	it("records the queries and media an instance declares", async () => {
		const { core } = await setup();
		expect(core.state.get("plugins.instances.immich")).toMatchObject({
			status: "ok",
			queries: ["photos.list", "photos.get"],
			media: true,
		});
	});

	it("answers through the bridge with ids prefixed and media refs rewritten to URLs", async () => {
		const { client } = await setup();
		const pending = client.query("photos", "photos.list", { limit: 1 });
		await vi.advanceTimersByTimeAsync(0);
		const outcome = await pending;
		expect(outcome).toEqual({
			ok: true,
			result: {
				assets: [
					{
						...asset("a1"),
						id: "immich/a1",
						image: {
							small: "/_media/immich/a1:small",
							screen: "/_media/immich/a1:screen",
							full: "/_media/immich/a1:full",
						},
					},
				],
				nextCursor: "immich/c2",
			},
		});
	});

	it("prefixes ids and rewrites refs in published state too", async () => {
		const { core } = await setup();
		expect(core.state.get("plugins.capabilities.photos")).toMatchObject({
			provider: "immich",
			data: {
				sources: [{ id: "immich/al1", cover: "/_media/immich/a1:small" }],
			},
		});
	});

	it("rejects bad parameters before they reach the plugin, and bad results after", async () => {
		const { core } = await setup();
		expect(
			await core.queries.query("photos", "photos.list", { limit: 5000 }),
		).toMatchObject({
			ok: false,
			error: { code: "invalid-params" },
		});
		const bad = core.queries.query("photos", "photos.get", { id: "immich/a1" });
		await vi.advanceTimersByTimeAsync(0);
		expect(await bad).toMatchObject({
			ok: false,
			error: { code: "invalid-result" },
		});
		expect(
			await core.queries.query("photos", "photos.delete", {}),
		).toMatchObject({
			ok: false,
			error: { code: "unknown-query" },
		});
		expect(await core.queries.query("weather.current", "x", {})).toMatchObject({
			ok: false,
			error: { code: "unknown-query" },
		});
	});

	it("refuses ids that did not come from this hub", async () => {
		const { core } = await setup();
		expect(
			await core.queries.query("photos", "photos.get", { id: "a1" }),
		).toMatchObject({ ok: false, error: { code: "invalid-params" } });
	});

	it("reports no provider for a query nobody answers", async () => {
		const { core } = await setup();
		expect(
			await core.queries.query("photos", "photos.timeline", {}),
		).toMatchObject({
			ok: false,
			error: { code: "no-provider" },
		});
	});

	it("times out a query the plugin never answers, with at most four in flight", async () => {
		const { core } = await setup(photosPlugin(), { hang: true });
		const sent: unknown[] = [];
		const outcomes = Array.from({ length: 5 }, () =>
			core.queries.query("photos", "photos.list", {}).then((o) => sent.push(o)),
		);
		await vi.advanceTimersByTimeAsync(QUERY_LIMITS.timeoutMs + 1);
		// The first four timed out; the fifth only started when a slot was handed over.
		expect(sent).toHaveLength(QUERY_LIMITS.inFlightPerInstance);
		await vi.advanceTimersByTimeAsync(QUERY_LIMITS.timeoutMs + 1);
		await Promise.all(outcomes);
		expect(sent).toHaveLength(5);
		expect(sent[0]).toMatchObject({ ok: false, error: { code: "timeout" } });
	});

	it("fails a query in flight at once when the plugin crashes", async () => {
		const control: Control = { hang: true };
		const { core } = await setup(photosPlugin(), control);
		const pending = core.queries.query("photos", "photos.list", {});
		await vi.advanceTimersByTimeAsync(0);
		control.crash!();
		await vi.advanceTimersByTimeAsync(0);
		expect(await pending).toMatchObject({
			ok: false,
			error: { code: "unavailable" },
		});
	});

	it("drops a queued query when its bridge session closes", async () => {
		const control: Control = { hang: true, sent: [] };
		const { core } = await setup(photosPlugin(), control);
		// Fill every slot with queries that never answer.
		const busy = Array.from(
			{ length: QUERY_LIMITS.inFlightPerInstance },
			(_, i) =>
				core.queries.query("photos", "photos.list", {
					cursor: `immich/busy${i}`,
				}),
		);
		const [server, clientPort] = createPortPair();
		const disconnect = core.connect(server, "ui");
		void new BridgeClient(clientPort).query("photos", "photos.list", {
			cursor: "immich/from-closed-session",
		});
		await vi.advanceTimersByTimeAsync(0);
		const waiting = core.queries.query("photos", "photos.list", {
			cursor: "immich/still-wanted",
		});
		await vi.advanceTimersByTimeAsync(0);
		disconnect();

		// When the slots free up, only the query whose consumer is still there runs.
		await vi.advanceTimersByTimeAsync(QUERY_LIMITS.timeoutMs + 1);
		await Promise.all(busy);
		const cursors = (control.sent as Array<{ cursor?: string }>).map(
			(p) => p.cursor,
		);
		expect(cursors).toContain("still-wanted");
		expect(cursors).not.toContain("from-closed-session");
		await vi.advanceTimersByTimeAsync(QUERY_LIMITS.timeoutMs + 1);
		expect(await waiting).toMatchObject({
			ok: false,
			error: { code: "timeout" },
		});
	});

	it("returns cancelled for a query whose consumer has already gone", async () => {
		const { core } = await setup();
		const gone = new AbortController();
		gone.abort();
		expect(
			await core.queries.query("photos", "photos.list", {}, gone.signal),
		).toMatchObject({ ok: false, error: { code: "cancelled" } });
	});

	it("serves queries to the ui channel only", async () => {
		const { core } = await setup();
		const [server, clientPort] = createPortPair();
		core.connect(server, "mqtt");
		const remote = new BridgeClient(clientPort);
		const pending = remote.query("photos", "photos.list", {});
		await vi.advanceTimersByTimeAsync(0);
		expect(await pending).toMatchObject({
			ok: false,
			error: { code: "not-allowed" },
		});
	});
});

describe("several providers", () => {
	/** Each instance answers with its own name, so routing is visible in the result. */
	const named = photosPlugin({
		queries: {
			"photos.list": (params, ctx) => {
				const { cursor, sources } = params as {
					cursor?: string;
					sources?: Array<{ id?: string }>;
				};
				const seen = sources?.[0]?.id ?? cursor ?? "start";
				return {
					assets: [asset(ctx.instanceId)],
					// Echo what the plugin received; ids may contain "/" (folder paths).
					nextCursor: `${ctx.instanceId}:${seen}`,
				};
			},
		},
	});

	async function two() {
		const core = makeCore({ pluginLauncher: inProcess(named) });
		core.plugins.add(config);
		core.plugins.add({
			...config,
			instanceId: "immich2",
			dataDir: "/tmp/immich2",
		});
		await vi.advanceTimersByTimeAsync(0);
		return core;
	}

	const list = async (
		core: Awaited<ReturnType<typeof two>>,
		params: unknown,
	) => {
		const pending = core.queries.query("photos", "photos.list", params);
		await vi.advanceTimersByTimeAsync(0);
		return pending;
	};

	it("routes by the instance in the ids and strips it before the plugin sees them", async () => {
		const core = await two();
		expect(
			await list(core, { sources: [{ kind: "album", id: "immich2/al1" }] }),
		).toMatchObject({
			ok: true,
			result: {
				assets: [{ id: "immich2/immich2" }],
				nextCursor: "immich2/immich2:al1",
			},
		});
		expect(await list(core, { cursor: "immich/c9" })).toMatchObject({
			ok: true,
			result: { nextCursor: "immich/immich:c9" },
		});
	});

	it("refuses ids from two providers in one query", async () => {
		const core = await two();
		expect(
			await list(core, {
				sources: [
					{ kind: "album", id: "immich/al1" },
					{ kind: "album", id: "immich2/al2" },
				],
			}),
		).toMatchObject({ ok: false, error: { code: "invalid-params" } });
	});

	it("keeps provider folder and tag paths intact after the prefix", async () => {
		const core = await two();
		expect(
			await list(core, {
				sources: [{ kind: "folder", id: "immich/library/2024/summer" }],
			}),
		).toMatchObject({
			ok: true,
			result: { nextCursor: "immich/immich:library/2024/summer" },
		});
	});

	it("reports an instance named in the ids that is not running", async () => {
		const core = await two();
		core.plugins.status("immich2")!.status = "down";
		expect(
			await list(core, { sources: [{ kind: "album", id: "immich2/al1" }] }),
		).toMatchObject({ ok: false, error: { code: "unavailable" } });
	});
});

describe("media path", () => {
	it("serves an issued image with caching headers", async () => {
		const { core } = await setup();
		const res = core.media.fetch({
			path: "/_media/immich/a1:small",
			method: "GET",
		});
		await vi.advanceTimersByTimeAsync(0);
		const response = await res;
		expect(response.status).toBe(200);
		expect(response.headers).toMatchObject({
			"Content-Type": "image/jpeg",
			"Content-Length": String(jpeg.byteLength),
			"Cache-Control": "private, max-age=60",
		});
		expect(await body(response)).toEqual([...jpeg]);
	});

	it("serves only refs the core has issued", async () => {
		const { core } = await setup();
		// a1:full is a valid ref the plugin knows, but no data has mentioned it yet.
		expect(
			(
				await core.media.fetch({
					path: "/_media/immich/a1:full",
					method: "GET",
				})
			).status,
		).toBe(404);
		expect(
			(await core.media.fetch({ path: "/_media/immich/../x", method: "GET" }))
				.status,
		).toBe(404);
		expect(
			(
				await core.media.fetch({
					path: "/_media/other/a1:small",
					method: "GET",
				})
			).status,
		).toBe(404);
		expect(
			(
				await core.media.fetch({
					path: "/_media/immich/a1:small",
					method: "POST",
				})
			).status,
		).toBe(405);
	});

	it("answers byte ranges with 206 for video", async () => {
		const { core } = await setup();
		core.media.url("immich", "v1");
		const pending = core.media.fetch({
			path: "/_media/immich/v1",
			method: "GET",
			range: "bytes=10-19",
		});
		await vi.advanceTimersByTimeAsync(0);
		const response = await pending;
		expect(response.status).toBe(206);
		expect(response.headers).toMatchObject({
			"Content-Type": "video/mp4",
			"Content-Range": "bytes 10-19/1000",
			"Content-Length": "10",
			"Accept-Ranges": "bytes",
		});
		expect(await body(response)).toEqual([...video.subarray(10, 20)]);
	});

	it("gives 404 for a ref the plugin no longer knows and 503 when the instance is down", async () => {
		const { core } = await setup();
		core.media.url("immich", "gone:screen");
		const missing = core.media.fetch({
			path: "/_media/immich/gone:screen",
			method: "GET",
		});
		await vi.advanceTimersByTimeAsync(0);
		expect((await missing).status).toBe(404);

		core.plugins.status("immich")!.status = "down";
		expect(
			(
				await core.media.fetch({
					path: "/_media/immich/a1:small",
					method: "GET",
				})
			).status,
		).toBe(503);
	});

	it("answers HEAD without a body", async () => {
		const { core } = await setup();
		const pending = core.media.fetch({
			path: "/_media/immich/a1:small",
			method: "HEAD",
		});
		await vi.advanceTimersByTimeAsync(0);
		const response = await pending;
		expect(response.status).toBe(200);
		expect(response.body).toBeUndefined();
	});

	it("gives 504 when the plugin does not answer in time", async () => {
		const { core } = await setup(
			photosPlugin({ media: () => new Promise(() => {}) }),
		);
		const pending = core.media.fetch({
			path: "/_media/immich/a1:small",
			method: "GET",
		});
		await vi.advanceTimersByTimeAsync(MEDIA_LIMITS.headTimeoutMs + 1);
		expect((await pending).status).toBe(504);
	});
});

describe("text tracks (ADR-019)", () => {
	const enc = (s: string) => new TextEncoder().encode(s);
	const vtt = enc("WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n");
	const bom = Uint8Array.from([0xef, 0xbb, 0xbf, ...vtt]);
	const srt = enc("1\n00:00:00,000 --> 00:00:01,000\nHello\n");
	const big = new Uint8Array(2 * 1024 * 1024 + 1).fill(0x41);
	big.set(enc("WEBVTT\n"));
	const tracks = () =>
		photosPlugin({
			media: async ({ ref }) => {
				const body = { t1: vtt, t2: bom, t3: srt, t4: big }[ref];
				return body ? { contentType: "text/vtt", body } : null;
			},
		});
	const get = async (
		core: Awaited<ReturnType<typeof setup>>["core"],
		ref: string,
		range?: string,
	) => {
		core.media.url("immich", ref);
		const pending = core.media.fetch({
			path: `/_media/immich/${ref}`,
			method: "GET",
			...(range ? { range } : {}),
		});
		await vi.advanceTimersByTimeAsync(0);
		return pending;
	};

	it("serves a WebVTT file, with or without a byte order mark, as UTF-8 text", async () => {
		const { core } = await setup(tracks());
		const r = await get(core, "t1");
		expect(r.status).toBe(200);
		expect(r.headers).toMatchObject({
			"Content-Type": "text/vtt; charset=utf-8",
			"X-Content-Type-Options": "nosniff",
			"Content-Length": String(vtt.byteLength),
		});
		expect(r.headers["Accept-Ranges"]).toBeUndefined();
		expect(await body(r)).toEqual([...vtt]);
		expect((await get(core, "t2")).status).toBe(200);
	});

	it("refuses a file without the WEBVTT header, an oversized file and a ranged request", async () => {
		const { core } = await setup(tracks());
		expect((await get(core, "t3")).status).toBe(502);
		expect((await get(core, "t4")).status).toBe(502);
		expect((await get(core, "t1", "bytes=0-9")).status).toBe(502);
	});
});
