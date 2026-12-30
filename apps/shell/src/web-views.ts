/**
 * T3 web widget views (design 4.2, ADR-010, ADR-022, ADR-033). The core says which web views
 * should exist and where (`widgets.web`); this keeps one `WebContentsView` per open web widget in
 * step with it, enforces the content policy, and reports what it sees back to the core.
 *
 * - Each view uses its plugin instance's own partition (`persist:<instanceId>`), sandboxed. It has
 *   no preload, except the fixed video resolution cap (web-preload.ts) for a declaration with
 *   `maxVideoHeight` (ADR-010). Every permission is denied except fullscreen;
 *   downloads and pop-ups are refused.
 * - Main-frame navigation outside the declared scope is cancelled and reported, so the widget can
 *   name the blocked host (ADR-010). Non-web schemes never pass the scope check.
 * - Views sit above the UI view, at the frame the renderer reports, and are hidden while the
 *   renderer shows something over them (a null frame). HTML fullscreen stays inside the view
 *   (spike S3); the window itself never changes fullscreen state for it.
 * - The media bridge (ADR-022) runs a fixed script in an isolated world, only for declarations
 *   with `media: true`: it pauses, plays, seeks and reads the page's media. Without it, or when it finds
 *   no media element, pausing mutes the view instead. It also reads the seconds played, which
 *   the core keeps in the resume snapshot for a declaration with `position`.
 * - The volume bridge (ADR-036), the media bridge's volume part, runs in every web view once it
 *   plays sound, and again while it does and whenever the ceiling changes. The ceiling is the
 *   hub's Media volume times the instance's level adjustment. Each media element goes through a
 *   gain node of the bridge's own, so the page's own slider and mute work within the ceiling;
 *   one that cannot (already routed by the page, or cross-origin without CORS, which Web Audio
 *   would play as silence) has its `volume` set to the ceiling instead. When the bridge reaches
 *   no media element, the view is muted. How it held the sound is reported to the core. Before
 *   that, a guard installed when each document is ready holds media to the ceiling as it starts.
 * - An instance that chose its page's mobile site (ADR-033) tells the page it is an
 *   Android phone: its partition's user agent says so, keeping "Electron" in it, and requests
 *   carry the mobile client hints. Nothing else about the page changes.
 * - The page's zoom is the canvas scale times the declaration's zoom, lowered so the page is at
 *   least the declaration's `minWidth` wide. Back and Forward run in the page's own history.
 * - A press or key in a page counts as touch for the return to the ambient view and display power
 *   (design 4.7), as a press on the renderer does: input to a view never reaches the renderer.
 * - Going on to a page's next item presses the page's own key for it, after leaving a field that
 *   would take the key as text, and works in a hidden view as well; going to the one before it goes
 *   back in the page's history (ADR-050). Neither counts as touch. A page muted from the hub gets its
 *   sound back only once it has been paused, where that is why the mute ended.
 * - What a page lists that a search found is read (`page-list.ts`, ADR-050) while the core asks for it, which
 *   is only while it is on screen. What someone then chooses is played as if they had pressed play: that
 *   is tried until it plays or the core gives up, for a page may be there before its player is.
 * - A minimised web widget whose media plays keeps its view, hidden, until the core drops it from
 *   `widgets.web` (ADR-033); a media page is not throttled while hidden.
 * - Text (design 4.2, spike S1): while a text field in a shown page has focus after a person's
 *   press, the shell reports `typing` and the frame opens its keyboard. A fixed script in the
 *   isolated world looks at which element has focus, never at what it holds. Typed text arrives
 *   through `core.web.onType` and goes in with `insertText`, whichever view has browser focus,
 *   and even while the page is hidden because the keyboard left it no height: its field keeps
 *   focus and takes the text out of sight.
 * - Cursor hiding is installed in each page, as in the UI.
 */
import {
	webInScope,
	type Core,
	type WebReport,
	type WebStatus,
	type WebView,
} from "@skyhold/core";
import {
	session,
	WebContentsView,
	type BaseWindow,
	type Session,
	type WebContents,
} from "electron";
import { ListReader } from "./page-list";

/**
 * The user agent for a page's mobile site: the hub's own, with an Android platform and "Mobile",
 * keeping Electron's and Chromium's tokens (ADR-033).
 */
export function mobileUserAgent(base: string): string {
	return base
		.replace(/\([^)]*\)/, "(Linux; Android 14; K)")
		.replace(/(?<!Mobile )Safari\/([\d.]+)/, "Mobile Safari/$1");
}

/** Input in a web view that counts as touch (design 4.7), like a pointer press in the renderer. */
export const TOUCH_INPUT = new Set([
	"mouseDown",
	"touchStart",
	"gestureTapDown",
	"pointerDown",
	"rawKeyDown",
	"keyDown",
]);
/** Touch activity in a page is reported at most this often, as the renderer does. */
const TOUCH_REPORT_MS = 5_000;

/** The isolated world the shell's own scripts run in; never the page's main world. */
const BRIDGE_WORLD = 1010;

