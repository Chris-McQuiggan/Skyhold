import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	declarativeWebWidgets,
	sanitizeWebWidgets,
	validateManifest,
	webInScope,
	type PluginInstanceConfig,
	type SdkConnection,
} from "@skyhold/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	bundledLauncher,
	declarationsOf,
	parseDeclarative,
	readManifests,
} from "../src/plugin-manifest";
import { capVideoFormats } from "../src/web-cap";
import { mobileUserAgent, zoomFor } from "../src/web-views";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const pkgPath = join(root, "plugins/youtube/package.json");
const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as unknown;
const manifest = parseDeclarative(pkg);
const checked = validateManifest(pkg, "youtube");
if (!checked.ok) throw new Error(checked.problems.join("; "));
const pluginManifest = checked.manifest;
const decl = (key: string) => {
	const d = manifest.webWidgets.find((w) => w.key === key);
	if (!d) throw new Error(`no ${key}`);
	return d;
};

describe("the YouTube plugin's declarations (docs/plugins/youtube.md)", () => {
	it("are both kept whole by the core's checks", () => {
		// Any field the core would drop or change shows up as a difference here.
		expect(sanitizeWebWidgets(manifest.webWidgets)).toEqual(
			manifest.webWidgets,
		);
		expect(manifest.webWidgets.map((d) => [d.key, d.name])).toEqual([
			["youtube", "YouTube"],
			["youtube-kids", "Kids TV"],
		]);
		for (const d of manifest.webWidgets)
			expect(d).toMatchObject({
				media: true,
				resumeWindowMs: 24 * 3_600_000,
				position: { param: "t", paths: ["/watch"] },
				maxVideoHeight: 1080,
			});
	});

	it("keep Kids TV inside YouTube Kids, away from youtube.com and everything else", () => {
		const kids = decl("youtube-kids").scope;
		expect(webInScope("https://www.youtubekids.com/watch?v=x", kids)).toBe(
			true,
		);
		expect(webInScope("https://accounts.google.com/signin", kids)).toBe(true);
		for (const url of [
			"https://www.youtube.com/watch?v=x",
			"https://youtube.com/",
			"https://m.youtube.com/",
			"https://youtu.be/x",
			"https://music.youtube.com/",
			"https://www.google.com/search?q=x",
			"http://www.youtubekids.com/",
		])
			expect(webInScope(url, kids)).toBe(false);
	});

	it("keep adults on YouTube and its sign-in, without Music, Studio or links out", () => {
		const scope = decl("youtube").scope;
		for (const url of [
			"https://www.youtube.com/watch?v=x",
			"https://youtu.be/x",
			"https://consent.youtube.com/m",
			"https://accounts.google.com/v3/signin",
		])
			expect(webInScope(url, scope)).toBe(true);
		for (const url of [
			"https://music.youtube.com/",
			"https://studio.youtube.com/",
			"https://www.youtubekids.com/",
			"https://example.com/",
		])
			expect(webInScope(url, scope)).toBe(false);
	});

	it("name YouTube's own key for the next video, which YouTube Kids does not have", () => {
		expect(decl("youtube").nextKey).toBe("Shift+N");
		expect(decl("youtube-kids")).not.toHaveProperty("nextKey");
	});

	it("say how YouTube is searched, for videos, and leave YouTube Kids out", () => {
		expect(decl("youtube").search).toEqual({
			results: { path: "/results", param: "search_query" },
			item: { path: "/watch", param: "v" },
			itemPaths: ["/shorts/"],
			finds: "video",
		});
		expect(decl("youtube-kids")).not.toHaveProperty("search");
	});

	it("offer no mobile site: m.youtube.com does not render correctly in the widget", () => {
		expect(decl("youtube")).not.toHaveProperty("mobileSite");
		expect(decl("youtube-kids")).not.toHaveProperty("mobileSite");
	});

	it("give YouTube Kids a minimum width, since its welcome flow is 1,002 px wide", () => {
		expect(decl("youtube-kids").minWidth).toBe(1010);
		expect(decl("youtube")).not.toHaveProperty("minWidth");
	});

	it("are offered separately when adding an instance", () => {
		expect(declarationsOf(pluginManifest)).toEqual([
			{ key: "youtube", name: "YouTube" },
			{ key: "youtube-kids", name: "Kids TV" },
		]);
	});

	it("default to the adult declaration, as the default settings say", () => {
		const { defaultSettings, credentials } = pluginManifest;
		expect(credentials).toEqual([]);
		expect(declarativeWebWidgets(manifest, defaultSettings ?? {})).toEqual(
			declarativeWebWidgets(manifest, {}),
		);
		expect(declarativeWebWidgets(manifest, {})[0]!.key).toBe("youtube");
	});
});

