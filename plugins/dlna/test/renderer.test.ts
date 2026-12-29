import { createCore, inProcessLauncher, type CallContext } from "@skyhold/core";
import type {
	CastLoad,
	CastStatus,
	CastTransport,
	CastVolume,
} from "@skyhold/sdk";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Fetcher } from "../src/fetcher";
import { Gena, propertySet } from "../src/gena";
import { createDlnaPlugin, deviceUuid } from "../src/plugin";
import { Renderer } from "../src/renderer";
import { UpnpError } from "../src/soap";
import {
	AV_TRANSPORT,
	CONNECTION_MANAGER,
	RENDERING_CONTROL,
} from "../src/upnp";

const status = (p: Partial<CastStatus> = {}): CastStatus => ({
	state: "stopped",
	positionSec: 0,
	volume: 40,
	muted: false,
	...p,
});

function fakeFetcher(types: Record<string, string>): Fetcher {
	return {
		probe: async (url: string) => {
			const t = Object.entries(types).find(([k]) => url.includes(k))?.[1];
			if (!t) throw new Error("unreachable");
			// A live stream: no size, no ranges.
			if (url.includes("live")) return { contentType: t, ranges: false };
			return { contentType: t, size: 1000, ranges: true };
		},
		open: async () => {
			throw new Error("not in this test");
		},
	} as unknown as Fetcher;
}

function setup() {
	const calls: Array<CastLoad | CastTransport | CastVolume> = [];
	const changes: string[] = [];
	/** What the core was told about an item to follow. */
	const queued: boolean[] = [];
	const r = new Renderer({
		fetcher: fakeFetcher({
			"a.mp3": "audio/mpeg",
			live: "audio/mpeg",
			"v.mp4": "video/mp4",
			"raw.pcm": "audio/L16",
			"art.jpg": "image/jpeg",
		}),
		cast: {
			load: (l) => void calls.push(l),
			transport: (t) => void calls.push(t),
			volume: (v) => void calls.push(v),
			queued: (next) => void queued.push(next),
		},
		log: () => {},
		onChange: (s) => void changes.push(s),
	});
	return { r, calls, changes, queued };
}

const META =
	'<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/"><item><dc:title>Song</dc:title><upnp:albumArtURI>http://192.168.1.20/art.jpg</upnp:albumArtURI><upnp:class>object.item.audioItem</upnp:class></item></DIDL-Lite>';