const CURSOR_CSS =
	':root[data-last-input="pen"], :root[data-last-input="pen"] *, ' +
	':root[data-last-input="touch"], :root[data-last-input="touch"] * ' +
	"{ cursor: none !important; }";
/**
 * A page may make its whole root element fullscreen and pin its player over the rest (YouTube
 * Kids does), which leaves the page's own scrollbar beside the video. Hide it until it leaves
 * fullscreen; the page's scrolling itself is untouched.
 */
const FULLSCREEN_CSS =
	":root:fullscreen, :root:fullscreen > body { scrollbar-width: none !important; }";
const CURSOR_SCRIPT = `(() => {
	const root = document.documentElement;
	const seen = (e) => {
		const kind = e.pointerType || "mouse";
		if (kind === "pen" && e.type !== "pointerdown") return;
		if (root.dataset.lastInput !== kind) root.dataset.lastInput = kind;
	};
	for (const t of ["pointerdown", "pointermove"])
		window.addEventListener(t, seen, { capture: true, passive: true });
})()`;

/**
 * The page's media elements that count as what is playing: not muted, or heard before. A page's
 * muted autoplay preview (YouTube's feed, an advert) is not something a person played, but a video
 * they muted with the page's own button still is (ADR-036: a mute is the session's own).
 */
const MEDIA = `
	const heard = globalThis.__fhHeard || (globalThis.__fhHeard = new WeakSet());
	const every = [...document.querySelectorAll("video, audio")];
	for (const x of every) if (!x.paused && !x.muted && x.volume > 0) heard.add(x);
	const all = every.filter((x) => !x.muted || heard.has(x));`;

/** Pause every playing media element; true when the page has any media element. */
export const PAUSE_SCRIPT = `(() => {
	const all = [...document.querySelectorAll("video, audio")];
	for (const e of all) if (!e.paused) e.pause();
	return all.length > 0;
})()`;
/** Play the paused element that had played, else the first; true when there was one. */
export const PLAY_SCRIPT = `(() => {${MEDIA}
	const e = all.find((x) => x.paused && x.currentTime > 0) || all[0];
	if (!e) return false;
	e.play().catch(() => {});
	return true;
})()`;
/**
 * Move the playing element, else the paused one that had played, to `seconds`, or by `relative`
 * seconds, within its length; true when there was one. Only numbers reach the script.
 */
export function seekScript(to: {
	seconds?: number;
	relative?: number;
}): string {
	const n = (v: number | undefined) =>
		typeof v === "number" && Number.isFinite(v) ? String(v) : "null";
	return `((seconds, relative) => {${MEDIA}
	const e = all.find((x) => !x.paused && !x.ended) || all.find((x) => x.currentTime > 0);
	if (!e) return false;
	let t = relative !== null ? e.currentTime + relative : seconds;
	if (t === null) return false;
	if (Number.isFinite(e.duration)) t = Math.min(t, e.duration);
	e.currentTime = Math.max(0, t);
	return true;
})(${n(to.seconds)}, ${n(to.relative)})`;
}

/**
 * What is playing: the page's Media Session title, else nothing; the state; and the seconds
 * played of the playing element, else of the paused one that had played.
 */
export const STATE_SCRIPT = `(() => {${MEDIA}
	const live = all.find((x) => !x.paused && !x.ended);
	const had = live || all.find((x) => x.currentTime > 0 && !x.ended);
	const meta = navigator.mediaSession && navigator.mediaSession.metadata;
	return {
		media: all.length ? (live ? "playing" : "paused") : "none",
		video: !!had && had.tagName === "VIDEO" && had.videoWidth > 0,
		title: meta && typeof meta.title === "string" ? meta.title.slice(0, 200) : "",
		artist: meta && typeof meta.artist === "string" ? meta.artist.slice(0, 200) : "",
		position: had && Number.isFinite(had.currentTime) ? had.currentTime : undefined,
	};
})()`;

/**
 * The volume bridge (ADR-036): hold the page's media elements to `ceiling` (0 to 2). An element
 * is routed through a gain node once the bridge's audio context runs and its media is the page's
 * own (same origin, a blob or data URL, or CORS); otherwise, or when routing fails, its `volume`
 * is set to the ceiling, at most 1. A limiter follows the gain while the ceiling is above 1.
 * Returns how many elements each way. Run with a user gesture, so the context may start.
 */
