import { afterEach, describe, expect, it, vi } from "vitest";
import { SDK_API_VERSION } from "../src/protocol";
import {
	parentPortTransport,
	PluginError,
	runPlugin,
	type PluginContext,
	type PluginDefinition,
	type PluginTransport,
} from "../src/runtime";

/** A transport the test drives: `request` sends a message and waits for its answer. */
function transport() {
	const sent: Array<Record<string, unknown>> = [];
	let listener: ((m: unknown) => void) | null = null;
	let id = 100;
	const t: PluginTransport = {
		send: (m) => void sent.push(m as unknown as Record<string, unknown>),
		onMessage: (l) => {
			listener = l;
		},
	};
	const push = (m: unknown) => listener!(m);
	const request = async (method: string, params?: unknown) => {
		const rid = id++;
		push({ jsonrpc: "2.0", id: rid, method, ...(params ? { params } : {}) });
		await vi.waitFor(() => expect(sent.some((s) => s.id === rid)).toBe(true));
		return sent.find((s) => s.id === rid)!;
	};
	return { t, sent, push, request };
}

const hello = (over: Record<string, unknown> = {}) => ({
	apiVersion: SDK_API_VERSION,
	instanceId: "x",
	settings: { a: 1 },
	credentials: {},
	dataDir: "/data/x",
	...over,
});

function plugin(over: Partial<PluginDefinition> = {}) {
	let ctx: PluginContext | null = null;
	const definition: PluginDefinition = {
		pluginId: "test",
		version: "1.0.0",
		provides: ["lists"],
		queries: {
			"lists.items": (p) => ({ echo: p }),
		},
		commands: {
			ok: () => undefined,
			refused: () => {
				throw new PluginError("read-only", "That list is read-only");
			},
			broken: () => {
				throw new Error("boom");
			},
		},
		start: (c) => {
			ctx = c;
		},
		stop: vi.fn(),
		...over,
	};
	return { definition, context: () => ctx! };
}