describe("declarative plugins in the shell (ADR-033)", () => {
	const config = (entry: string): PluginInstanceConfig => ({
		instanceId: "kids-tv",
		pluginId: "youtube",
		entry,
		settings: { declaration: "youtube-kids" },
		credentials: {},
		grants: [],
		dataDir: "/tmp/kids-tv",
	});

	it("answers hello from the manifest and starts no process", async () => {
		const process = vi.fn<(c: PluginInstanceConfig) => SdkConnection>();
		const files: Record<string, string> = {
			"/app/plugins/youtube/package.json": JSON.stringify(pkg),
		};
		const launch = bundledLauncher(process, {
			read: (p) => {
				if (files[p] === undefined) throw new Error("ENOENT");
				return files[p];
			},
			write: (p, text) => (files[p] = text),
		});
		const hello = async (settings: Record<string, unknown>) => {
			const conn = launch({
				...config("/app/plugins/youtube/package.json"),
				settings,
			});
			const reply = new Promise<unknown>((r) => conn.onMessage(r));
			conn.send({
				jsonrpc: "2.0",
				id: 1,
				method: "hello",
				params: {},
			} as never);
			return reply;
		};
		expect(await hello({ declaration: "youtube-kids" })).toMatchObject({
			id: 1,
			result: {
				pluginId: "youtube",
				version: "0.1.0",
				provides: [],
				webWidgets: [{ key: "youtube-kids", name: "Kids TV" }],
			},
		});
		expect(process).not.toHaveBeenCalled();
		// The declaration is kept beside the instance's data, and a switch is refused.
		expect(JSON.parse(files["/tmp/kids-tv/declarative.json"]!)).toEqual({
			declaration: "youtube-kids",
		});
		expect(await hello({ declaration: "youtube" })).toMatchObject({
			error: { message: expect.stringMatching(/created as "youtube-kids"/) },
		});
		launch(config("/app/plugins/x/dist/plugin.mjs"));
		expect(process).toHaveBeenCalledOnce();
	});

	it("reads a declarative plugin's manifest from its entry", () => {
		expect(
			readManifests({ youtube: "/app/plugins/youtube/package.json" }, (p) => {
				if (p !== "/app/plugins/youtube/package.json") throw new Error(p);
				return JSON.stringify(pkg);
			}),
		).toEqual({
			youtube: { ok: true, manifest: pluginManifest, version: "0.1.0" },
		});
		expect(() => parseDeclarative({ skyhold: {} })).toThrow();
	});
});

describe("the video resolution cap (ADR-010)", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("declines formats whose short edge is above the cap, and asks the page's own otherwise", async () => {
		const isTypeSupported = vi.fn((_type: string) => true);
		const decodingInfo = vi.fn(async () => ({ supported: true }));
		const MediaSource = { isTypeSupported };
		vi.stubGlobal("window", { MediaSource });
		vi.stubGlobal("navigator", { mediaCapabilities: { decodingInfo } });
		capVideoFormats(1080);
		const ask = (t: string) => MediaSource.isTypeSupported(t);
		expect(ask('video/webm; codecs="vp9"; width=3840; height=2160')).toBe(
			false,
		);
		expect(ask('video/webm; codecs="vp9"; width=2560; height=1440')).toBe(
			false,
		);
		expect(ask('video/webm; codecs="vp9"; width=1920; height=1080')).toBe(true);
		// A portrait 1080p video is within the cap.
		expect(
			ask('video/mp4; codecs="avc1.640028"; width=1080; height=1920'),
		).toBe(true);
		expect(ask('video/mp4; codecs="avc1.640028"')).toBe(true);
		expect(isTypeSupported).toHaveBeenCalledTimes(3);
		const caps = (
			globalThis.navigator as unknown as {
				mediaCapabilities: { decodingInfo: (c: unknown) => Promise<unknown> };
			}
		).mediaCapabilities;
		await expect(
			caps.decodingInfo({
				type: "media-source",
				video: { contentType: "video/webm", width: 3840, height: 2160 },
			}),
		).resolves.toMatchObject({ supported: false });
		await expect(
			caps.decodingInfo({
				type: "media-source",
				video: { contentType: "video/webm", width: 1920, height: 1080 },
			}),
		).resolves.toMatchObject({ supported: true });
		expect(decodingInfo).toHaveBeenCalledOnce();
	});

	it("is self-contained, as Electron runs it from its source text", () => {
		const isTypeSupported = vi.fn((_type: string) => true);
		const MediaSource = { isTypeSupported };
		vi.stubGlobal("window", { MediaSource });
		vi.stubGlobal("navigator", {});
		const rebuilt = new Function(
			`return (${capVideoFormats.toString()})`,
		)() as (max: number) => void;
		rebuilt(720);
		expect(
			MediaSource.isTypeSupported("video/webm; width=1280; height=720"),
		).toBe(true);
		expect(
			MediaSource.isTypeSupported("video/webm; width=1920; height=1080"),
		).toBe(false);
	});
});

describe("a web page's zoom (ADR-033)", () => {
	it("zooms out only as far as the page's minimum width needs", () => {
		// The development window: a 490 px frame at canvas scale 0.5 is 980 CSS px.
		expect(
			zoomFor({ zoom: 1, minWidth: 1010 }, { width: 490, zoom: 0.5 }),
		).toBeCloseTo(490 / 1010);
		// The panel: a 1036 px frame at scale 1 is wide enough.
		expect(zoomFor({ zoom: 1, minWidth: 1010 }, { width: 1036, zoom: 1 })).toBe(
			1,
		);
		expect(zoomFor({ zoom: 1.2 }, { width: 500, zoom: 0.5 })).toBeCloseTo(0.6);
	});
});

describe("the mobile site's user agent (ADR-033)", () => {
	it("says Android and Mobile, and keeps Electron's and Chromium's tokens", () => {
		const base =
			"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.80 Electron/45.2.3 Safari/537.36";
		const ua = mobileUserAgent(base);
		expect(ua).toBe(
			"Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.80 Electron/45.2.3 Mobile Safari/537.36",
		);
		expect(mobileUserAgent(ua)).toBe(ua);
	});
});