export function volumeScript(ceiling: number): string {
	const c = Math.min(2, Math.max(0, Number.isFinite(ceiling) ? ceiling : 1));
	return `(async (ceiling) => {
	const st = window.__fhVolume || (window.__fhVolume = { els: new WeakMap(), ctx: null });
	st.ceiling = ceiling;
	const all = [...document.querySelectorAll("video, audio")];
	if (!all.length) return { elements: 0, gain: 0, volume: 0 };
	if (!st.ctx) try { st.ctx = new AudioContext({ latencyHint: "playback" }); } catch {}
	const ctx = st.ctx;
	if (ctx && ctx.state !== "running")
		await Promise.race([ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 300))]);
	const running = !!ctx && ctx.state === "running";
	const own = (e) => {
		if (e.crossOrigin) return true;
		const src = e.currentSrc || e.src || "";
		if (!src || /^(blob|data|mediastream):/.test(src)) return true;
		try { return new URL(src, location.href).origin === location.origin; } catch { return false; }
	};
	let gain = 0, volume = 0;
	for (const e of all) {
		let r = st.els.get(e);
		if (!r || (r.mode === "volume" && !r.tried && running)) {
			const saved = r ? r.saved : e.volume;
			r = { mode: "volume", saved, tried: running };
			if (running && own(e))
				try {
					const source = ctx.createMediaElementSource(e);
					const g = ctx.createGain();
					// From the ceiling at once: a gain starts at 1, which a ramp would let be heard.
					g.gain.value = ceiling;
					const lim = ctx.createDynamicsCompressor();
					lim.threshold.value = -1; lim.knee.value = 0; lim.ratio.value = 20;
					lim.attack.value = 0.003; lim.release.value = 0.25;
					lim.connect(ctx.destination);
					source.connect(g);
					r = { mode: "gain", gain: g, lim, limited: null };
					e.volume = saved;
				} catch {}
			st.els.set(e, r);
		}
		if (r.mode === "gain") {
			const limited = ceiling > 1;
			if (r.limited !== limited) {
				r.gain.disconnect();
				r.gain.connect(limited ? r.lim : ctx.destination);
				r.limited = limited;
			}
			r.gain.gain.setTargetAtTime(ceiling, ctx.currentTime, 0.05);
			gain++;
		} else {
			e.volume = r.held = Math.min(1, ceiling);
			r.bridged = true;
			volume++;
		}
	}
	return { elements: all.length, gain, volume };
})(${c})`;
}

/**
 * The volume bridge's guard (ADR-036), installed when a page's document is ready and given each
 * new ceiling: the bridge itself runs only once the page is heard, and that is late enough for a
 * loud start. Until the bridge routes an element, the guard holds its `volume` to the ceiling,
 * at most 1, as it starts to play, as the page changes it, and for what already plays. What the
 * page asked for is kept, and given back as far as the ceiling allows when that rises: a page that
 * starts while the hub is silent, or quieter for a voice assistant, may be too quiet to be heard,
 * and the bridge would never run. The bridge gives it back once it routes the element.
 */
export function volumeGuardScript(ceiling: number): string {
	const c = Math.min(2, Math.max(0, Number.isFinite(ceiling) ? ceiling : 1));
	return `((ceiling) => {
	const st = window.__fhVolume || (window.__fhVolume = { els: new WeakMap(), ctx: null });
	st.ceiling = ceiling;
	const hold = (e) => {
		if (!(e instanceof HTMLMediaElement)) return;
		let r = st.els.get(e);
		if (!r) st.els.set(e, (r = { mode: "volume", saved: e.volume, tried: false }));
		if (r.mode !== "volume") return;
		// Its volume is the page's own, unless it is still what was set here or by the bridge.
		if (e.volume !== r.held) r.saved = e.volume;
		const next = Math.min(1, st.ceiling, r.bridged ? e.volume : r.saved);
		if (e.volume !== next) e.volume = next;
		r.held = next;
	};
	if (!st.guarded) {
		st.guarded = true;
		for (const type of ["play", "playing", "volumechange"])
			document.addEventListener(type, (event) => hold(event.target), true);
	}
	for (const e of document.querySelectorAll("video, audio")) if (!e.paused) hold(e);
})(${c})`;
}

/** What someone chose is tried this often, until it plays. */
const START_MS = 300;

/** While a page plays sound, the volume bridge runs this often, for elements it adds later. */
const VOLUME_CHECK_MS = 3_000;

/** A focus after a press this recent is a person's; a page's own autofocus opens no keyboard. */
const PRESS_MS = 5_000;
const TYPING_CHECK_MS = 400;

/** Remembers which elements the last press was on, for `TYPING_SCRIPT`. */
export const PRESS_SCRIPT = `(() => {
	if (window.__fhTyping) return;
	const seen = (window.__fhTyping = { press: [], last: null });
	window.addEventListener("pointerdown", (e) => { seen.press = e.composedPath(); },
		{ capture: true, passive: true });
})()`;
const FOCUSED = `
	let e = document.activeElement;
	for (let i = 0; e && i < 20; i++) {
		let inner = null;
		if (e.shadowRoot) inner = e.shadowRoot.activeElement;
		else if (e.tagName === "IFRAME")
			try { inner = e.contentDocument && e.contentDocument.activeElement; } catch {}
		if (!inner) break;
		e = inner;
	}`;
/**
 * Whether the focused element takes text, whether it is another one than last time, and whether
 * the last press was on it. Its value is never read.
 */