describe("renderer actions", () => {
	it("answers every action the services declare, and no other", async () => {
		const { r } = setup();
		const services = [AV_TRANSPORT, RENDERING_CONTROL, CONNECTION_MANAGER];
		for (const service of services)
			for (const action of Object.keys(service.actions)) {
				const outcome = await r
					.handle(service.id, action, { InstanceID: "0" }, "x")
					.catch((e: unknown) => e);
				expect(
					outcome instanceof UpnpError ? outcome.code : 0,
					`${service.id}.${action}`,
				).not.toBe(401);
			}
		for (const action of ["Record", "constructor", "toString"])
			await expect(
				r.handle("AVTransport", action, { InstanceID: "0" }, "x"),
			).rejects.toMatchObject({ code: 401 });
	});

	it("loads a cast through refs, never giving the core the sender's URL", async () => {
		const { r, calls } = setup();
		await r.handle(
			"AVTransport",
			"SetAVTransportURI",
			{
				InstanceID: "0",
				CurrentURI: "http://192.168.1.20/a.mp3?token=SECRET",
				CurrentURIMetaData: META,
			},
			"BubbleUPnP",
		);
		const load = calls[0] as CastLoad;
		expect(load).toMatchObject({
			mediaClass: "audio",
			title: "Song",
			sender: "BubbleUPnP",
		});
		expect(load.ref).toMatch(/^c-/);
		expect(load.artworkRef).toMatch(/^c-/);
		expect(JSON.stringify(calls)).not.toContain("192.168");
		await r.handle("AVTransport", "Play", { InstanceID: "0", Speed: "1" }, "x");
		expect(calls.at(-1)).toEqual({ action: "play" });
		r.setStatus(
			status({ state: "playing", positionSec: 65, durationSec: 200 }),
		);
		expect(
			await r.handle(
				"AVTransport",
				"GetTransportInfo",
				{ InstanceID: "0" },
				"x",
			),
		).toEqual({
			CurrentTransportState: "PLAYING",
			CurrentTransportStatus: "OK",
			CurrentSpeed: "1",
		});
		expect(
			await r.handle(
				"AVTransport",
				"GetPositionInfo",
				{ InstanceID: "0" },
				"x",
			),
		).toMatchObject({
			RelTime: "0:01:05",
			TrackDuration: "0:03:20",
			Track: 1,
		});
		await r.handle(
			"AVTransport",
			"Seek",
			{ InstanceID: "0", Unit: "REL_TIME", Target: "0:00:30" },
			"x",
		);
		expect(calls.at(-1)).toEqual({ action: "seek", seconds: 30 });
	});

	it("offers no seeking in a live stream, which the hub relays unbounded", async () => {
		const { r, calls } = setup();
		const load = (uri: string) =>
			r.handle(
				"AVTransport",
				"SetAVTransportURI",
				{ InstanceID: "0", CurrentURI: uri, CurrentURIMetaData: META },
				"x",
			);
		const actions = async () =>
			(
				(await r.handle(
					"AVTransport",
					"GetCurrentTransportActions",
					{ InstanceID: "0" },
					"x",
				)) as { Actions: string }
			).Actions;
		await load("http://192.168.1.20/live");
		expect(await actions()).toBe("Play,Pause,Stop");
		const before = calls.length;
		await expect(
			r.handle(
				"AVTransport",
				"Seek",
				{ InstanceID: "0", Unit: "REL_TIME", Target: "0:01:00" },
				"x",
			),
		).rejects.toMatchObject({ code: 710 });
		expect(calls).toHaveLength(before);
		// A file with a size and ranges can be sought.
		await load("http://192.168.1.20/a.mp3");
		expect(await actions()).toBe("Play,Pause,Stop,Seek");
	});

	it("refuses formats it cannot play, other instances, and bad seeks", async () => {
		const { r } = setup();
		await expect(
			r.handle(
				"AVTransport",
				"SetAVTransportURI",
				{ InstanceID: "0", CurrentURI: "http://h/raw.pcm" },
				"x",
			),
		).rejects.toMatchObject({ code: 714 });
		await expect(
			r.handle(
				"AVTransport",
				"SetAVTransportURI",
				{ InstanceID: "0", CurrentURI: "http://h/missing" },
				"x",
			),
		).rejects.toMatchObject({ code: 716 });
		await expect(
			r.handle("AVTransport", "Play", { InstanceID: "1" }, "x"),
		).rejects.toMatchObject({ code: 718 });
		await expect(
			r.handle("AVTransport", "Play", { InstanceID: "0" }, "x"),
		).rejects.toMatchObject({ code: 701 });
		await expect(
			r.handle(
				"AVTransport",
				"Seek",
				{ InstanceID: "0", Unit: "TRACK_NR", Target: "1" },
				"x",
			),
		).rejects.toMatchObject({ code: 710 });
		await expect(
			r.handle("AVTransport", "Frobnicate", {}, "x"),
		).rejects.toBeInstanceOf(UpnpError);
	});

	it("passes the sender's volume to the core, which holds it to the hub's cap (D3)", async () => {
		// The level is the hub's Media volume (ADR-036): GetVolume reports what the core says.
		const { r, calls } = setup();
		await r.handle(
			"RenderingControl",
			"SetVolume",
			{ InstanceID: "0", Channel: "Master", DesiredVolume: "100" },
			"x",
		);
		expect(calls.at(-1)).toEqual({ level: 100 });
		await r.handle(
			"RenderingControl",
			"SetMute",
			{ InstanceID: "0", Channel: "Master", DesiredMute: "1" },
			"x",
		);
		expect(calls.at(-1)).toEqual({ muted: true });
		r.setStatus(status({ volume: 33, muted: true }));
		expect(
			await r.handle(
				"RenderingControl",
				"GetVolume",
				{ InstanceID: "0", Channel: "Master" },
				"x",
			),
		).toEqual({ CurrentVolume: 33 });
		// Factory defaults unmute, and leave the hub's Media volume alone.
		await r.handle(
			"RenderingControl",
			"SelectPreset",
			{ InstanceID: "0", PresetName: "FactoryDefaults" },
			"x",
		);
		expect(calls.at(-1)).toEqual({ muted: false });
	});

	it("plays the queued next item when the current one ends, not when it is stopped", async () => {
		const { r, calls, queued } = setup();
		await r.handle(
			"AVTransport",
			"SetAVTransportURI",
			{ InstanceID: "0", CurrentURI: "http://h/a.mp3" },
			"MA",
		);
		await r.handle(
			"AVTransport",
			"SetNextAVTransportURI",
			{ InstanceID: "0", NextURI: "http://h/v.mp4", NextURIMetaData: "" },
			"MA",
		);
		expect(
			(
				await r.handle(
					"AVTransport",
					"GetCurrentTransportActions",
					{ InstanceID: "0" },
					"x",
				)
			).Actions,
		).toContain("Next");
		expect(queued).toEqual([true]);
		const loads = () => calls.filter((c) => "ref" in c).length;
		r.setStatus(status({ state: "playing" }));
		r.setStatus(status({ state: "stopped" }));
		expect(loads()).toBe(1);
		r.setStatus(status({ state: "playing" }));
		r.setStatus(status({ state: "stopped", ended: true }));
		expect(loads()).toBe(2);
		expect(calls.at(-1)).toEqual({ action: "play" });
		// Nothing follows that one, until the sender queues more, or takes it back.
		r.setStatus(status({ state: "stopped", ended: true }));
		r.advance();
		expect(loads()).toBe(2);
		for (const NextURI of ["http://h/a.mp3", ""])
			await r.handle(
				"AVTransport",
				"SetNextAVTransportURI",
				{ InstanceID: "0", NextURI, NextURIMetaData: "" },
				"MA",
			);
		expect(queued).toEqual([true, true, false]);
	});

	it("builds LastChange events for the evented state", async () => {
		const { r } = setup();
		r.setStatus(status({ state: "paused", volume: 25 }));
		expect(r.events("AVTransport").LastChange).toContain(
			'<TransportState val="NO_MEDIA_PRESENT"/>',
		);
		expect(r.events("RenderingControl").LastChange).toContain(
			'<Volume channel="Master" val="25"/>',
		);
		expect(propertySet({ LastChange: "<Event/>" })).toContain(
			"<LastChange>&lt;Event/&gt;</LastChange>",
		);
	});
});

