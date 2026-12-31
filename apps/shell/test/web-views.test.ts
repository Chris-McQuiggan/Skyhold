import { EventEmitter } from "node:events";
import { StateTree, type Core, type WebView } from "@skyhold/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A fake Electron session and WebContentsView: records what the shell asks of them. */
class FakeSession extends EventEmitter {
	agent = "Mozilla/5.0 (X11; Linux x86_64) Chrome/156.0 Electron/45.2.3";
	beforeSend?: (
		details: { requestHeaders: Record<string, string> },
		cb: (r: { requestHeaders?: Record<string, string> }) => void,
	) => void;
	permission?: (
		wc: unknown,
		permission: string,
		cb: (ok: boolean) => void,
	) => void;
	permissionCheck?: (wc: unknown, permission: string) => boolean;
	webRequest = {
		onBeforeSendHeaders: (fn: FakeSession["beforeSend"]) => {
			this.beforeSend = fn;
		},
	};
	cookies = { flushStore: vi.fn(async () => {}) };
	getUserAgent = () => this.agent;
	setUserAgent = vi.fn();
	setPermissionRequestHandler = (fn: FakeSession["permission"]) => {
		this.permission = fn;
	};
	setPermissionCheckHandler = (fn: FakeSession["permissionCheck"]) => {
		this.permissionCheck = fn;
	};
	clearData = vi.fn(async () => {});
	clearAuthCache = vi.fn(async () => {});
}

class FakeContents extends EventEmitter {
	destroyed = false;
	crashed = false;
	openHandler?: (d: { url: string }) => { action: string };
	/** What the isolated world answers, by the script it is given. */
	answer: (code: string, gesture?: boolean) => unknown = () => undefined;
	scripts: string[] = [];
	history = {
		back: false,
		forward: false,
		/** The addresses of the page's own history, the present one last. */
		urls: [] as string[],
		canGoBack: () => this.history.back,
		canGoForward: () => this.history.forward,
		getActiveIndex: () => this.history.urls.length - 1,
		getEntryAtIndex: (n: number) =>
			this.history.urls[n] ? { url: this.history.urls[n] } : undefined,
		goBack: vi.fn(),
		goForward: vi.fn(),
	};
	get navigationHistory() {
		return this.history;
	}
	isDestroyed = () => this.destroyed;
	isCrashed = () => this.crashed;
	/** Where it is, and what it lists there: links in headings, each with its place in a tree. */
	url = "";
	links: string[] = [];
	getURL = () => this.url;
	debugger = {
		attach: vi.fn(),
		detach: vi.fn(),
		isAttached: () => true,
		sendCommand: async (method: string) =>
			method === "Page.getLayoutMetrics"
				? { cssLayoutViewport: { clientWidth: 100 } }
				: method === "DOM.getContentQuads"
					? { quads: [[0, 0, 9, 0, 9, 9, 0, 9]] }
					: {
							nodes: this.links.flatMap((url, i) => [
								{
									nodeId: `h${i}`,
									role: { value: "heading" },
									childIds: [`l${i}`],
								},
								{
									nodeId: `l${i}`,
									parentId: `h${i}`,
									role: { value: "link" },
									name: { value: `Link ${i}` },
									properties: [{ name: "url", value: { value: url } }],
								},
							]),
						},
	};
	loadURL = vi.fn(async (_url: string) => {});
	reload = vi.fn();
	close = vi.fn(() => {
		this.destroyed = true;
	});
	setZoomFactor = vi.fn();
	setAudioMuted = vi.fn();
	insertCSS = vi.fn(async () => "");
	insertText = vi.fn(async () => {});
	sendInputEvent = vi.fn();
	setWindowOpenHandler = (fn: FakeContents["openHandler"]) => {
		this.openHandler = fn;
	};
	executeJavaScriptInIsolatedWorld = vi.fn(
		async (_world: number, s: Array<{ code: string }>, gesture?: boolean) => {
			this.scripts.push(s[0]!.code);
			return this.answer(s[0]!.code, gesture);
		},
	);
}

class FakeView {
	static made: FakeView[] = [];
	webContents = new FakeContents();
	visible = true;
	bounds?: { x: number; y: number; width: number; height: number };
	constructor(public options: { webPreferences: Record<string, unknown> }) {
		FakeView.made.push(this);
	}
	setBackgroundColor = vi.fn();
	setVisible = (v: boolean) => {
		this.visible = v;
	};
	setBounds = (b: FakeView["bounds"]) => {
		this.bounds = b;
	};
}

const sessions = new Map<string, FakeSession>();
vi.mock("electron", () => ({
	session: {
		fromPartition: (p: string) => {
			let s = sessions.get(p);
			if (!s) sessions.set(p, (s = new FakeSession()));
			return s;
		},
	},
	WebContentsView: FakeView,
}));

const { startWebViews, clearSiteData } = await import("../src/web-views");