export const TYPING_SCRIPT = `(() => {${FOCUSED}
	const seen = window.__fhTyping || (window.__fhTyping = { press: [], last: null });
	const types = ["text", "search", "email", "password", "url", "tel", "number"];
	const editable = !!e && (
		e.isContentEditable === true ||
		((e.tagName === "TEXTAREA" || (e.tagName === "INPUT" && types.includes(e.type))) &&
			!e.disabled && !e.readOnly));
	const changed = editable && seen.last !== e;
	const pressed = editable && seen.press.includes(e);
	seen.last = editable ? e : null;
	seen.press = [];
	return { editable, changed, pressed };
})()`;
/** Leave the focused field, so that a key goes to the page and not into the field's text. */
export const LEAVE_FIELD_SCRIPT = `(() => {
	const e = document.activeElement;
	if (e && e !== document.body && e.blur) e.blur();
})()`;
/** Keep the field in sight once the keyboard has taken part of the page's height. */
const REVEAL_SCRIPT = `(() => {${FOCUSED}
	if (e && e.scrollIntoView) e.scrollIntoView({ block: "nearest" });
})()`;

interface Live {
	view: WebContentsView;
	generation: number;
	controlSeq: number;
	navSeq: number;
	/** Muted by the shell because the bridge could not pause the page. */
	mutedByShell: boolean;
	/** Muted because the volume bridge reached no media element (ADR-036). */
	mutedForVolume: boolean;
	/** Muted from the hub (`media.mute`). */
	muted: boolean;
	/** The last media action sent to the page; done once that has run. */
	acting: Promise<void>;
	/** The shell itself presses a key in the page. */
	pressing: boolean;
	/** Reads what the page lists; it does so only while the core wants that. */
	list: ListReader;
	listed: boolean;
	/** The core's number for what is being started, once it was tried. */
	start: number | undefined;
	instanceId: string;
	/** It has played sound, so the volume bridge holds it. */
	heard: boolean;
	volumeCheck: ReturnType<typeof setInterval> | null;
	shown: boolean;
	poll: ReturnType<typeof setInterval> | null;
	typingCheck: ReturnType<typeof setInterval> | null;
	typing: number | null;
	/**
	 * A typing check is waiting for its answer. Electron holds a script until a loading page stops
	 * loading, so without this a slow load piles up a check every `TYPING_CHECK_MS`.
	 */
	typingBusy: boolean;
	pressedAt: number;
	height: number;
}

export interface WebViewsOptions {
	core: Core;
	window: BaseWindow;
	/** The kiosk window is fullscreen already; a windowed one must not become so. */
	kiosk: boolean;
	/** The built video resolution cap preload (web-preload.ts), for capped declarations. */
	capPreload?: string;
}