describe("what a sender queued, in the hub", () => {
	const ui: CallContext = { channel: "ui", source: "ui" };

	/** A sender's item plays, and it has queued another. */
	async function playing() {
		const loads: string[] = [];
		let r!: Renderer;
		const core = createCore({
			logSink: () => {},
			pluginLauncher: inProcessLauncher({
				dlna: () => ({
					pluginId: "dlna",
					version: "1",
					provides: [],
					kinds: ["cast-target"],
					start(ctx) {
						r = new Renderer({
							fetcher: fakeFetcher({ ".mp3": "audio/mpeg" }),
							cast: {
								...ctx.cast,
								load: (l) => {
									loads.push(l.ref);
									ctx.cast.load(l);
								},
							},
							log: () => {},
							onChange: () => {},
						});
						ctx.cast.onStatus((s) => r.setStatus(s));
						ctx.cast.onSkip(() => r.advance());
					},
				}),
			}),
		});
		core.start();
		core.plugins.add({
			instanceId: "dlna",
			pluginId: "dlna",
			entry: "in-process",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: "",
		});
		const settle = () => new Promise((res) => setTimeout(res, 20));
		await settle();
		const phone = async (action: string, args: object = {}) => {
			await r.handle(
				"AVTransport",
				action,
				{ InstanceID: "0", ...args } as Record<string, string>,
				"Phone",
			);
			await settle();
		};
		const panel = async (commandId: string) => {
			const result = await core.invoke(commandId, {}, ui);
			await settle();
			return result.status === "failed" ? result.code : result.status;
		};
		await phone("SetAVTransportURI", { CurrentURI: "http://h/a.mp3" });
		await phone("SetNextAVTransportURI", { NextURI: "http://h/b.mp3" });
		await phone("Play");
		const cast = () => core.state.get("media.cast")!;
		const report = async (state: string) => {
			await core.invoke(
				"cast.report",
				{ generation: cast().generation, state, positionSec: 1 },
				ui,
			);
			await settle();
		};
		await report("playing");
		expect(cast()).toMatchObject({ desired: "playing", hasNext: true });
		return { core, loads, cast, phone, panel, report };
	}

	it.each(["the panel", "the phone"])(
		"does not start when %s stops what plays",
		async (who) => {
			const { core, loads, cast, phone, panel } = await playing();
			if (who === "the panel") await panel("media.stop");
			else await phone("Stop");
			expect(loads).toHaveLength(1);
			expect(cast().desired).toBe("stopped");
			core.stop();
		},
	);

	it.each(["at the end", "when someone asks for the next one"])(
		"plays %s, once",
		async (when) => {
			const { core, loads, cast, panel, report } = await playing();
			if (when === "at the end") await report("stopped");
			else expect(await panel("media.next")).toBe("ok");
			expect(loads).toHaveLength(2);
			expect(cast()).toMatchObject({ desired: "playing", hasNext: false });
			expect(await panel("media.next")).toBe("cannot-skip");
			await report("stopped");
			expect(loads).toHaveLength(2);
			expect(cast().desired).toBe("stopped");
			core.stop();
		},
	);
});