describe("plugin runtime", () => {
	it("says hello with its claims, and starts with a context that talks to the host", async () => {
		const tr = transport();
		const p = plugin({
			castDeviceId: () => "uuid-1",
			webPage: async () => ({ html: "<p>" }) as never,
			widgets: (s) => [{ key: "k", type: "lists", settings: s }] as never,
			webWidgets: () => {
				throw new Error("bad settings");
			},
		});
		runPlugin(p.definition, tr.t);
		const r = await tr.request("hello", hello());
		expect(r.result).toMatchObject({
			pluginId: "test",
			version: "1.0.0",
			provides: ["lists"],
			queries: ["lists.items"],
			commands: ["ok", "refused", "broken"],
			castDeviceId: "uuid-1",
			webPages: true,
			widgets: [{ key: "k", type: "lists", settings: { a: 1 } }],
		});
		expect(r.result).not.toHaveProperty("webWidgets");
		const ctx = p.context();
		ctx.publish("lists", { v: 1 });
		ctx.health("degraded", "Slow", "admin" as never);
		ctx.health("degraded", "No pictures", undefined, ["photos"]);
		ctx.log("info", "Hello");
		ctx.suggestTimer({ durationMs: 1000 } as never);
		ctx.cast.load({ url: "u" } as never);
		ctx.cast.transport({ action: "pause" } as never);
		ctx.cast.volume({ level: 5 } as never);
		ctx.cast.queued(true);
		const methods = tr.sent.filter((s) => !("id" in s)).map((s) => s.method);
		expect(methods).toEqual([
			"state.update",
			"health",
			"health",
			"log",
			"timers.suggest",
			"cast.load",
			"cast.transport",
			"cast.volume",
			"cast.queued",
		]);
		expect(tr.sent.find((s) => s.method === "cast.queued")!.params).toEqual({
			next: true,
		});
		expect(
			tr.sent.filter((s) => s.method === "health").map((s) => s.params),
		).toEqual([
			{ status: "degraded", reason: "Slow", visibility: "admin" },
			{ status: "degraded", reason: "No pictures", stale: ["photos"] },
		]);
	});

	it("knows which hub it runs on, with an older host too", async () => {
		const p = plugin({ probe: async (q) => ({ ok: true, hub: q.hubId }) });
		const tr = transport();
		runPlugin(p.definition, tr.t);
		await tr.request("hello", hello({ hubId: "kitchen" }));
		expect(p.context().hubId).toBe("kitchen");
		const probed = await tr.request("probe", { hubId: "kitchen" });
		expect(probed.result).toEqual({ ok: true, hub: "kitchen" });
		const older = transport();
		runPlugin(p.definition, older.t);
		await older.request("hello", hello());
		expect(p.context().hubId).toBe("skyhold");
	});

	it("refuses another API version", async () => {
		const tr = transport();
		runPlugin(plugin().definition, tr.t);
		const r = await tr.request("hello", hello({ apiVersion: 999 }));
		expect(r.error).toMatchObject({ message: "Unsupported API version" });
	});

	it("answers queries and commands, with a plugin's own error code", async () => {
		const tr = transport();
		runPlugin(plugin().definition, tr.t);
		// Nothing before hello.
		expect(
			(
				await tr.request("capability.query", {
					capability: "lists",
					query: "lists.items",
				})
			).error,
		).toBeDefined();
		await tr.request("hello", hello());
		expect(
			(
				await tr.request("capability.query", {
					capability: "lists",
					query: "lists.items",
					params: { n: 1 },
				})
			).result,
		).toEqual({ echo: { n: 1 } });
		expect(
			(
				await tr.request("capability.query", {
					capability: "photos",
					query: "lists.items",
				})
			).error,
		).toMatchObject({ message: "Unknown query lists.items" });
		expect(
			(await tr.request("command.invoke", { commandId: "ok" })).result,
		).toBeNull();
		expect(
			(await tr.request("command.invoke", { commandId: "nope" })).error,
		).toMatchObject({
			message: "Unknown command nope",
		});
		expect(
			(await tr.request("command.invoke", { commandId: "refused" })).error,
		).toMatchObject({
			message: "That list is read-only",
			data: { code: "read-only" },
		});
		expect(
			(await tr.request("command.invoke", { commandId: "broken" })).error,
		).toMatchObject({
			message: "boom",
		});
	});

	it("invokes core commands and cast authorisation through the host", async () => {
		const tr = transport();
		const p = plugin();
		runPlugin(p.definition, tr.t);
		await tr.request("hello", hello());
		const ctx = p.context();
		const done = ctx.invoke("notify.raise", { title: "x" });
		const failed = ctx.invoke("notify.raise", {});
		const asked = ctx.cast.authorise({ sender: "phone" } as never);
		const old = ctx.cast.authorise({ sender: "tv" } as never);
		const out = tr.sent.filter(
			(s) => typeof s.method === "string" && "id" in s,
		);
		expect(out.map((s) => s.method)).toEqual([
			"command.invoke",
			"command.invoke",
			"cast.authorise",
			"cast.authorise",
		]);
		tr.push({ jsonrpc: "2.0", id: out[0]!.id, result: { status: "shown" } });
		tr.push({
			jsonrpc: "2.0",
			id: out[1]!.id,
			error: { code: 1, message: "denied" },
		});
		tr.push({ jsonrpc: "2.0", id: out[2]!.id, result: "allow" });
		tr.push({
			jsonrpc: "2.0",
			id: out[3]!.id,
			error: { code: -32601, message: "?" },
		});
		// Answers to nothing pending, and nonsense, are ignored.
		tr.push({ jsonrpc: "2.0", id: 9999, result: 1 });
		tr.push({ jsonrpc: "2.0", id: "x", result: 1 });
		tr.push("not json-rpc");
		expect(await done).toEqual({ status: "shown" });
		await expect(failed).rejects.toThrow("denied");
		expect(await asked).toBe("allow");
		expect(await old).toBe("none");
	});

	it("asks for commands for a person who spoke, and keeps what can be offered", async () => {
		const tr = transport();
		let voice: PluginContext["voice"] | null = null;
		const early: unknown[] = [];
		const p = plugin({
			kinds: ["voice"],
			start: (ctx) => {
				voice = ctx.voice;
				ctx.voice.onState((state) => early.push(state));
			},
		});
		runPlugin(p.definition, tr.t);
		expect((await tr.request("hello", hello())).result).toMatchObject({
			kinds: ["voice"],
		});
		expect(early).toEqual([]);
		tr.push({
			jsonrpc: "2.0",
			method: "voice.state",
			params: { commands: ["widget.open"] },
		});
		expect(early).toEqual([{ commands: ["widget.open"] }]);
		// One that listens only later is told how things are now.
		const late: unknown[] = [];
		voice!.onState((state) => late.push(state));
		expect(late).toEqual(early);

		const opened = voice!.invoke("widget.open", { type: "calendar" });
		const lost = voice!.invoke("media.pause");
		const [first, second] = tr.sent.filter((s) => s.method === "voice.invoke");
		expect(first!.params).toEqual({
			commandId: "widget.open",
			args: { type: "calendar" },
		});
		// A refusal is an answer; only a hub that cannot take the request makes it fail.
		const answer = { status: "failed", code: "zone-busy", message: "busy" };
		tr.push({ jsonrpc: "2.0", id: first!.id, result: answer });
		tr.push({
			jsonrpc: "2.0",
			id: second!.id,
			error: { code: -32603, message: "not a voice assistant" },
		});
		expect(await opened).toEqual(answer);
		await expect(lost).rejects.toThrow("not a voice assistant");

		voice!.words({ heard: "Good morning" });
		voice!.words(null);
		expect(
			tr.sent.filter((s) => s.method === "voice.words").map((s) => s.params),
		).toEqual([{ heard: "Good morning" }, {}]);
		voice!.wait(5000);
		expect(tr.sent.at(-1)).toMatchObject({
			method: "voice.wait",
			params: { ms: 5000 },
		});
	});

	it("passes hub devices, progress and cast status to the plugin", async () => {
		const tr = transport();
		const onHubDevices = vi.fn();
		const onProgress = vi.fn();
		const p = plugin({ onHubDevices, onProgress });
		runPlugin(p.definition, tr.t);
		// Before hello they have nowhere to go.
		tr.push({ jsonrpc: "2.0", method: "hub.devices", params: { ids: ["a"] } });
		await tr.request("hello", hello());
		const status = vi.fn();
		const skip = vi.fn();
		p.context().cast.onStatus(status);
		p.context().cast.onSkip(skip);
		tr.push({ jsonrpc: "2.0", method: "hub.devices", params: { ids: ["a"] } });
		tr.push({ jsonrpc: "2.0", method: "media.progress", params: { id: "m" } });
		tr.push({
			jsonrpc: "2.0",
			method: "cast.status",
			params: { state: "playing" },
		});
		tr.push({ jsonrpc: "2.0", method: "cast.skip", params: {} });
		await vi.waitFor(() => expect(status).toHaveBeenCalled());
		expect(skip).toHaveBeenCalledTimes(1);
		expect(onHubDevices).toHaveBeenCalledTimes(1);
		expect(onProgress).toHaveBeenCalledWith({ id: "m" }, expect.anything());
		expect((await tr.request("heartbeat")).result).toBe("ok");
	});

	it("serves web pages, probes, sign-in and lookups only when the plugin has them", async () => {
		const tr = transport();
		runPlugin(plugin().definition, tr.t);
		await tr.request("hello", hello());
		for (const method of ["web.page", "probe", "signIn", "lookup", "made.up"])
			expect((await tr.request(method, {})).error).toMatchObject({
				code: -32601,
			});
		const full = transport();
		runPlugin(
			plugin({
				webPage: async (id) => (id === "none" ? null : ({ html: id } as never)),
				probe: async (p) => ({ ok: true, echo: p }) as never,
				signIn: async () => ({ status: "done" }) as never,
				lookup: async () => ({ choices: [] }) as never,
			}).definition,
			full.t,
		);
		await full.request("hello", hello());
		expect((await full.request("web.page", { id: "a" })).result).toEqual({
			html: "a",
		});
		expect((await full.request("web.page", { id: "none" })).result).toBeNull();
		expect((await full.request("probe")).result).toEqual({
			ok: true,
			echo: { settings: {}, credentials: {} },
		});
		expect((await full.request("signIn", {})).result).toEqual({
			status: "done",
		});
		expect((await full.request("lookup", {})).result).toEqual({ choices: [] });
	});

	it("stops on shutdown", async () => {
		const tr = transport();
		const p = plugin();
		runPlugin(p.definition, tr.t);
		expect((await tr.request("shutdown")).result).toBe("ok");
		expect(p.definition.stop).toHaveBeenCalled();
	});
});