export function startWebViews(o: WebViewsOptions): { stop(): void } {
	const { core, window } = o;
	const live = new Map<string, Live>();
	const sessions = new Set<string>();
	const log = core.log.child("web-views");
	let touchedAt = 0;
	let touchedIn = "";
	const touched = (widgetId: string) => {
		const now = Date.now();
		if (widgetId === touchedIn && now - touchedAt < TOUCH_REPORT_MS) return;
		touchedAt = now;
		touchedIn = widgetId;
		void core.idle.touch();
		// The renderer sees no press in a page, so the app that was used last is said here. That
		// one has closed in the meantime is no harm.
		void core.invoke(
			"widget.focus",
			{ widgetId },
			{ channel: "ui", source: "web-views" },
		);
	};

	/** Each partition's own user agent, and whether it is on its mobile site now. */
	const baseAgent = new Map<string, string>();
	const mobile = new Map<string, boolean>();

	const setUpSession = (partition: string): Session => {
		const ses = session.fromPartition(partition);
		if (sessions.has(partition)) return ses;
		sessions.add(partition);
		baseAgent.set(partition, ses.getUserAgent());
		// The only webRequest listener on this session (ADR-010): mobile client hints, when the
		// instance chose its mobile site.
		ses.webRequest.onBeforeSendHeaders((details, callback) => {
			if (!mobile.get(partition)) return callback({});
			const headers = { ...details.requestHeaders };
			for (const name of Object.keys(headers))
				if (/^sec-ch-ua-(mobile|platform)$/i.test(name)) delete headers[name];
			headers["Sec-CH-UA-Mobile"] = "?1";
			headers["Sec-CH-UA-Platform"] = '"Android"';
			callback({ requestHeaders: headers });
		});
		// ADR-010: deny device permissions; HTML fullscreen is scoped to the view (S3).
		ses.setPermissionRequestHandler((_wc, permission, callback) =>
			callback(permission === "fullscreen"),
		);
		ses.setPermissionCheckHandler(
			(_wc, permission) => permission === "fullscreen",
		);
		ses.on("will-download", (event) => event.preventDefault());
		return ses;
	};

	const report = (widgetId: string, patch: WebReport) =>
		core.web.report(widgetId, patch);

	const host = (url: string) => {
		try {
			return new URL(url).host || url.slice(0, 60);
		} catch {
			return url.slice(0, 60);
		}
	};

	function wire(widgetId: string, spec: WebView, wc: WebContents): void {
		const guard = (event: { preventDefault(): void }, url: string) => {
			if (webInScope(url, spec.scope)) return;
			event.preventDefault();
			report(widgetId, { blocked: { host: host(url), at: Date.now() } });
			log.info("Blocked a web widget navigation", {
				widgetId,
				host: host(url),
			});
		};
		wc.setWindowOpenHandler(({ url }) => {
			report(widgetId, { blocked: { host: host(url), at: Date.now() } });
			return { action: "deny" };
		});
		wc.on("will-navigate", (event) => guard(event, event.url));
		wc.on("will-redirect", (event) => {
			if (event.isMainFrame) guard(event, event.url);
		});
		wc.on("will-frame-navigate", (event) => {
			if (event.isMainFrame) guard(event, event.url);
		});
		const seen = (url: string) => {
			if (!webInScope(url, spec.scope)) return;
			live.get(widgetId)?.list.stir();
			// The frame's Back and Forward follow the page's own history.
			const history = wc.navigationHistory;
			const from = history.getEntryAtIndex(history.getActiveIndex() - 1)?.url;
			report(widgetId, {
				url,
				canGoBack: history.canGoBack(),
				canGoForward: history.canGoForward(),
				cameFrom: from && webInScope(from, spec.scope) ? from : null,
			});
		};
		wc.on("did-navigate", (_e, url) => {
			report(widgetId, { failed: false });
			seen(url);
		});
		wc.on("did-fail-load", (_e, code, _text, _url, isMainFrame) => {
			// -3 is a load given up for another one, or refused by the scope.
			if (isMainFrame && code !== -3) {
				log.info("A web widget's page could not be loaded", { widgetId, code });
				report(widgetId, { failed: true, loading: false });
			}
		});
		wc.on("did-navigate-in-page", (_e, url, isMainFrame) => {
			if (isMainFrame) seen(url);
		});
		wc.on("input-event", (_e, input) => {
			const l = live.get(widgetId);
			l?.list.stir();
			if (l?.pressing || !TOUCH_INPUT.has(input.type)) return;
			touched(widgetId);
			if (l) l.pressedAt = Date.now();
		});
		wc.on("page-title-updated", (_e, title) =>
			report(widgetId, { title: title.slice(0, 200) }),
		);
		wc.on("did-start-loading", () => report(widgetId, { loading: true }));
		wc.on("did-stop-loading", () => {
			live.get(widgetId)?.list.stir();
			report(widgetId, { loading: false });
		});
		wc.on("audio-state-changed", (event) => {
			report(widgetId, { audible: event.audible });
			const l = live.get(widgetId);
			if (!l) return;
			if (event.audible) {
				l.heard = true;
				void holdVolume(widgetId, l);
				l.volumeCheck ??= setInterval(
					() => void holdVolume(widgetId, l),
					VOLUME_CHECK_MS,
				);
			} else if (l.volumeCheck && !l.mutedForVolume) {
				clearInterval(l.volumeCheck);
				l.volumeCheck = null;
			}
		});
		if (spec.media) {
			// Known at once, not with the next poll: someone may say "pause" or "carry on" right after.
			const read = () => {
				const l = live.get(widgetId);
				if (l) void readState(widgetId, l);
			};
			wc.on("media-started-playing", read);
			wc.on("media-paused", read);
		}
		wc.on("render-process-gone", (_e, details) => {
			log.warn("A web widget's page stopped", {
				widgetId,
				reason: details.reason,
			});
			report(widgetId, { crashed: true, audible: false });
		});
		wc.on("dom-ready", () => {
			void wc.insertCSS(CURSOR_CSS + FULLSCREEN_CSS).catch(() => {});
			void wc
				.executeJavaScriptInIsolatedWorld(BRIDGE_WORLD, [
					{ code: CURSOR_SCRIPT },
					{ code: PRESS_SCRIPT },
				])
				.catch(() => {});
			const l = live.get(widgetId);
			if (l) guardVolume(l, true);
		});
		wc.on("enter-html-full-screen", () => {
			// Fullscreen fills the view only; keep the windowed shell as it was (spike S3).
			const l = live.get(widgetId);
			const frame = core.state.get("widgets.web")?.[widgetId]?.frame;
			if (l && frame) l.view.setBounds(bounds(frame));
			if (!o.kiosk) setImmediate(() => window.setFullScreen(false));
		});
	}

	function create(spec: WebView): Live {
		const ses = setUpSession(spec.partition);
		const base = baseAgent.get(spec.partition)!;
		mobile.set(spec.partition, spec.mobile === true);
		ses.setUserAgent(spec.mobile ? mobileUserAgent(base) : base);
		const view = new WebContentsView({
			webPreferences: {
				partition: spec.partition,
				sandbox: true,
				contextIsolation: true,
				nodeIntegration: false,
				spellcheck: false,
				// Media plays when a person starts it; nothing autoplays with sound.
				autoplayPolicy: "user-gesture-required",
				// A media page keeps playing, and moves on to its next item, while hidden in the
				// background (ADR-033).
				backgroundThrottling: !spec.media,
				// ADR-010: only the fixed cap, and only when declared.
				...(spec.maxVideoHeight && o.capPreload
					? {
							preload: o.capPreload,
							additionalArguments: [
								`--sky-max-video-height=${spec.maxVideoHeight}`,
							],
						}
					: {}),
			},
		});
		view.setBackgroundColor("#000000");
		view.setVisible(false);
		// Added after the UI view, so it draws above it (spike S2).
		window.contentView.addChildView(view);
		wire(spec.widgetId, spec, view.webContents);
		const l: Live = {
			view,
			generation: spec.generation,
			controlSeq: spec.control?.seq ?? 0,
			navSeq: spec.nav?.seq ?? 0,
			mutedByShell: false,
			mutedForVolume: false,
			muted: false,
			acting: Promise.resolve(),
			pressing: false,
			list: new ListReader({
				wc: view.webContents,
				wanted: () => core.state.get("widgets.web")?.[spec.widgetId]?.list,
				onRead: (page, links) => core.web.read(spec.widgetId, page, links),
			}),
			listed: false,
			start: undefined,
			instanceId: spec.instanceId,
			heard: false,
			volumeCheck: null,
			shown: false,
			poll: null,
			typingCheck: null,
			typing: null,
			typingBusy: false,
			pressedAt: 0,
			height: 0,
		};
		l.typingCheck = setInterval(
			() => void checkTyping(spec.widgetId, l),
			TYPING_CHECK_MS,
		);
		if (spec.media)
			l.poll = setInterval(() => void readState(spec.widgetId, l), 3000);
		// Registered before it loads: loading reports to the core, which can bring the next `sync`
		// before this returns, and that must find this view rather than make another.
		live.set(spec.widgetId, l);
		void load(spec, l);
		return l;
	}

	async function load(spec: WebView, l: Live): Promise<void> {
		report(spec.widgetId, { crashed: false, loading: true });
		try {
			await l.view.webContents.loadURL(spec.url);
		} catch {
			// Navigation errors show in the page; a blocked start was reported by the guard.
		}
	}

	async function readState(widgetId: string, l: Live): Promise<void> {
		const wc = l.view.webContents;
		if (wc.isDestroyed() || wc.isCrashed()) return;
		try {
			const s = (await wc.executeJavaScriptInIsolatedWorld(BRIDGE_WORLD, [
				{ code: STATE_SCRIPT },
			])) as {
				media?: WebStatus["media"];
				title?: string;
				artist?: string;
				position?: number;
				video?: boolean;
			};
			report(widgetId, {
				...(s.media ? { media: s.media } : {}),
				...(s.title ? { title: s.title } : {}),
				...(s.artist ? { artist: s.artist } : {}),
				...(typeof s.video === "boolean" ? { video: s.video } : {}),
				...(typeof s.position === "number" && s.position >= 0
					? { position: Math.floor(s.position) }
					: {}),
			});
		} catch {
			// The page is between documents.
		}
	}

	/** The hub's Media loudness times the instance's level adjustment (ADR-036). */
	const ceilingFor = (instanceId: string): number => {
		const level =
			core.state.get("plugins.instances")?.[instanceId]?.level ?? 100;
		return core.state.get("settings.loudness").media * (level / 100);
	};

	const setMuted = (l: Live) =>
		l.view.webContents.setAudioMuted(
			l.mutedByShell || l.mutedForVolume || l.muted,
		);

	function mute(l: Live, muted: boolean): void {
		if (l.muted === muted || l.view.webContents.isDestroyed()) return;
		l.muted = muted;
		setMuted(l);
	}

	async function holdVolume(widgetId: string, l: Live): Promise<void> {
		const wc = l.view.webContents;
		if (wc.isDestroyed() || wc.isCrashed()) return;
		type Held = { elements: number; gain: number; volume: number };
		let held: Held | null;
		try {
			held = (await wc.executeJavaScriptInIsolatedWorld(
				BRIDGE_WORLD,
				[{ code: volumeScript(ceilingFor(l.instanceId)) }],
				// A gesture lets the bridge's audio context start, as the page's own did.
				true,
			)) as Held;
		} catch {
			held = null;
		}
		if (live.get(widgetId) !== l || wc.isDestroyed()) return;
		// ADR-036: sound the bridge cannot hold to the Media volume is muted.
		const reached = !!held && held.elements > 0;
		if (l.mutedForVolume === reached) {
			l.mutedForVolume = !reached;
			setMuted(l);
			if (!reached)
				log.info("A web widget's sound could not be reached, so it is muted", {
					widgetId,
				});
		}
		report(widgetId, {
			soundControl: !reached ? "muted" : held!.volume > 0 ? "element" : "level",
		});
	}

	/** The ceiling each page's guard was last given, so an unchanged one is not sent again. */
	const guarded = new WeakMap<Live, number>();
	/** Gives the page's guard the ceiling (see `volumeGuardScript`); `fresh` for a new document. */
	function guardVolume(l: Live, fresh = false): void {
		const wc = l.view.webContents;
		if (wc.isDestroyed() || wc.isCrashed()) return;
		const ceiling = ceilingFor(l.instanceId);
		if (!fresh && guarded.get(l) === ceiling) return;
		guarded.set(l, ceiling);
		void wc
			.executeJavaScriptInIsolatedWorld(BRIDGE_WORLD, [
				{ code: volumeGuardScript(ceiling) },
			])
			.catch(() => {});
	}

	/** The Media loudness or a level adjustment changed: every page follows it. */
	const followCeiling = () => {
		for (const [id, l] of live) {
			guardVolume(l);
			if (l.heard) void holdVolume(id, l);
		}
	};
	const offCeiling = [
		core.state.subscribe("settings.loudness", followCeiling, {
			immediate: false,
		}),
		core.state.subscribe("plugins.instances", followCeiling, {
			immediate: false,
		}),
	];

	let typingSeq = 0;
	async function checkTyping(widgetId: string, l: Live): Promise<void> {
		const wc = l.view.webContents;
		if (!l.shown || l.typingBusy || wc.isDestroyed() || wc.isCrashed()) return;
		l.typingBusy = true;
		try {
			const s = (await wc.executeJavaScriptInIsolatedWorld(BRIDGE_WORLD, [
				{ code: TYPING_SCRIPT },
			])) as { editable: boolean; changed: boolean; pressed: boolean };
			let next = l.typing;
			if (!s.editable) next = null;
			else if (
				s.pressed ||
				(s.changed &&
					(l.typing !== null || Date.now() - l.pressedAt < PRESS_MS))
			)
				next = ++typingSeq;
			if (next === l.typing || live.get(widgetId) !== l) return;
			l.typing = next;
			report(widgetId, { typing: next });
		} catch {
			// The page is between documents.
		} finally {
			l.typingBusy = false;
		}
	}

	// Never log or keep what is typed: it may be a password.
	core.web.onType = (widgetId, typed) => {
		const l = live.get(widgetId);
		const wc = l?.view.webContents;
		// Only the frame's own keyboard sends this (UI-only), so the frame is in sight. A page the
		// keyboard left no height is hidden, but its field keeps focus and what is typed still goes
		// in, out of sight, whether the keyboard opened for a tapped field or by the Keyboard button.
		if (!l) return;
		if (!wc || wc.isDestroyed() || wc.isCrashed()) return;
		l.pressedAt = Date.now();
		if ("text" in typed) {
			void wc.insertText(typed.text).catch(() => {});
			return;
		}
		wc.sendInputEvent({ type: "keyDown", keyCode: typed.key });
		// Enter's character submits forms and breaks lines, as a hardware key's does.
		if (typed.key === "Enter")
			wc.sendInputEvent({ type: "char", keyCode: "\u000d" });
		wc.sendInputEvent({ type: "keyUp", keyCode: typed.key });
	};

	/** Play what someone chose. The page shows it already, and may not have its player ready. */
	async function start(widgetId: string, l: Live, seq: number): Promise<void> {
		const wc = l.view.webContents;
		if (l.mutedByShell) {
			l.mutedByShell = false;
			setMuted(l);
		}
		while (
			live.get(widgetId) === l &&
			!wc.isDestroyed() &&
			core.state.get("widgets.web")?.[widgetId]?.start === seq
		) {
			await wc
				.executeJavaScriptInIsolatedWorld(
					BRIDGE_WORLD,
					[{ code: PLAY_SCRIPT }],
					// Someone asked for just this: it counts as their pressing play.
					true,
				)
				.catch(() => {
					// The page is between documents.
				});
			await readState(widgetId, l);
			await new Promise((done) => setTimeout(done, START_MS));
		}
	}

	/** Press a letter in a page, with Shift or without: "Shift+N". */
	async function pressKey(l: Live, key: string): Promise<void> {
		const wc = l.view.webContents;
		try {
			await wc.executeJavaScriptInIsolatedWorld(BRIDGE_WORLD, [
				{ code: LEAVE_FIELD_SCRIPT },
			]);
		} catch {
			// The page is between documents.
		}
		if (wc.isDestroyed() || wc.isCrashed()) return;
		const keyCode = key.slice(-1);
		const modifiers: Array<"shift"> = key.startsWith("Shift+") ? ["shift"] : [];
		l.pressing = true;
		for (const type of ["keyDown", "char", "keyUp"] as const)
			wc.sendInputEvent({ type, keyCode, modifiers });
		l.pressing = false;
	}

	async function control(
		spec: WebView,
		l: Live,
		c: NonNullable<WebView["control"]>,
	): Promise<void> {
		const wc = l.view.webContents;
		if (wc.isDestroyed()) return;
		if (c.action === "seek") {
			if (!spec.media) return;
			try {
				await wc.executeJavaScriptInIsolatedWorld(BRIDGE_WORLD, [
					{ code: seekScript(c) },
				]);
			} catch {
				// The page is between documents.
			}
			void readState(spec.widgetId, l);
			return;
		}
		if (c.action === "next" || c.action === "previous") {
			if (c.action === "next") await pressKey(l, c.key);
			else if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
			// What it plays now is to be heard.
			if (l.mutedByShell && !wc.isDestroyed()) {
				l.mutedByShell = false;
				setMuted(l);
			}
			return;
		}
		const action = c.action;
		let reached = false;
		if (spec.media)
			try {
				reached =
					(await wc.executeJavaScriptInIsolatedWorld(
						BRIDGE_WORLD,
						[{ code: action === "pause" ? PAUSE_SCRIPT : PLAY_SCRIPT }],
						// Play from Now playing is a person's tap, not the page's: count it as one.
						action === "play",
					)) === true;
			} catch {
				reached = false;
			}
		if (action === "pause" && !reached) {
			// ADR-022: a page the bridge cannot pause is muted instead.
			l.mutedByShell = true;
			setMuted(l);
		}
		if (action === "play" && l.mutedByShell) {
			l.mutedByShell = false;
			setMuted(l);
		}
		if (spec.media) void readState(spec.widgetId, l);
	}

	function remove(widgetId: string): void {
		const l = live.get(widgetId);
		if (!l) return;
		live.delete(widgetId);
		if (l.poll) clearInterval(l.poll);
		if (l.volumeCheck) clearInterval(l.volumeCheck);
		if (l.typingCheck) clearInterval(l.typingCheck);
		l.list.stop();
		window.contentView.removeChildView(l.view);
		if (!l.view.webContents.isDestroyed()) l.view.webContents.close();
	}

	function sync(): void {
		const views = core.state.get("widgets.web") ?? {};
		for (const id of [...live.keys()]) if (!views[id]) remove(id);
		for (const spec of Object.values(views)) {
			let l = live.get(spec.widgetId);
			if (l && l.view.webContents.isDestroyed()) {
				remove(spec.widgetId);
				l = undefined;
			}
			if (!l) l = create(spec);
			else if (l.generation !== spec.generation) {
				// Start over, or Try again after a crash: a fresh page.
				l.generation = spec.generation;
				if (l.view.webContents.isCrashed()) {
					remove(spec.widgetId);
					l = create(spec);
				} else void load(spec, l);
			}
			if (spec.frame && spec.frame.width > 0 && spec.frame.height > 0) {
				l.view.setBounds(bounds(spec.frame));
				l.view.webContents.setZoomFactor(zoomFor(spec, spec.frame));
				if (!l.shown) l.view.setVisible((l.shown = true));
				if (spec.frame.height < l.height && l.typing !== null)
					void l.view.webContents
						.executeJavaScriptInIsolatedWorld(BRIDGE_WORLD, [
							{ code: REVEAL_SCRIPT },
						])
						.catch(() => {});
				l.height = spec.frame.height;
			} else if (l.shown) l.view.setVisible((l.shown = false));
			if (spec.control && spec.control.seq !== l.controlSeq) {
				l.controlSeq = spec.control.seq;
				l.acting = control(spec, l, spec.control);
			}
			if (spec.muted) mute(l, true);
			else if (l.muted) {
				const { widgetId } = spec;
				void l.acting.then(() => {
					if (live.get(widgetId) !== l) return;
					if (!core.state.get("widgets.web")?.[widgetId]?.muted) mute(l, false);
				});
			}
			if (!!spec.list !== l.listed) {
				l.listed = !!spec.list;
				if (l.listed) l.list.stir();
			}
			if (spec.start !== l.start) {
				l.start = spec.start;
				if (spec.start !== undefined) void start(spec.widgetId, l, spec.start);
			}
			if (spec.nav && spec.nav.seq !== l.navSeq) {
				l.navSeq = spec.nav.seq;
				const history = l.view.webContents.navigationHistory;
				if (spec.nav.action === "back" && history.canGoBack()) history.goBack();
				// A page showing its own offline copy never fails a load, so the hub cannot reload
				// it by itself when the internet returns: the person can
				// (qualification check 11.4).
				if (spec.nav.action === "reload") l.view.webContents.reload();
				if (spec.nav.action === "forward" && history.canGoForward())
					history.goForward();
			}
		}
	}

	const off = core.state.subscribe("widgets.web", sync, { immediate: true });
	return {
		stop() {
			off();
			for (const stop of offCeiling) stop();
			core.web.onType = () => {};
			for (const id of [...live.keys()]) remove(id);
		},
	};
}