describe("GENA", () => {
	it("subscribes allowed callbacks, renews, notifies in order and unsubscribes", async () => {
		const sent: Array<{ url: string; seq: string }> = [];
		const g = new Gena({
			variables: () => ({ LastChange: "<Event/>" }),
			callbackAllowed: (a) => a.startsWith("192.168."),
			send: async (url, headers) =>
				void sent.push({ url: url.href, seq: headers.SEQ! }),
		});
		expect(
			g.subscribe("AVTransport", {
				nt: "upnp:event",
				callback: "<http://10.9.9.9:1400/cb>",
			}),
		).toEqual({ ok: false, status: 412 });
		expect(
			g.subscribe("AVTransport", {
				nt: "upnp:event",
				callback: "<http://127.0.0.1/cb>",
			}),
		).toMatchObject({ ok: false });
		const r = g.subscribe("AVTransport", {
			nt: "upnp:event",
			callback: "<http://192.168.1.20:8001/cb>",
			timeout: "Second-300",
		});
		expect(r).toMatchObject({ ok: true, timeoutS: 300 });
		await new Promise((res) => setTimeout(res, 5));
		g.changed("AVTransport");
		g.changed("AVTransport");
		await new Promise((res) => setTimeout(res, 260));
		expect(sent.map((s) => s.seq)).toEqual(["0", "1"]);
		const sid = (r as { sid: string }).sid;
		expect(g.subscribe("AVTransport", { sid })).toMatchObject({ ok: true });
		expect(g.subscribe("RenderingControl", { sid })).toMatchObject({
			ok: false,
			status: 412,
		});
		expect(g.unsubscribe("AVTransport", sid)).toBe(200);
		expect(g.count()).toBe(0);
		g.stop();
	});
});

describe("the plugin in the hub", () => {
	let dir: string;
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it("keeps its UUID, serves its description and answers SOAP only to allowed senders", async () => {
		dir = mkdtempSync(join(tmpdir(), "sky-dlna-"));
		expect(deviceUuid(dir)).toBe(deviceUuid(dir));
		const port = 40000 + Math.floor(Math.random() * 20000);
		const core = createCore({
			logSink: () => {},
			pluginLauncher: inProcessLauncher(
				{
					dlna: () =>
						createDlnaPlugin({ noSsdp: true, interfaces: () => ({}) }),
				},
				{ media: true },
			),
		});
		core.start();
		const add = (only: string[]) =>
			core.plugins.add({
				instanceId: "dlna",
				pluginId: "dlna",
				entry: "in-process",
				settings: { port, onlyAddresses: only, name: "Skyhold (test)" },
				credentials: {},
				grants: [],
				dataDir: dir,
			});
		add(["127.0.0.1"]);
		const base = `http://127.0.0.1:${port}`;
		for (let i = 0; i < 50 && core.plugins.status("dlna")?.status !== "ok"; i++)
			await new Promise((r) => setTimeout(r, 20));
		expect(core.plugins.status("dlna")).toMatchObject({
			status: "ok",
			kinds: ["cast-target"],
		});
		const desc = await (await fetch(`${base}/description.xml`)).text();
		expect(desc).toContain("<friendlyName>Skyhold (test)</friendlyName>");
		expect(desc).toContain(`uuid:${deviceUuid(dir)}`);
		const soap = (action: string, body: string) =>
			fetch(`${base}/AVTransport/control`, {
				method: "POST",
				headers: {
					"Content-Type": 'text/xml; charset="utf-8"',
					SOAPACTION: `"urn:schemas-upnp-org:service:AVTransport:1#${action}"`,
				},
				body: `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:${action} xmlns:u="urn:schemas-upnp-org:service:AVTransport:1">${body}</u:${action}></s:Body></s:Envelope>`,
			});
		const info = await soap("GetTransportInfo", "<InstanceID>0</InstanceID>");
		expect(info.status).toBe(200);
		expect(await info.text()).toContain(
			"<CurrentTransportState>NO_MEDIA_PRESENT</CurrentTransportState>",
		);
		// A sender URL on loopback is never fetched.
		const loop = await soap(
			"SetAVTransportURI",
			"<InstanceID>0</InstanceID><CurrentURI>http://127.0.0.1:9/a.mp3</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>",
		);
		expect(loop.status).toBe(500);
		expect(await loop.text()).toContain("<errorCode>716</errorCode>");
		expect(core.state.get("media.cast")).toBeNull();
		const doctype = await soap("Play", '<!DOCTYPE x [<!ENTITY a "b">]>');
		expect(doctype.status).toBe(500);
		// Senders outside the allowed set are refused.
		const removed = core.plugins.remove("dlna");
		await removed;
		add(["192.168.99.99"]);
		for (let i = 0; i < 50 && core.plugins.status("dlna")?.status !== "ok"; i++)
			await new Promise((r) => setTimeout(r, 20));
		expect((await fetch(`${base}/description.xml`)).status).toBe(403);
		await core.plugins.stopAll();
		core.stop();
	});
});