const FULL = { media: 1, alarms: 1, notifications: 1, assistant: 1 };
const frame = { x: 10.4, y: 20.6, width: 800, height: 600, zoom: 1 };
const spec = (over: Partial<WebView> = {}): WebView => ({
	widgetId: "w1",
	type: "web:media:tv",
	instanceId: "media",
	partition: "persist:media",
	url: "https://tv.example/start",
	generation: 1,
	scope: { kind: "domain", host: "tv.example" },
	media: true,
	zoom: 1,
	frame,
	...over,
});

function harness() {
	const state = new StateTree();
	state.set("settings.loudness", FULL);
	const reports: Array<[string, Record<string, unknown>]> = [];
	const log = {
		child: () => log,
		info: vi.fn(),
		warn: vi.fn(),
	};
	const web = {
		onType: (() => {}) as Core["web"]["onType"],
		report: (id: string, patch: Record<string, unknown>) =>
			reports.push([id, patch]),
		read: vi.fn(),
		startOver: vi.fn(),
	};
	const idle = { touch: vi.fn(async () => {}) };
	const invoke = vi.fn(async () => ({ status: "ok" }));
	const core = { state, log, web, idle, invoke } as unknown as Core;
	const window = {
		contentView: {
			addChildView: vi.fn(),
			removeChildView: vi.fn(),
		},
		setFullScreen: vi.fn(),
	};
	const setViews = (...views: WebView[]) =>
		state.set(
			"widgets.web",
			Object.fromEntries(views.map((v) => [v.widgetId, v])),
		);
	const patches = (id = "w1") =>
		reports.filter(([w]) => w === id).map(([, p]) => p);
	return {
		state,
		core,
		web,
		idle,
		invoke,
		log,
		window,
		setViews,
		reports,
		patches,
	};
}

let h: ReturnType<typeof harness>;
let stop: () => void;
const start = (kiosk = false, capPreload?: string) => {
	stop = startWebViews({
		core: h.core,
		window: h.window as never,
		kiosk,
		capPreload,
	}).stop;
};
const view = (i = 0) => FakeView.made[i]!;
const wc = (i = 0) => view(i).webContents;

beforeEach(() => {
	vi.useFakeTimers();
	FakeView.made = [];
	sessions.clear();
	h = harness();
});
afterEach(() => {
	stop?.();
	vi.useRealTimers();
});