describe("utility process transport", () => {
	const proc = process as unknown as { parentPort?: unknown };
	afterEach(() => {
		delete proc.parentPort;
	});

	it("needs a utility process", () => {
		expect(() => parentPortTransport()).toThrow(
			"Not running in a utility process",
		);
	});

	it("sends and receives through the parent port, and hands over media ports", () => {
		const posted: unknown[] = [];
		let deliver: (e: { data: unknown; ports?: unknown[] }) => void = () => {};
		proc.parentPort = {
			postMessage: (m: unknown) => posted.push(m),
			on: (_e: string, l: typeof deliver) => {
				deliver = l;
			},
		};
		const t = parentPortTransport();
		const messages: unknown[] = [];
		const channels: Array<{
			post(f: unknown): void;
			onFrame(l: (f: unknown) => void): void;
		}> = [];
		t.onMessage((m) => messages.push(m));
		t.onMediaChannel!((c) => channels.push(c as never));
		t.send({ a: 1 } as never);
		deliver({ data: { b: 2 } });
		expect(posted).toEqual([{ a: 1 }]);
		expect(messages).toEqual([{ b: 2 }]);
		let frameListener: (e: { data: unknown }) => void = () => {};
		const media = {
			postMessage: vi.fn(),
			on: (_e: string, l: typeof frameListener) => {
				frameListener = l;
			},
			start: vi.fn(),
		};
		deliver({ data: { skyMediaPort: true }, ports: [media] });
		expect(channels).toHaveLength(1);
		const frames: unknown[] = [];
		channels[0]!.onFrame((f) => frames.push(f));
		expect(media.start).toHaveBeenCalled();
		frameListener({ data: "frame" });
		channels[0]!.post("out");
		expect(frames).toEqual(["frame"]);
		expect(media.postMessage).toHaveBeenCalledWith("out");
		// A port without the media mark is an ordinary message.
		deliver({ data: { c: 3 }, ports: [media] });
		expect(messages).toEqual([{ b: 2 }, { c: 3 }]);
	});
});