/**
 * The page's zoom: the canvas scale times the declaration's zoom, lowered when needed so the page
 * is at least its declared `minWidth` wide in CSS px and never scrolls sideways.
 */
export function zoomFor(
	spec: Pick<WebView, "zoom" | "minWidth">,
	frame: { width: number; zoom: number },
): number {
	const zoom = frame.zoom * spec.zoom;
	if (!spec.minWidth || frame.width <= 0) return zoom;
	return Math.max(0.25, Math.min(zoom, frame.width / spec.minWidth));
}

function bounds(frame: {
	x: number;
	y: number;
	width: number;
	height: number;
}) {
	return {
		x: Math.round(frame.x),
		y: Math.round(frame.y),
		width: Math.max(0, Math.round(frame.width)),
		height: Math.max(0, Math.round(frame.height)),
	};
}

/**
 * Sign out and clear site data (ADR-014, Web widget sessions): empties a plugin instance's
 * partition (cookies, storage, service workers and cache), whether or not a view of it is open,
 * then has the core start its web widgets over at their start page. The session stays usable,
 * signed out. Nothing from the partition is read or logged.
 */
export async function clearSiteData(
	core: Core,
	instanceId: string,
): Promise<void> {
	const ses = session.fromPartition(`persist:${instanceId}`);
	await ses.clearData();
	await ses.clearAuthCache();
	await ses.cookies.flushStore();
	core.web.startOver(instanceId);
	core.log
		.child("web-views")
		.info("Cleared a web widget instance's site data", { instanceId });
}