describe("web widget views", () => {
	it("makes one sandboxed view per web widget, sized to its frame and loading its page", async () => {
		h.setViews(spec());
		start();
		expect(FakeView.made).toHaveLength(1);
		const prefs = view().options.webPreferences;
		expect(prefs).toMatchObject({
			partition: "persist:media",
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			backgroundThrottling: false,
		});
		expect(prefs.preload).toBeUndefined();
		expect(h.window.contentView.addChildView).toHaveBeenCalledWith(view());
		expect(view().bounds).toEqual({ x: 10, y: 21, width: 800, height: 600 });
		expect(view().visible).toBe(true);
		expect(wc().loadURL).toHaveBeenCalledWith("https://tv.example/start");
		expect(h.patches()[0]).toEqual({ crashed: false, loading: true });
		// A second sync with the same view keeps it.
		h.setViews(spec());
		expect(FakeView.made).toHaveLength(1);
	});

	it("gives a capped declaration the cap preload, and only then", () => {
		h.setViews(spec({ maxVideoHeight: 720 }), spec({ widgetId: "w2" }));
		start(false, "/app/web-preload.js");
		expect(view(0).options.webPreferences).toMatchObject({
			preload: "/app/web-preload.js",
			additionalArguments: ["--sky-max-video-height=720"],
		});
		expect(view(1).options.webPreferences.preload).toBeUndefined();
	});

	it("denies every permission but fullscreen, and refuses downloads", () => {
		h.setViews(spec());
		start();
		const ses = sessions.get("persist:media")!;
		const answers: Record<string, boolean> = {};
		for (const p of ["media", "geolocation", "notifications", "fullscreen"])
			ses.permission!(null, p, (ok) => (answers[p] = ok));
		expect(answers).toEqual({
			media: false,
			geolocation: false,
			notifications: false,
			fullscreen: true,
		});
		expect(ses.permissionCheck!(null, "camera")).toBe(false);
		expect(ses.permissionCheck!(null, "fullscreen")).toBe(true);
		const download = { preventDefault: vi.fn() };
		ses.emit("will-download", download);
		expect(download.preventDefault).toHaveBeenCalled();
	});

	it("tells a mobile instance's pages they are on an Android phone", () => {
		h.setViews(spec({ mobile: true }));
		start();
		const ses = sessions.get("persist:media")!;
		expect(ses.setUserAgent).toHaveBeenLastCalledWith(
			expect.stringContaining("Android"),
		);
		let sent: Record<string, string> | undefined;
		ses.beforeSend!(
			{
				requestHeaders: {
					"sec-ch-ua-mobile": "?0",
					"sec-ch-ua-platform": '"Linux"',
					Accept: "*/*",
				},
			},
			(r) => (sent = r.requestHeaders),
		);
		expect(sent).toEqual({
			Accept: "*/*",
			"Sec-CH-UA-Mobile": "?1",
			"Sec-CH-UA-Platform": '"Android"',
		});
	});

	it("leaves a desktop instance's requests as they are", () => {
		h.setViews(spec());
		start();
		const ses = sessions.get("persist:media")!;
		expect(ses.setUserAgent).toHaveBeenLastCalledWith(ses.agent);
		let result: unknown;
		ses.beforeSend!({ requestHeaders: { A: "b" } }, (r) => (result = r));
		expect(result).toEqual({});
	});

	it("cancels and reports navigation out of scope, and refuses pop-ups", () => {
		h.setViews(spec());
		start();
		const out = { url: "https://evil.example/x", preventDefault: vi.fn() };
		wc().emit("will-navigate", out);
		expect(out.preventDefault).toHaveBeenCalled();
		const inScope = { url: "https://tv.example/a", preventDefault: vi.fn() };
		wc().emit("will-navigate", inScope);
		expect(inScope.preventDefault).not.toHaveBeenCalled();
		// Redirects and frame navigations are guarded in the main frame only.
		const redirect = {
			url: "javascript:alert(1)",
			isMainFrame: true,
			preventDefault: vi.fn(),
		};
		wc().emit("will-redirect", redirect);
		expect(redirect.preventDefault).toHaveBeenCalled();
		const sub = {
			url: "https://ads.example/",
			isMainFrame: false,
			preventDefault: vi.fn(),
		};
		wc().emit("will-frame-navigate", sub);
		expect(sub.preventDefault).not.toHaveBeenCalled();
		wc().emit("will-frame-navigate", { ...sub, isMainFrame: true });
		expect(wc().openHandler!({ url: "https://tv.example/popup" }).action).toBe(
			"deny",
		);
		const blocked = h
			.patches()
			.flatMap((p) =>
				p.blocked ? [(p.blocked as { host: string }).host] : [],
			);
		expect(blocked).toEqual([
			"evil.example",
			"javascript:alert(1)",
			"ads.example",
			"tv.example",
		]);
		expect(h.log.info).toHaveBeenCalledWith(
			"Blocked a web widget navigation",
			expect.objectContaining({ host: "evil.example" }),
		);
	});

	it("reports the page's address, history, title, loading and failures", () => {
		h.setViews(spec());
		start();
		wc().history.back = true;
		wc().emit("did-navigate", {}, "https://tv.example/show/1");
		wc().emit("did-navigate-in-page", {}, "https://tv.example/show/1#t", true);
		wc().emit("did-navigate-in-page", {}, "https://tv.example/sub", false);
		// An out-of-scope address is never reported as the page's.
		wc().emit("did-navigate", {}, "https://elsewhere.example/");
		wc().emit("page-title-updated", {}, "x".repeat(300));
		wc().emit("did-start-loading");
		wc().emit("did-stop-loading");
		wc().emit("did-fail-load", {}, -3, "", "", true);
		wc().emit("did-fail-load", {}, -105, "", "", false);
		wc().emit("did-fail-load", {}, -105, "", "", true);
		wc().emit("render-process-gone", {}, { reason: "crashed" });
		expect(h.patches().slice(1)).toEqual([
			{ failed: false },
			{
				url: "https://tv.example/show/1",
				canGoBack: true,
				canGoForward: false,
				cameFrom: null,
			},
			{
				url: "https://tv.example/show/1#t",
				canGoBack: true,
				canGoForward: false,
				cameFrom: null,
			},
			{ failed: false },
			{ title: "x".repeat(200) },
			{ loading: true },
			{ loading: false },
			{ failed: true, loading: false },
			{ crashed: true, audible: false },
		]);
	});

	it("reports the page it came from, unless that was elsewhere", () => {
		h.setViews(spec());
		start();
		wc().history.urls = [
			"https://tv.example/show/1",
			"https://tv.example/show/2",
		];
		wc().emit("did-navigate-in-page", {}, "https://tv.example/show/2", true);
		expect(h.patches().at(-1)).toMatchObject({
			cameFrom: "https://tv.example/show/1",
		});
		wc().history.urls = [
			"https://signin.example/",
			"https://tv.example/show/2",
		];
		wc().emit("did-navigate", {}, "https://tv.example/show/2");
		expect(h.patches().at(-1)).toMatchObject({ cameFrom: null });
	});

	it("counts presses and keys in a page as touch, at most every few seconds", () => {
		h.setViews(spec());
		start();
		wc().emit("input-event", {}, { type: "mouseMove" });
		expect(h.idle.touch).not.toHaveBeenCalled();
		wc().emit("input-event", {}, { type: "touchStart" });
		wc().emit("input-event", {}, { type: "keyDown" });
		expect(h.idle.touch).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(5_000);
		wc().emit("input-event", {}, { type: "mouseDown" });
		expect(h.idle.touch).toHaveBeenCalledTimes(2);
	});

	it("says at once which page was pressed last, so that it is the one “close that” means", () => {
		h.setViews(spec(), spec({ widgetId: "w2" }));
		start();
		wc(0).emit("input-event", {}, { type: "touchStart" });
		wc(1).emit("input-event", {}, { type: "touchStart" });
		wc(1).emit("input-event", {}, { type: "touchEnd" });
		wc(1).emit("input-event", {}, { type: "touchStart" });
		wc(0).emit("input-event", {}, { type: "touchStart" });
		const ui = { channel: "ui", source: "web-views" };
		expect(h.invoke.mock.calls).toEqual(
			["w1", "w2", "w1"].map((widgetId) => ["widget.focus", { widgetId }, ui]),
		);
	});

	it("installs the cursor and press scripts and the volume guard on each document", async () => {
		h.setViews(spec());
		start();
		wc().emit("dom-ready");
		await vi.advanceTimersByTimeAsync(0);
		expect(wc().insertCSS).toHaveBeenCalled();
		// The cursor and press scripts, then the volume guard with the ceiling.
		const { PRESS_SCRIPT, volumeGuardScript } =
			await import("../src/web-views");
		expect(
			wc().executeJavaScriptInIsolatedWorld.mock.calls[0]![1],
		).toContainEqual({
			code: PRESS_SCRIPT,
		});
		expect(wc().scripts[1]).toBe(volumeGuardScript(1));
	});

	it("keeps HTML fullscreen inside the view, and the windowed shell windowed", () => {
		h.setViews(spec());
		start();
		view().bounds = undefined;
		wc().emit("enter-html-full-screen");
		expect(view().bounds).toEqual({ x: 10, y: 21, width: 800, height: 600 });
		vi.runOnlyPendingTimers();
		expect(h.window.setFullScreen).toHaveBeenCalledWith(false);
	});

	it("does not leave kiosk fullscreen for a page's fullscreen", () => {
		h.setViews(spec());
		start(true);
		wc().emit("enter-html-full-screen");
		vi.runOnlyPendingTimers();
		expect(h.window.setFullScreen).not.toHaveBeenCalled();
	});

	it("hides a view with no frame, and shows it again when it has one", () => {
		h.setViews(spec({ frame: null }));
		start();
		expect(view().visible).toBe(false);
		h.setViews(spec());
		expect(view().visible).toBe(true);
		h.setViews(spec({ frame: { ...frame, width: 0 } }));
		expect(view().visible).toBe(false);
	});

	it("zooms out to keep a page at least its declared width", () => {
		h.setViews(spec({ minWidth: 1600, zoom: 1 }));
		start();
		expect(wc().setZoomFactor).toHaveBeenLastCalledWith(0.5);
	});

	it("removes a view the core drops, and closes its page", () => {
		h.setViews(spec());
		start();
		h.setViews();
		expect(h.window.contentView.removeChildView).toHaveBeenCalledWith(view());
		expect(wc().close).toHaveBeenCalled();
	});

	it("reloads for a new generation, and makes a fresh view after a crash", () => {
		h.setViews(spec());
		start();
		h.setViews(spec({ generation: 2 }));
		expect(FakeView.made).toHaveLength(1);
		expect(wc().loadURL).toHaveBeenCalledTimes(2);
		wc().crashed = true;
		h.setViews(spec({ generation: 3 }));
		expect(FakeView.made).toHaveLength(2);
		expect(wc(1).loadURL).toHaveBeenCalledTimes(1);
		// A view whose page was destroyed is made again.
		wc(1).destroyed = true;
		h.setViews(spec({ generation: 3, url: "https://tv.example/again" }));
		expect(FakeView.made).toHaveLength(3);
	});

	it("runs back, forward and reload once each", () => {
		h.setViews(spec());
		start();
		wc().history.back = true;
		h.setViews(spec({ nav: { seq: 1, action: "back" } }));
		h.setViews(spec({ nav: { seq: 1, action: "back" } }));
		expect(wc().history.goBack).toHaveBeenCalledTimes(1);
		h.setViews(spec({ nav: { seq: 2, action: "forward" } }));
		expect(wc().history.goForward).not.toHaveBeenCalled();
		wc().history.forward = true;
		h.setViews(spec({ nav: { seq: 3, action: "forward" } }));
		expect(wc().history.goForward).toHaveBeenCalledTimes(1);
		h.setViews(spec({ nav: { seq: 4, action: "reload" } }));
		expect(wc().reload).toHaveBeenCalledTimes(1);
	});

	describe("media bridge", () => {
		it("pauses and plays through the bridge, as a gesture for play", async () => {
			const { PAUSE_SCRIPT, PLAY_SCRIPT, STATE_SCRIPT } =
				await import("../src/web-views");
			h.setViews(spec());
			start();
			let media = "playing";
			wc().answer = (code) => {
				if (code === STATE_SCRIPT) return { media };
				media = code === PAUSE_SCRIPT ? "paused" : "playing";
				return true;
			};
			h.setViews(spec({ control: { seq: 1, action: "pause" } }));
			await vi.advanceTimersByTimeAsync(0);
			// The hub knows at once, not with the next poll.
			expect(h.patches().at(-1)).toEqual({ media: "paused" });
			h.setViews(spec({ control: { seq: 2, action: "play" } }));
			await vi.advanceTimersByTimeAsync(0);
			expect(h.patches().at(-1)).toEqual({ media: "playing" });
			const calls = wc().executeJavaScriptInIsolatedWorld.mock.calls;
			expect(calls.map((c) => [c[1][0]!.code, c[2]])).toEqual([
				[PAUSE_SCRIPT, false],
				[STATE_SCRIPT, undefined],
				[PLAY_SCRIPT, true],
				[STATE_SCRIPT, undefined],
			]);
			expect(wc().setAudioMuted).not.toHaveBeenCalled();
		});

		it("knows at once when the page itself starts or pauses something", async () => {
			h.setViews(spec());
			start();
			for (const [event, media] of [
				["media-started-playing", "playing"],
				["media-paused", "paused"],
			] as const) {
				wc().answer = () => ({ media });
				wc().emit(event);
				await vi.advanceTimersByTimeAsync(0);
				expect(h.patches().at(-1)).toEqual({ media });
			}
			// Nothing is read of a page without the bridge, nor of a view that is gone.
			const old = wc();
			h.setViews();
			old.executeJavaScriptInIsolatedWorld.mockClear();
			old.emit("media-paused");
			expect(old.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
			h.setViews(spec({ widgetId: "w2", media: false }));
			const plain = FakeView.made.at(-1)!.webContents;
			plain.emit("media-started-playing");
			expect(plain.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
		});

		it("mutes a page it cannot pause, and unmutes it on play", async () => {
			h.setViews(spec());
			start();
			wc().answer = () => false;
			h.setViews(spec({ control: { seq: 1, action: "pause" } }));
			await vi.advanceTimersByTimeAsync(0);
			expect(wc().setAudioMuted).toHaveBeenLastCalledWith(true);
			h.setViews(spec({ control: { seq: 2, action: "play" } }));
			await vi.advanceTimersByTimeAsync(0);
			expect(wc().setAudioMuted).toHaveBeenLastCalledWith(false);
		});

		it("mutes a page without the media bridge instead of pausing it", async () => {
			h.setViews(spec({ media: false }));
			start();
			h.setViews(spec({ media: false, control: { seq: 1, action: "pause" } }));
			await vi.advanceTimersByTimeAsync(0);
			expect(wc().executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
			expect(wc().setAudioMuted).toHaveBeenLastCalledWith(true);
			// Seeking needs the bridge.
			h.setViews(
				spec({ media: false, control: { seq: 2, action: "seek", seconds: 4 } }),
			);
			await vi.advanceTimersByTimeAsync(0);
			expect(wc().executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
		});

		it("goes on to the next item with the page's own key, out of any field", async () => {
			const { LEAVE_FIELD_SCRIPT } = await import("../src/web-views");
			h.setViews(spec({ frame: null }));
			start();
			// Electron tells of the shell's own key as of a person's.
			wc().sendInputEvent.mockImplementation((e: { type: string }) =>
				wc().emit("input-event", {}, e),
			);
			h.setViews(
				spec({
					frame: null,
					control: { seq: 1, action: "next", key: "Shift+N" },
				}),
			);
			expect(wc().sendInputEvent).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(0);
			expect(wc().scripts).toEqual([LEAVE_FIELD_SCRIPT]);
			expect(wc().sendInputEvent.mock.calls.map((c) => c[0])).toEqual(
				["keyDown", "char", "keyUp"].map((type) => ({
					type,
					keyCode: "N",
					modifiers: ["shift"],
				})),
			);
			expect(h.idle.touch).not.toHaveBeenCalled();
			// A key without Shift; and the hub's key still goes in when the script cannot run.
			wc().answer = () => {
				throw new Error("between documents");
			};
			h.setViews(
				spec({ frame: null, control: { seq: 2, action: "next", key: "J" } }),
			);
			await vi.advanceTimersByTimeAsync(0);
			expect(wc().sendInputEvent).toHaveBeenLastCalledWith({
				type: "keyUp",
				keyCode: "J",
				modifiers: [],
			});
			// A person's own key counts.
			wc().emit("input-event", {}, { type: "keyDown" });
			expect(h.idle.touch).toHaveBeenCalledTimes(1);
		});

		it("goes back to the item before, where there is one", async () => {
			h.setViews(spec());
			start();
			h.setViews(spec({ control: { seq: 1, action: "previous" } }));
			await vi.advanceTimersByTimeAsync(0);
			expect(wc().history.goBack).not.toHaveBeenCalled();
			wc().history.back = true;
			h.setViews(spec({ control: { seq: 2, action: "previous" } }));
			await vi.advanceTimersByTimeAsync(0);
			expect(wc().history.goBack).toHaveBeenCalledTimes(1);
		});

		it("lets the item it goes to be heard, on a page it had to mute", async () => {
			h.setViews(spec());
			start();
			wc().answer = () => false;
			h.setViews(spec({ control: { seq: 1, action: "pause" } }));
			await vi.advanceTimersByTimeAsync(0);
			expect(wc().setAudioMuted).toHaveBeenLastCalledWith(true);
			h.setViews(spec({ control: { seq: 2, action: "next", key: "J" } }));
			await vi.advanceTimersByTimeAsync(0);
			expect(wc().setAudioMuted).toHaveBeenLastCalledWith(false);
		});

		it("treats a bridge failure as not reached", async () => {
			h.setViews(spec());
			start();
			wc().answer = () => {
				throw new Error("navigated");
			};
			h.setViews(spec({ control: { seq: 1, action: "pause" } }));
			await vi.advanceTimersByTimeAsync(0);
			expect(wc().setAudioMuted).toHaveBeenLastCalledWith(true);
		});

		it("seeks, then reads the page's state again", async () => {
			h.setViews(spec());
			start();
			wc().answer = (code) =>
				code.includes("currentTime") && !code.includes("seek")
					? { media: "playing", title: "Show", position: 12.7, video: true }
					: undefined;
			h.setViews(spec({ control: { seq: 1, action: "seek", relative: 10 } }));
			await vi.advanceTimersByTimeAsync(0);
			expect(wc().executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(2);
		});

		it("polls a media page's state and reports what it finds", async () => {
			h.setViews(spec());
			start();
			wc().answer = () => ({
				media: "playing",
				title: "Show",
				artist: "Channel",
				position: 12.7,
				video: true,
			});
			await vi.advanceTimersByTimeAsync(3000);
			expect(h.patches()).toContainEqual({
				media: "playing",
				title: "Show",
				artist: "Channel",
				video: true,
				position: 12,
			});
			wc().answer = () => ({ position: -1 });
			await vi.advanceTimersByTimeAsync(3000);
			expect(h.patches().at(-1)).toEqual({});
			// A crashed or failing page reads nothing.
			const before = h.reports.length;
			wc().answer = () => {
				throw new Error("between documents");
			};
			await vi.advanceTimersByTimeAsync(3000);
			wc().crashed = true;
			await vi.advanceTimersByTimeAsync(3000);
			expect(h.reports.length).toBe(before);
		});
	});

	describe("what a search finds in a page (ADR-050)", () => {
		const list = { item: { path: "/watch", param: "v" } };

		it("reads what the page lists, while the core wants to know", async () => {
			h.setViews(spec({ list }));
			start();
			const [first, other] = ["/watch?v=1", "/about"].map(
				(path) => `https://tv.example${path}`,
			);
			wc().url = "https://tv.example/results?q=x";
			wc().links = [first!, other!];
			await vi.advanceTimersByTimeAsync(500);
			expect(h.web.read.mock.calls).toEqual([
				["w1", wc().url, [{ url: first, name: "Link 0" }]],
			]);
			// Left alone, it is read no more; a page that is touched may have more to show.
			await vi.advanceTimersByTimeAsync(60_000);
			h.web.read.mockClear();
			await vi.advanceTimersByTimeAsync(60_000);
			expect(h.web.read).not.toHaveBeenCalled();
			const events: Array<[string, ...unknown[]]> = [
				["input-event", {}, { type: "mouseWheel" }],
				["did-navigate-in-page", {}, "https://tv.example/results?q=y", true],
				["did-stop-loading"],
			];
			for (const [event, ...args] of events) {
				h.web.read.mockClear();
				wc().emit(event, ...args);
				await vi.advanceTimersByTimeAsync(500);
				expect(h.web.read, event).toHaveBeenCalledOnce();
			}
			// Not of interest for a while, such as behind a dialog.
			h.setViews(spec());
			h.web.read.mockClear();
			wc().emit("input-event", {}, { type: "touchStart" });
			await vi.advanceTimersByTimeAsync(5000);
			expect(h.web.read).not.toHaveBeenCalled();
			h.setViews(spec({ list }));
			await vi.advanceTimersByTimeAsync(500);
			expect(h.web.read).toHaveBeenCalledOnce();
			h.setViews();
			h.web.read.mockClear();
			await vi.advanceTimersByTimeAsync(5000);
			expect(h.web.read).not.toHaveBeenCalled();
		});

		it("plays what was chosen as if someone pressed play, until it does", async () => {
			const { PLAY_SCRIPT, STATE_SCRIPT } = await import("../src/web-views");
			h.setViews(spec());
			start();
			let ready = false;
			wc().answer = (code) =>
				code === STATE_SCRIPT ? { media: ready ? "playing" : "none" } : ready;
			const tries = () => {
				const calls = wc().executeJavaScriptInIsolatedWorld.mock.calls;
				const played = calls.filter((c) => c[1][0]!.code === PLAY_SCRIPT);
				expect(played.every(([, , gesture]) => gesture)).toBe(true);
				wc().executeJavaScriptInIsolatedWorld.mockClear();
				return played.length;
			};
			h.setViews(spec({ start: 1 }));
			await vi.advanceTimersByTimeAsync(1000);
			expect(tries()).toBe(4);
			ready = true;
			await vi.advanceTimersByTimeAsync(300);
			// The core is told with that, and then drops it.
			expect(h.patches().at(-1)).toEqual({ media: "playing" });
			h.setViews(spec());
			tries();
			await vi.advanceTimersByTimeAsync(5000);
			expect(tries()).toBe(0);

			// Another one takes its place, and a page that is going from one to the next is no end of it.
			h.setViews(spec({ start: 2 }));
			await vi.advanceTimersByTimeAsync(0);
			wc().answer = () => {
				throw new Error("between documents");
			};
			h.setViews(spec({ start: 3 }));
			tries();
			await vi.advanceTimersByTimeAsync(900);
			expect(tries()).toBe(3);
			h.setViews();
			await vi.advanceTimersByTimeAsync(5000);
			expect(tries()).toBe(0);
		});

		it("lets what was chosen be heard, on a page it had to mute", async () => {
			h.setViews(spec());
			start();
			wc().answer = () => false;
			h.setViews(spec({ control: { seq: 1, action: "pause" } }));
			await vi.advanceTimersByTimeAsync(0);
			expect(wc().setAudioMuted).toHaveBeenLastCalledWith(true);
			h.setViews(spec({ control: { seq: 1, action: "pause" }, start: 2 }));
			await vi.advanceTimersByTimeAsync(0);
			expect(wc().setAudioMuted).toHaveBeenLastCalledWith(false);
		});
	});

	describe("a mute from the hub", () => {
		it("holds for whatever the page plays, and for a view made again", async () => {
			h.setViews(spec({ muted: true }));
			start();
			expect(wc().setAudioMuted).toHaveBeenLastCalledWith(true);
			// Playing gives back only the sound that the shell itself took.
			wc().answer = () => true;
			h.setViews(spec({ muted: true, control: { seq: 1, action: "play" } }));
			await vi.advanceTimersByTimeAsync(0);
			expect(wc().setAudioMuted).toHaveBeenCalledTimes(1);
			wc().crashed = true;
			h.setViews(spec({ muted: true, generation: 2 }));
			expect(wc(1).setAudioMuted).toHaveBeenLastCalledWith(true);
			h.setViews(spec({ generation: 2 }));
			await vi.advanceTimersByTimeAsync(0);
			expect(wc(1).setAudioMuted).toHaveBeenLastCalledWith(false);
		});

		it("ends only once the page has been paused, where that is why", async () => {
			h.setViews(spec({ muted: true }));
			start();
			let paused = () => {};
			wc().answer = () =>
				new Promise((done) => {
					paused = () => done(true);
				});
			h.setViews(spec({ control: { seq: 1, action: "pause" } }));
			await vi.advanceTimersByTimeAsync(0);
			expect(wc().setAudioMuted).toHaveBeenLastCalledWith(true);
			paused();
			await vi.advanceTimersByTimeAsync(0);
			expect(wc().setAudioMuted).toHaveBeenLastCalledWith(false);
		});

		it("stays when it was set again meanwhile, or the page could not be paused", async () => {
			h.setViews(spec({ muted: true }));
			start();
			let paused = (_reached: boolean) => {};
			wc().answer = () =>
				new Promise((done) => {
					paused = done;
				});
			h.setViews(spec({ control: { seq: 1, action: "pause" } }));
			await vi.advanceTimersByTimeAsync(0);
			h.setViews(spec({ muted: true, control: { seq: 1, action: "pause" } }));
			paused(true);
			await vi.advanceTimersByTimeAsync(0);
			expect(wc().setAudioMuted).toHaveBeenCalledTimes(1);
			h.setViews(spec({ control: { seq: 2, action: "pause" } }));
			await vi.advanceTimersByTimeAsync(0);
			paused(false);
			await vi.advanceTimersByTimeAsync(0);
			expect(wc().setAudioMuted).toHaveBeenLastCalledWith(true);
		});
	});

	describe("volume bridge", () => {
		it("holds a page's sound to the ceiling once it plays, and reports how", async () => {
			h.setViews(spec());
			start();
			wc().answer = () => ({ elements: 1, gain: 1, volume: 0 });
			wc().emit("audio-state-changed", { audible: true });
			await vi.advanceTimersByTimeAsync(0);
			expect(h.patches()).toContainEqual({ audible: true });
			expect(h.patches()).toContainEqual({ soundControl: "level" });
			wc().answer = () => ({ elements: 2, gain: 1, volume: 0.5 });
			await vi.advanceTimersByTimeAsync(3000);
			expect(h.patches().at(-1)).toEqual({ soundControl: "element" });
			// Silence stops the checks.
			wc().emit("audio-state-changed", { audible: false });
			const count = wc().executeJavaScriptInIsolatedWorld.mock.calls.length;
			await vi.advanceTimersByTimeAsync(9000);
			const volumeCalls = wc()
				.executeJavaScriptInIsolatedWorld.mock.calls.slice(count)
				.filter((c) => c[2] === true);
			expect(volumeCalls).toHaveLength(0);
		});

		it("mutes a page whose sound it cannot reach", async () => {
			h.setViews(spec());
			start();
			wc().answer = () => ({ elements: 0, gain: 0, volume: 0 });
			wc().emit("audio-state-changed", { audible: true });
			await vi.advanceTimersByTimeAsync(0);
			expect(wc().setAudioMuted).toHaveBeenLastCalledWith(true);
			expect(h.patches()).toContainEqual({ soundControl: "muted" });
			// It keeps checking while muted, and unmutes once it reaches the sound.
			wc().emit("audio-state-changed", { audible: false });
			wc().answer = () => ({ elements: 1, gain: 1, volume: 0 });
			await vi.advanceTimersByTimeAsync(3000);
			expect(wc().setAudioMuted).toHaveBeenLastCalledWith(false);
		});

		it("treats a failed volume script as unreachable", async () => {
			h.setViews(spec());
			start();
			wc().answer = () => {
				throw new Error("gone");
			};
			wc().emit("audio-state-changed", { audible: true });
			await vi.advanceTimersByTimeAsync(0);
			expect(h.patches()).toContainEqual({ soundControl: "muted" });
		});

		it("follows the Media loudness and level adjustments", async () => {
			h.setViews(spec());
			start();
			wc().answer = () => ({ elements: 1, gain: 1, volume: 0 });
			wc().emit("audio-state-changed", { audible: true });
			await vi.advanceTimersByTimeAsync(0);
			const before = wc().executeJavaScriptInIsolatedWorld.mock.calls.length;
			h.state.set("settings.loudness", { ...FULL, media: 0.064 });
			await vi.advanceTimersByTimeAsync(0);
			h.state.set("plugins.instances", { media: { level: 50 } } as never);
			await vi.advanceTimersByTimeAsync(0);
			// Each change sends the guard a new ceiling and holds the sound again.
			expect(
				wc().executeJavaScriptInIsolatedWorld.mock.calls.length - before,
			).toBe(4);
		});
	});

	describe("typing", () => {
		it("reports typing when a pressed field has focus, and stops when it loses it", async () => {
			h.setViews(spec());
			start();
			wc().answer = () => ({ editable: true, changed: true, pressed: true });
			await vi.advanceTimersByTimeAsync(400);
			const typing = h.patches().find((p) => "typing" in p);
			expect(typing?.typing).toEqual(expect.any(Number));
			// Unchanged focus reports nothing new.
			const count = h.reports.length;
			wc().answer = () => ({ editable: true, changed: false, pressed: false });
			await vi.advanceTimersByTimeAsync(400);
			expect(h.reports.length).toBe(count);
			wc().answer = () => ({ editable: false, changed: true, pressed: false });
			await vi.advanceTimersByTimeAsync(400);
			expect(h.patches().at(-1)).toEqual({ typing: null });
		});

		it("ignores focus the page moved by itself, long after a press", async () => {
			h.setViews(spec());
			start();
			wc().answer = () => ({ editable: true, changed: true, pressed: false });
			await vi.advanceTimersByTimeAsync(400);
			expect(h.patches().some((p) => "typing" in p)).toBe(false);
			// Soon after a press in the page, it counts.
			wc().emit("input-event", {}, { type: "touchStart" });
			await vi.advanceTimersByTimeAsync(400);
			expect(h.patches().some((p) => "typing" in p)).toBe(true);
		});

		it("does not check a hidden page", async () => {
			h.setViews(spec({ frame: null }));
			start();
			await vi.advanceTimersByTimeAsync(1200);
			expect(wc().executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
		});

		it("brings the field back into sight when the keyboard shrinks the frame", async () => {
			h.setViews(spec());
			start();
			wc().answer = () => ({ editable: true, changed: true, pressed: true });
			await vi.advanceTimersByTimeAsync(400);
			const before = wc().executeJavaScriptInIsolatedWorld.mock.calls.length;
			h.setViews(spec({ frame: { ...frame, height: 300 } }));
			expect(wc().executeJavaScriptInIsolatedWorld.mock.calls.length).toBe(
				before + 1,
			);
		});

		it("types text and keys into the page, never anywhere else", () => {
			h.setViews(spec());
			start();
			h.web.onType("w1", { text: "hello" });
			expect(wc().insertText).toHaveBeenCalledWith("hello");
			h.web.onType("w1", { key: "Enter" });
			expect(wc().sendInputEvent.mock.calls.map((c) => c[0])).toEqual([
				{ type: "keyDown", keyCode: "Enter" },
				{ type: "char", keyCode: "\r" },
				{ type: "keyUp", keyCode: "Enter" },
			]);
			h.web.onType("w1", { key: "Backspace" });
			expect(wc().sendInputEvent).toHaveBeenCalledTimes(5);
			h.web.onType("nope", { text: "x" });
			wc().crashed = true;
			h.web.onType("w1", { text: "x" });
			expect(wc().insertText).toHaveBeenCalledTimes(1);
		});
	});

	it("stops: removes every view and stops following the state", () => {
		h.setViews(spec(), spec({ widgetId: "w2" }));
		start();
		stop();
		expect(h.window.contentView.removeChildView).toHaveBeenCalledTimes(2);
		h.setViews(spec({ widgetId: "w3" }));
		expect(FakeView.made).toHaveLength(2);
	});
});

describe("clearing a web widget instance's site data", () => {
	it("empties its partition and starts its widgets over", async () => {
		const { core, web } = harness();
		await clearSiteData(core, "media");
		const ses = sessions.get("persist:media")!;
		expect(ses.clearData).toHaveBeenCalled();
		expect(ses.clearAuthCache).toHaveBeenCalled();
		expect(ses.cookies.flushStore).toHaveBeenCalled();
		expect(web.startOver).toHaveBeenCalledWith("media");
	});
});
