// Spike probe (design section 14): S1 two-person input, S2 overlay layering, S3 fullscreen
// inside a web widget and S5 resource budget. Run it through tools/run.sh, which starts it under
// sway or cage (headless for rendering, on a VT with a uinput touch device for input). See README.md.
//
// Results go to --out=<dir>: results.json (checks and measurements), events.json (raw page
// events) and screenshots. The probe never reads or writes credentials.
const {
	app,
	BaseWindow,
	WebContentsView,
	screen: displays,
	session,
	utilityProcess,
} = require("electron");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const readline = require("node:readline");
const { execFile } = require("node:child_process");
const { pathToFileURL } = require("node:url");

// --- arguments and results ----------------------------------------------------------------

const args = Object.fromEntries(
	process.argv
		.filter((a) => a.startsWith("--") && a.includes("="))
		.map((a) => a.slice(2).split(/=(.*)/s, 2)),
);
const spike = (args.spike ?? "").toLowerCase();
const outDir = path.resolve(args.out ?? `spike-${spike}-${Date.now()}`);
fs.mkdirSync(outDir, { recursive: true });

// Chromium 156 decodes through VA-API by default on Linux when the GPU supports the codec;
// --hwdecode=off forces software decode for comparison.
if (args.hwdecode === "off")
	app.commandLine.appendSwitch("disable-accelerated-video-decode");
// On a hybrid laptop Chromium may pick the discrete GPU while the compositor renders on the
// integrated one. --gpu=<render node> pins Chromium's GPU process to one device.
if (args.gpu) app.commandLine.appendSwitch("render-node-override", args.gpu);

const results = {
	spike,
	args,
	electron: process.versions.electron,
	chrome: process.versions.chrome,
	started: new Date().toISOString(),
	checks: [],
	measurements: {},
};
const events = [];
let phase = "setup";

function log(...parts) {
	const line = `[${new Date().toISOString()}] ${parts.join(" ")}`;
	console.log(line);
	fs.appendFileSync(path.join(outDir, "probe.log"), line + "\n");
}
function check(name, pass, detail = {}) {
	results.checks.push({ name, pass, ...detail });
	log(pass ? "PASS" : "FAIL", name, JSON.stringify(detail));
}
function note(name, detail) {
	results.checks.push({ name, pass: null, ...detail });
	log("NOTE", name, JSON.stringify(detail));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred, ms = 15000, step = 100) {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await pred()) return true;
		await sleep(step);
	}
	return false;
}
function save() {
	results.finished = new Date().toISOString();
	fs.writeFileSync(
		path.join(outDir, "results.json"),
		JSON.stringify(results, null, "\t"),
	);
	fs.writeFileSync(
		path.join(outDir, "events.json"),
		JSON.stringify(events, null, "\t"),
	);
}

// --- views ----------------------------------------------------------------------------------

const pageUrl = (file, query = {}) =>
	`${pathToFileURL(path.join(__dirname, "pages", file)).href}?${new URLSearchParams(query)}`;

let win;
let full; // whole window content size in DIPs
let size; // test area: the window minus the instruction banner at the bottom
// Ctrl+Shift+Escape ends any run: sway's key binding (tools/run.sh) writes the marker file
// below, and the views catch the keys themselves under cage. The "aborted" marker tells run.sh to stop a batch
// and return to the desktop. Interactive runs (s6) finish normally and write their
// measurements; scripted runs save what they have and exit.
let stopRequested = false;
let interactive = false;
function requestStop(via = "Ctrl+Shift+Escape") {
	if (stopRequested) return;
	stopRequested = true;
	fs.writeFileSync(abortMarker, `${via}\n`);
	note("stopped", { via, phase });
	if (!interactive) {
		save();
		app.exit(4);
	}
}
// sway's Ctrl+Shift+Escape binding (tools/run.sh) writes the marker; Electron's main process
// does not run Node signal handlers, so the probe watches for the file instead.
const abortMarker = path.join(outDir, "aborted");
setInterval(() => {
	if (!stopRequested && fs.existsSync(abortMarker))
		requestStop(fs.readFileSync(abortMarker, "utf8").trim() || "marker");
}, 250).unref();
const views = {};

function makeView(
	name,
	url,
	bounds,
	{ transparent = false, partition = `spike-${name}` } = {},
) {
	const view = new WebContentsView({
		webPreferences: {
			partition,
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			backgroundThrottling: false,
		},
	});
	view.setBackgroundColor(transparent ? "#00000000" : "#ffffff");
	win.contentView.addChildView(view);
	view.setBounds(bounds);
	const wc = view.webContents;
	wc.on("before-input-event", (event, input) => {
		if (
			input.type === "keyDown" &&
			input.control &&
			input.shift &&
			input.key === "Escape"
		) {
			event.preventDefault();
			requestStop();
		}
	});
	wc.on("console-message", (ev, _level, legacyMessage) => {
		const message =
			typeof ev?.message === "string" ? ev.message : legacyMessage;
		if (typeof message === "string" && message.startsWith("SKY|")) {
			try {
				events.push({ ...JSON.parse(message.slice(3)), phase, at: Date.now() });
			} catch {
				/* ignore malformed */
			}
		}
	});
	wc.on("render-process-gone", (_e, d) => note(`${name} renderer gone`, d));
	wc.loadURL(url).catch((err) =>
		note(`${name} load failed`, { error: String(err) }),
	);
	views[name] = view;
	return view;
}
const js = (name, code) =>
	views[name].webContents.executeJavaScript(code, true).catch((err) => ({
		error: String(err),
	}));
const ready = (name) =>
	waitFor(() => events.some((e) => e.view === name && e.type === "ready"));

// Portrait bands (design 8, ADR-015): fractions of the content height.
function band(top, bottom) {
	const m = Math.round(size.width * 0.02);
	return {
		x: m,
		y: Math.round(size.height * top),
		width: size.width - 2 * m,
		height: Math.round(size.height * (bottom - top)),
	};
}
const centre = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

// --- virtual touch (tools/vtouch.py through FIFOs) -----------------------------------------

const touch = {
	enabled: Boolean(args["touch-cmd"] && args["touch-ack"]),
	async open() {
		if (!this.enabled) return;
		this.writer = await fsp.open(args["touch-cmd"], "w");
		const rl = readline.createInterface({
			input: fs.createReadStream(args["touch-ack"]),
		});
		this.waiting = [];
		rl.on("line", (l) => this.waiting.shift()?.(JSON.parse(l)));
	},
	norm(p) {
		return [p.x / full.width, p.y / full.height];
	},
	async play(frames) {
		if (!this.enabled) return null;
		const done = new Promise((r) => this.waiting.push(r));
		await this.writer.write(JSON.stringify({ frames }) + "\n");
		return done;
	},
	tap(p, hold = 80) {
		return this.play([
			{ delay: 0, contacts: { 0: this.norm(p) } },
			{ delay: hold, contacts: {} },
		]);
	},
	async close() {
		if (!this.enabled) return;
		await this.writer.write('{"quit":true}\n');
		await sleep(200);
	},
};

// --- screenshots (grim on the compositor's screencopy) ---------------------------------------

async function screenshot(name) {
	const file = path.join(outDir, `${name}.ppm`);
	await new Promise((resolve, reject) =>
		execFile("grim", ["-t", "ppm", file], (err) =>
			err ? reject(err) : resolve(),
		),
	);
	const buf = fs.readFileSync(file);
	// P6 header: "P6\n<w> <h>\n255\n"
	const header = buf.subarray(0, 64).toString("latin1");
	const m = /^P6\s+(\d+)\s+(\d+)\s+(\d+)\s/.exec(header);
	const [, w, h] = m.map(Number);
	const offset = m[0].length;
	const scale = w / full.width;
	// Keep a small PNG as evidence and drop the raw frame.
	execFile("ffmpeg", [
		"-loglevel",
		"error",
		"-y",
		"-i",
		file,
		"-vf",
		"scale=540:-1",
		path.join(outDir, `${name}.png`),
	]).on("exit", () => fs.rmSync(file, { force: true }));
	return {
		pixel(p) {
			// Average a 5x5 patch around a DIP point.
			const cx = Math.round(p.x * scale);
			const cy = Math.round(p.y * scale);
			const sum = [0, 0, 0];
			let n = 0;
			for (let dy = -2; dy <= 2; dy++)
				for (let dx = -2; dx <= 2; dx++) {
					const x = Math.min(w - 1, Math.max(0, cx + dx));
					const y = Math.min(h - 1, Math.max(0, cy + dy));
					const i = offset + (y * w + x) * 3;
					sum[0] += buf[i];
					sum[1] += buf[i + 1];
					sum[2] += buf[i + 2];
					n++;
				}
			return sum.map((v) => Math.round(v / n));
		},
		size: [w, h],
	};
}
const near = (a, b, tol = 40) => a.every((v, i) => Math.abs(v - b[i]) <= tol);

// --- event helpers --------------------------------------------------------------------------

const inPhase = (p, filter = {}) =>
	events.filter(
		(e) =>
			e.phase === p && Object.entries(filter).every(([k, v]) => e[k] === v),
	);
const count = (p, view, type) => inPhase(p, { view, type }).length;

// --- S1: two people touching and typing at once ---------------------------------------------

const BG = { A: "#f6d7d7", B: "#d7f6d9", C: "#d7e0f6", N: "#0000ff" };

async function s1() {
	const bA = band(0.06, 0.36); // adult zone (upper band)
	const bC = band(0.38, 0.6); // third person, middle band
	const bB = band(0.62, 0.94); // shared zone (lower band, children's reach)
	for (const [n, b] of [
		["A", bA],
		["B", bB],
		["C", bC],
	])
		makeView(n, pageUrl("input.html", { name: n, bg: BG[n] }), b);
	for (const n of ["A", "B", "C"]) await ready(n);
	await sleep(1500);
	if (!touch.enabled) {
		note("touch phases skipped", { reason: "no virtual touch device" });
	} else {
		const [pa, pb, pc] = [bA, bB, bC].map((b) => touch.norm(centre(b)));
		const wiggle = (p, i) => [
			p[0] + Math.sin(i / 2) * 0.01,
			p[1] + Math.cos(i / 2) * 0.005,
		];

		phase = "s1-two-fingers";
		const frames = [
			{ delay: 0, contacts: { 0: pa } },
			{ delay: 20, contacts: { 0: pa, 1: pb } },
		];
		for (let i = 0; i < 15; i++)
			frames.push({
				delay: 20,
				contacts: { 0: wiggle(pa, i), 1: wiggle(pb, i) },
			});
		frames.push({ delay: 20, contacts: {} });
		await touch.play(frames);
		await sleep(800);
		for (const v of ["A", "B"])
			check(
				`S1 two fingers: ${v} gets its own touch`,
				count(phase, v, "pointerdown") === 1 &&
					count(phase, v, "pointerup") === 1 &&
					count(phase, v, "pointercancel") === 0,
				{
					down: count(phase, v, "pointerdown"),
					up: count(phase, v, "pointerup"),
					cancel: count(phase, v, "pointercancel"),
				},
			);

		phase = "s1-hold-and-tap";
		const hold = [{ delay: 0, contacts: { 0: pa } }];
		const tapSeq = (slot, p) => [
			{ delay: 120, contacts: { 0: wiggle(pa, hold.length), [slot]: p } },
			{ delay: 80, contacts: { 0: wiggle(pa, hold.length + 1) } },
		];
		for (let i = 0; i < 3; i++) hold.push(...tapSeq(1, pb));
		for (let i = 0; i < 2; i++) hold.push(...tapSeq(2, pc));
		hold.push({ delay: 300, contacts: {} });
		await touch.play(hold);
		await sleep(800);
		const expect = { A: 1, B: 3, C: 2 };
		for (const [v, n] of Object.entries(expect))
			check(
				`S1 hold on A while others tap: ${v} gets ${n} touch(es)`,
				count(phase, v, "pointerdown") === n &&
					count(phase, v, "pointercancel") === 0,
				{
					down: count(phase, v, "pointerdown"),
					up: count(phase, v, "pointerup"),
					cancel: count(phase, v, "pointercancel"),
				},
			);

		phase = "s1-three-drags";
		const drag = [{ delay: 0, contacts: { 0: pa, 1: pb, 2: pc } }];
		for (let i = 0; i < 40; i++)
			drag.push({
				delay: 16,
				contacts: { 0: wiggle(pa, i), 1: wiggle(pb, i), 2: wiggle(pc, i) },
			});
		drag.push({ delay: 16, contacts: {} });
		await touch.play(drag);
		await sleep(800);
		const moves = {};
		for (const v of ["A", "B", "C"])
			moves[v] = (await js(v, "probe.state()")).moves;
		// Chromium delivers at most one pointermove per display frame, so the floor scales with
		// the frame rate: half the frames the 40 x 16 ms drag spans (19 at 60 Hz, 9 at 30 Hz).
		// Electron reports 60 Hz under sway even when the output runs at 30, so measure frames.
		const hz = await js(
			"C",
			`new Promise((done) => {
				let n = 0;
				const t0 = performance.now();
				const f = () => (performance.now() - t0 < 1000 ? (n++, requestAnimationFrame(f)) : done(n));
				requestAnimationFrame(f);
			})`,
		);
		const minMoves = Math.floor((40 * 16 * hz) / 1000 / 2);
		for (const v of ["A", "B", "C"])
			check(
				`S1 three simultaneous drags: ${v} tracks its finger`,
				count(phase, v, "pointerdown") === 1 &&
					count(phase, v, "pointercancel") === 0 &&
					moves[v] >= minMoves,
				{
					down: count(phase, v, "pointerdown"),
					cancel: count(phase, v, "pointercancel"),
					moves: moves[v],
					minMoves,
					hz,
				},
			);
	}

	// Typing: text is injected from the main process into each view's webContents (design 4.2),
	// interleaved character by character while people touch other views.
	const strings = {
		A: "Adults typing a shopping list: milk, eggs, bread.",
		B: "Kids typing here 12345 at the same time!",
		C: "Third person adds: pick up parcel",
	};
	for (const method of ["insertText", "sendInputEvent"]) {
		for (const who of [
			["A", "B"],
			["A", "B", "C"],
		]) {
			phase = `s1-typing-${method}-${who.join("")}`;
			for (const v of ["A", "B", "C"]) await js(v, "probe.clear()");
			// Each person taps their own field first, as they would on the panel.
			for (const v of who)
				if (touch.enabled) await touch.tap(centre(views[v].getBounds()));
				else await js(v, "probe.focusText()");
			await sleep(300);
			const longest = Math.max(...who.map((v) => strings[v].length));
			for (let i = 0; i < longest; i++) {
				for (const v of who) {
					const ch = strings[v][i];
					if (ch === undefined) continue;
					const wc = views[v].webContents;
					if (method === "insertText") await wc.insertText(ch);
					else wc.sendInputEvent({ type: "char", keyCode: ch });
				}
				// Midway, someone else touches a different view: it must not steal the text.
				if (touch.enabled && i === 10) {
					const other = ["A", "B", "C"].find((v) => !who.includes(v)) ?? who[0];
					touch.tap(centre(views[other].getBounds()), 60);
				}
				await sleep(15);
			}
			await sleep(500);
			for (const v of who) {
				const st = await js(v, "probe.state()");
				check(
					`S1 typing (${method}, ${who.length} people): ${v} text intact`,
					st.value === strings[v],
					{
						expected: strings[v],
						got: st.value,
						active: st.active,
						hasFocus: st.hasFocus,
					},
				);
			}
		}
	}
	results.measurements.focusEvents = events.filter((e) =>
		["textfocus", "textblur", "windowfocus", "windowblur"].includes(e.type),
	).length;
	results.measurements.contactSize = events
		.filter((e) => e.type === "pointerdown" && e.kind === "touch")
		.slice(0, 3)
		.map((e) => ({
			w: e.w,
			h: e.h,
			note: "synthetic device: TOUCH_MAJOR=30 units",
		}));
}

// --- S2: overlay layering -------------------------------------------------------------------

async function s2() {
	const bA = band(0.06, 0.36);
	const bV = band(0.38, 0.6);
	const bB = band(0.62, 0.94);
	makeView("A", pageUrl("input.html", { name: "A", bg: BG.A }), bA);
	makeView("V", pageUrl("video.html", { name: "V", src: mediaUrl() }), bV);
	makeView("B", pageUrl("input.html", { name: "B", bg: BG.B }), bB);
	const full = { x: 0, y: 0, width: size.width, height: size.height };
	const overlay = makeView("overlay", pageUrl("overlay.html"), full, {
		transparent: true,
	});
	for (const n of ["A", "B", "overlay"]) await ready(n);
	await waitFor(() =>
		events.some((e) => e.view === "V" && e.type === "playing"),
	);
	await sleep(1500);
	const rgbA = hex(BG.A);
	const rgbB = hex(BG.B);
	const magenta = [255, 0, 255];
	const toastPoint = { x: bV.x + 30, y: bV.y + 60 }; // clear of the label

	phase = "s2-idle";
	await js("overlay", "probe.mode('idle')");
	await sleep(500);
	let s = await screenshot("s2-idle");
	check(
		"S2 idle transparent overlay leaves views visible",
		near(s.pixel(centre(bA)), rgbA) && near(s.pixel(centre(bB)), rgbB),
		{
			a: s.pixel(centre(bA)),
			b: s.pixel(centre(bB)),
		},
	);
	if (touch.enabled) {
		await touch.tap(centre(bA));
		await sleep(500);
		note("S2 idle full-size overlay: who receives a tap on A", {
			A: count(phase, "A", "pointerdown"),
			overlay: count(phase, "overlay", "pointerdown"),
			meaning:
				"if overlay > 0, a visible transparent overlay swallows input; hide or shrink it when idle",
		});
	}

	phase = "s2-hidden";
	overlay.setVisible(false);
	await sleep(300);
	if (touch.enabled) {
		await touch.tap(centre(bA));
		await sleep(500);
		check(
			"S2 hidden overlay passes touches to the view",
			count(phase, "A", "pointerdown") === 1 &&
				count(phase, "overlay", "pointerdown") === 0,
			{
				A: count(phase, "A", "pointerdown"),
				overlay: count(phase, "overlay", "pointerdown"),
			},
		);
	}

	phase = "s2-toast";
	overlay.setBounds({ x: 0, y: bV.y, width: size.width, height: 120 });
	overlay.setVisible(true);
	await js("overlay", "probe.mode('toast')");
	await sleep(400);
	const toastSamples = [];
	for (let i = 0; i < 5; i++) {
		s = await screenshot(`s2-toast-${i}`);
		toastSamples.push(s.pixel(toastPoint));
		await sleep(400);
	}
	check(
		"S2 toast strip stays above a playing video (5 frames)",
		toastSamples.every((p) => near(p, magenta)),
		{ samples: toastSamples },
	);
	if (touch.enabled) {
		await touch.tap(centre(bB));
		await sleep(500);
		check(
			"S2 touches outside a toast-sized overlay reach the view",
			count(phase, "B", "pointerdown") === 1,
			{
				B: count(phase, "B", "pointerdown"),
				overlay: count(phase, "overlay", "pointerdown"),
			},
		);
	}

	phase = "s2-wipe";
	overlay.setBounds(full);
	await js("overlay", "probe.mode('wipe')");
	await sleep(500);
	s = await screenshot("s2-wipe");
	const wA = s.pixel(centre(bA));
	const wV = s.pixel({ x: bV.x + bV.width / 2, y: bV.y + bV.height - 40 });
	check(
		"S2 wipe cover tints every view, video included",
		wA[1] > wA[0] + 30 && wV[1] > wV[0] + 30,
		{ a: wA, v: wV },
	);
	if (touch.enabled) {
		for (const b of [bA, bV, bB]) await touch.tap(centre(b));
		await sleep(500);
		const reached = ["A", "V", "B"].reduce(
			(n, v) => n + count(phase, v, "pointerdown"),
			0,
		);
		check(
			"S2 wipe mode swallows all touches",
			reached === 0 && count(phase, "overlay", "pointerdown") === 3,
			{
				views: reached,
				overlay: count(phase, "overlay", "pointerdown"),
			},
		);
	}

	phase = "s2-zorder";
	await js("overlay", "probe.mode('toast')");
	overlay.setBounds({ x: 0, y: bV.y, width: size.width, height: 120 });
	const bN = { x: bV.x, y: bV.y - 20, width: bV.width, height: 200 };
	makeView("N", pageUrl("input.html", { name: "N", bg: BG.N }), bN);
	await ready("N");
	await sleep(500);
	s = await screenshot("s2-zorder-new-view");
	const before = s.pixel(toastPoint);
	note("S2 a view added after the overlay", {
		toastPixel: before,
		coveredByNewView: !near(before, magenta),
	});
	win.contentView.addChildView(overlay); // re-adding moves it to the top
	await sleep(400);
	s = await screenshot("s2-zorder-readded");
	check(
		"S2 re-adding the overlay restores it to the top",
		near(s.pixel(toastPoint), magenta),
		{
			toastPixel: s.pixel(toastPoint),
		},
	);
}

// --- S3: fullscreen inside a web widget -----------------------------------------------------

const YOUTUBE = "https://www.youtube.com/watch?v=aqz-KE-bpKQ"; // Blender's "Big Buck Bunny"

async function dismissConsent(name) {
	// YouTube shows its UK/EU cookie choice as a redirect to consent.youtube.com or as a modal on
	// the page itself; either way, choose "Reject all".
	const clicked = await js(
		name,
		`(() => { const b = [...document.querySelectorAll('button, tp-yt-paper-button, a')].find(b => /reject all/i.test((b.textContent ?? '') + ' ' + (b.ariaLabel ?? ''))); b?.click(); return !!b; })()`,
	);
	if (clicked === true) await sleep(4000);
	return clicked === true;
}

async function s3() {
	const targets = {
		video: {
			bounds: band(0.06, 0.36),
			url: pageUrl("video.html", { name: "video", src: mediaUrl() }),
			enter: "probe.fullscreen()",
		},
		excalidraw: {
			bounds: band(0.38, 0.6),
			url: "https://excalidraw.com/",
			enter: "document.documentElement.requestFullscreen().then(() => true)",
		},
		youtube: {
			bounds: band(0.62, 0.94),
			url: YOUTUBE,
			enter: `(async () => { const b = document.querySelector('.ytp-fullscreen-button'); if (b) { b.click(); return 'button'; } await document.querySelector('#movie_player')?.requestFullscreen(); return 'element'; })()`,
		},
	};
	for (const [n, t] of Object.entries(targets)) makeView(n, t.url, t.bounds);
	await sleep(8000);
	results.measurements.youtubeConsentDismissed =
		await dismissConsent("youtube");
	await waitFor(
		async () =>
			(await js("youtube", "!!document.querySelector('video')")) === true,
		20000,
	);
	await js("youtube", "document.querySelector('video')?.play()");
	await sleep(3000);

	for (const intercept of [false, true]) {
		for (const [n, t] of Object.entries(targets)) {
			phase = `s3-${n}-${intercept ? "intercept" : "raw"}`;
			const view = views[n];
			const wc = view.webContents;
			const fired = [];
			const onEnter = () => {
				fired.push("enter-html-full-screen");
				if (intercept) view.setBounds(t.bounds);
			};
			wc.on("enter-html-full-screen", onEnter);
			const onWinFull = () => fired.push("window-enter-full-screen");
			win.on("enter-full-screen", onWinFull);
			const before = await screenshot(`${phase}-before`);
			// Fullscreen that escaped the widget would paint over the window's gutters beside and
			// between the other bands, which are static (unlike the other views' content).
			const gutters = Object.entries(targets)
				.filter(([o]) => o !== n)
				.flatMap(([, ot]) => [
					{ x: 4, y: ot.bounds.y + ot.bounds.height / 2 },
					{ x: size.width - 4, y: ot.bounds.y + ot.bounds.height / 2 },
					{ x: size.width / 2, y: ot.bounds.y - 8 },
				])
				.map((p) => ({ p, px: before.pixel(p) }));
			const how = await js(n, t.enter);
			await sleep(1500);
			const inside = await js(
				n,
				`({ fs: !!document.fullscreenElement, el: document.fullscreenElement?.tagName ?? null, iw: innerWidth, ih: innerHeight, sw: screen.width, sh: screen.height })`,
			);
			const vb = view.getBounds();
			const after = await screenshot(`${phase}-during`);
			const othersVisible = gutters.every(({ p, px }) =>
				near(after.pixel(p), px, 12),
			);
			const sameBounds =
				vb.x === t.bounds.x &&
				vb.y === t.bounds.y &&
				vb.width === t.bounds.width &&
				vb.height === t.bounds.height;
			const fillsView =
				Math.abs(inside.iw - t.bounds.width) <= 1 &&
				Math.abs(inside.ih - t.bounds.height) <= 1;
			check(
				`S3 ${n} fullscreen stays in the widget (${intercept ? "with intercept" : "no intercept"})`,
				Boolean(inside.fs) && sameBounds && fillsView && othersVisible,
				{
					how,
					inside,
					viewBounds: vb,
					widgetBounds: t.bounds,
					windowFullScreen: win.isFullScreen(),
					othersVisible,
					fired,
				},
			);
			await js(
				n,
				"document.fullscreenElement ? document.exitFullscreen().then(() => true) : false",
			);
			await sleep(1000);
			view.setBounds(t.bounds);
			wc.off("enter-html-full-screen", onEnter);
			win.off("enter-full-screen", onWinFull);
		}
	}
}

// --- S5: resource budget ----------------------------------------------------------------------

function mediaUrl() {
	const file = path.join(
		args.media ?? "",
		`${args.video ?? "h264-1080"}.${(args.video ?? "").startsWith("vp9") ? "webm" : "mp4"}`,
	);
	return pathToFileURL(file).href;
}
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

function readPss(pid) {
	try {
		const t = fs.readFileSync(`/proc/${pid}/smaps_rollup`, "utf8");
		return Number(/^Pss:\s+(\d+)/m.exec(t)?.[1] ?? NaN);
	} catch {
		return NaN;
	}
}
function cpuTotals() {
	const f = fs
		.readFileSync("/proc/stat", "utf8")
		.split("\n")[0]
		.trim()
		.split(/\s+/)
		.slice(1)
		.map(Number);
	const idle = f[3] + f[4];
	return { idle, total: f.reduce((a, b) => a + b, 0) };
}
const memAvailable = () =>
	Number(
		/MemAvailable:\s+(\d+)/.exec(fs.readFileSync("/proc/meminfo", "utf8"))[1],
	);

async function s5() {
	const seconds = Number(args.seconds ?? 60);
	const plugins = Number(args.plugins ?? 6);
	const memBefore = memAvailable();
	// The hub renderer stand-in, three web widgets and one playing video, in portrait bands.
	makeView("ui", pageUrl("busy.html", { name: "ui" }), {
		x: 0,
		y: 0,
		width: size.width,
		height: Math.round(size.height * 0.05),
	});
	const web =
		args.offline === "1"
			? [
					pageUrl("busy.html", { name: "w1" }),
					pageUrl("busy.html", { name: "w2" }),
					pageUrl("busy.html", { name: "w3" }),
				]
			: [
					pageUrl("busy.html", { name: "w1" }),
					"https://excalidraw.com/",
					"https://www.youtube.com/",
				];
	makeView("w1", web[0], band(0.06, 0.3));
	makeView("w2", web[1], band(0.31, 0.52));
	makeView("w3", web[2], band(0.53, 0.72));
	const video = makeView(
		"video",
		pageUrl("video.html", { name: "video", src: mediaUrl() }),
		band(0.73, 0.97),
	);

	const decoder = {};
	try {
		video.webContents.debugger.attach("1.3");
		video.webContents.debugger.on("message", (_e, method, params) => {
			if (method === "Media.playerPropertiesChanged")
				for (const p of params.properties) decoder[p.name] = p.value;
		});
		await video.webContents.debugger.sendCommand("Media.enable");
	} catch (err) {
		note("S5 media inspection unavailable", { error: String(err) });
	}

	const children = [];
	for (let i = 0; i < plugins; i++)
		children.push(
			utilityProcess.fork(path.join(__dirname, "plugin-stub.cjs"), [], {
				serviceName: `plugin-${i}`,
			}),
		);

	const playing = await waitFor(
		() => events.some((e) => e.view === "video" && e.type === "playing"),
		20000,
	);
	check("S5 test video plays", playing, { video: args.video });
	await sleep(5000); // settle

	const q0 = await js("video", "probe.quality()");
	const f0 = {};
	for (const n of ["ui", "w1"]) f0[n] = await js(n, "probe.frames()");
	const c0 = cpuTotals();
	const samples = [];
	const t0 = Date.now();
	while (Date.now() - t0 < seconds * 1000) {
		await sleep(2000);
		samples.push(
			app
				.getAppMetrics()
				.filter((m) => m.pid !== bannerPid)
				.map((m) => ({
					pid: m.pid,
					type: m.type,
					name: m.name ?? m.serviceName ?? "",
					cpu: m.cpu.percentCPUUsage,
					wss: m.memory.workingSetSize,
					pss: readPss(m.pid),
				})),
		);
	}
	const elapsed = (Date.now() - t0) / 1000;
	const c1 = cpuTotals();
	const q1 = await js("video", "probe.quality()");
	const fps = {};
	for (const n of ["ui", "w1"])
		fps[n] = Math.round(((await js(n, "probe.frames()")) - f0[n]) / elapsed);

	// Per process: mean CPU and the last memory sample.
	const last = samples.at(-1);
	const perProcess = last.map((p) => {
		const series = samples
			.map((s) => s.find((x) => x.pid === p.pid))
			.filter(Boolean);
		return {
			...p,
			cpu:
				Math.round(
					(series.reduce((a, x) => a + x.cpu, 0) / series.length) * 10,
				) / 10,
			wssMB: Math.round(p.wss / 1024),
			pssMB: Math.round(p.pss / 1024),
		};
	});
	const byType = {};
	for (const p of perProcess) {
		const k =
			p.type === "Utility"
				? `Utility (${p.name.startsWith("plugin-") ? "plugin" : p.name})`
				: p.type;
		byType[k] ??= { count: 0, cpu: 0, pssMB: 0, wssMB: 0 };
		byType[k].count++;
		byType[k].cpu = Math.round((byType[k].cpu + p.cpu) * 10) / 10;
		byType[k].pssMB += p.pssMB;
		byType[k].wssMB += p.wssMB;
	}
	const frames = q1.total - q0.total;
	const dropped = q1.dropped - q0.dropped;
	results.measurements = {
		seconds: Math.round(elapsed),
		display: {
			dips: size,
			scaleFactor: displays.getPrimaryDisplay().scaleFactor,
		},
		video: {
			file: args.video,
			resolution: `${q1.w}x${q1.h}`,
			frames,
			dropped,
			droppedPct: frames ? Math.round((dropped / frames) * 1000) / 10 : null,
			fps: Math.round((frames / elapsed) * 10) / 10,
			decoder: decoder.kVideoDecoderName ?? null,
			platformDecoder: decoder.kIsPlatformVideoDecoder ?? null,
		},
		rafFps: fps,
		systemCpuPct:
			Math.round((1 - (c1.idle - c0.idle) / (c1.total - c0.total)) * 1000) / 10,
		memAvailableDropMB: Math.round((memBefore - memAvailable()) / 1024),
		totalPssMB: perProcess.reduce((a, p) => a + (p.pssMB || 0), 0),
		byType,
		perProcess,
		gpu: await app.getGPUInfo("basic").catch(() => null),
		gpuFeatures: app.getGPUFeatureStatus(),
	};
	for (const c of children) c.kill();
}

// --- S6 touch and pen (interactive) ---------------------------------------------------------

// One full-window page with corner targets and a live readout. A person at the panel taps the
// corners, draws with the pen and eraser, presses with a palm and wipes with a cloth, then taps
// Done (or --seconds runs out). Every pointer event goes to events.json.
async function s6() {
	// --url=<page> loads that page instead (for example Excalidraw) for a visual pen check; it
	// logs no events and runs until --seconds ends or the run is stopped.
	interactive = true;
	if (args.url) {
		makeView("s6", args.url, { x: 0, y: 0, ...size }).webContents.focus();
		log(`s6: showing ${args.url} for up to ${args.seconds ?? 600}s`);
		await waitFor(() => stopRequested, Number(args.seconds ?? 600) * 1000, 250);
		return;
	}
	makeView("s6", pageUrl("touch.html"), {
		x: 0,
		y: 0,
		...size,
	}).webContents.focus();
	await ready("s6");
	phase = "interactive";
	const seconds = Number(args.seconds ?? 600);
	log(`s6: interactive for up to ${seconds}s; tap Done on the panel to finish`);
	await waitFor(
		() =>
			stopRequested || events.some((e) => e.view === "s6" && e.type === "done"),
		seconds * 1000,
		250,
	);
	await screenshot("s6-final");
	const downs = events.filter((e) => e.type === "pointerdown");
	const byKind = {};
	for (const e of downs) {
		const k = (byKind[e.kind] ??= {
			downs: 0,
			sizes: {},
			buttons: {},
			pressures: {},
		});
		k.downs++;
		k.sizes[`${e.w}x${e.h}`] = (k.sizes[`${e.w}x${e.h}`] ?? 0) + 1;
		k.buttons[`${e.button}/${e.buttons}`] =
			(k.buttons[`${e.button}/${e.buttons}`] ?? 0) + 1;
		k.pressures[e.pressure] = (k.pressures[e.pressure] ?? 0) + 1;
	}
	results.measurements = {
		window: size,
		corners: downs
			.filter((e) => e.corner)
			.map((e) => ({ corner: e.corner, x: e.x, y: e.y, kind: e.kind })),
		byKind,
	};
	const hit = new Set(downs.map((e) => e.corner).filter(Boolean));
	check("all four corner targets hit", hit.size === 4, { hit: [...hit] });
}

// --- instructions for the person at the panel ----------------------------------------------

// Every run that takes over the screen says what is happening and what to do: a full-screen
// card for --intro seconds (default 6) before the run, then a banner strip at the bottom of the
// window for the rest of it. Test views are laid out above the banner, never under it.
// --instructions= replaces the default text ("\n" starts a new line); --step= (for example
// "2 of 3") is added to the title for batches.
// The banner grows with the instruction text: a title line plus one line per "\n", at the
// banner's 44 px font (about 56 px a line), and never below 200 DIPs.
function bannerHeight() {
	const { text } = instructions();
	const lines = 1 + text.split("\n").length;
	return Math.max(200, 56 * lines + 48);
}
let BANNER_HEIGHT = 200;
let bannerPid = null;
function instructions() {
	const secs = Number(args.seconds ?? 60);
	const dont = "Please don't touch the screen.";
	const byspike = {
		s1: [
			"Automated touch and typing test (S1)",
			`${dont} It types and taps by itself.`,
			90,
		],
		s2: ["Automated overlay test (S2)", dont, 60],
		s3: ["Automated fullscreen test (S3): YouTube and Excalidraw", dont, 120],
		s5: [
			`Automated performance test (S5), video ${args.video ?? "h264-1080"}`,
			dont,
			secs + 30,
		],
		s4:
			args.phase === "check"
				? [
						"YouTube sign-in check (S4)",
						`${dont} Checking that the three accounts are still signed in.`,
						30,
					]
				: [
						"YouTube sign-in (S4)",
						"Sign in to a different Google account in each of the three panels (top, middle, bottom).\nWhen all three show YouTube signed in, press Ctrl+Shift+Escape.",
						0,
					],
		s6: args.url
			? [
					"Pen check (S6)",
					"Draw with the pen tip, erase with the other end, then press Ctrl+Shift+Escape.",
					secs,
				]
			: [
					"Touch and pen test (S6)",
					"Follow the steps in the chat, then tap Done.",
					0,
				],
	};
	const [title, text, approx] = byspike[spike];
	return {
		title: args.step ? `${title} — run ${args.step}` : title,
		text: args.instructions ? args.instructions.replaceAll("\\n", "\n") : text,
		approx,
	};
}
async function showInstructions() {
	const { title, text, approx } = instructions();
	const introSecs = Number(args.intro ?? 6);
	if (introSecs > 0) {
		const intro = makeView(
			"intro",
			pageUrl("banner.html", {
				mode: "intro",
				title,
				text,
				seconds: introSecs,
			}),
			{ x: 0, y: 0, ...full },
		);
		intro.webContents.focus();
		log(`intro: ${title} (${introSecs}s)`);
		await sleep(introSecs * 1000);
		win.contentView.removeChildView(intro);
		intro.webContents.close();
		delete views.intro;
	}
	const banner = makeView(
		"banner",
		pageUrl("banner.html", { mode: "banner", title, text, seconds: approx }),
		{
			x: 0,
			y: full.height - BANNER_HEIGHT,
			width: full.width,
			height: BANNER_HEIGHT,
		},
	);
	banner.webContents.focus();
	bannerPid = banner.webContents.getOSProcessId();
	banner.webContents.once("did-finish-load", () => {
		bannerPid = banner.webContents.getOSProcessId();
	});
}

// --- S4: YouTube sign-in in three persistent partitions --------------------------------------

// --phase=signin (interactive): three stacked views, each in its own persistent partition, open
// Google's sign-in with YouTube as the destination. The person at the panel signs in to a
// different account in each, then presses Ctrl+Shift+Escape. --phase=check (scripted, a fresh
// process): the same partitions load YouTube, and the probe checks they are still signed in.
// --ua=chrome removes the Electron and app tokens from the user agent (the fallback to try if
// Google blocks the embedded browser). The probe records only cookie presence, page hosts and
// paths, and whether Google's "browser may not be secure" refusal appeared: never cookie values,
// form contents or page text.
const S4_ACCOUNTS = ["acct1", "acct2", "acct3"];
const S4_SIGNIN =
	"https://accounts.google.com/ServiceLogin?service=youtube&continue=" +
	encodeURIComponent(
		"https://www.youtube.com/signin?action_handle_signin=true&next=%2F",
	);
const S4_AUTH_COOKIES = ["SID", "__Secure-3PSID", "LOGIN_INFO"];
async function s4State(name) {
	const view = views[name];
	const url = new URL(view.webContents.getURL() || "about:blank");
	const page = await js(
		name,
		`(() => {
			const t = document.body?.innerText ?? "";
			return {
				blocked: /browser or app may not be secure|couldn.t sign you in/i.test(t),
				avatar: !!document.querySelector("#avatar-btn, button#avatar-btn, ytd-topbar-menu-button-renderer #avatar-btn"),
				signInButton: !!document.querySelector('a[href*="ServiceLogin"], ytd-button-renderer a[href*="accounts.google.com"]'),
			};
		})()`,
	);
	const cookies = {};
	const ses = view.webContents.session;
	for (const n of S4_AUTH_COOKIES)
		cookies[n] = (await ses.cookies.get({ name: n })).length > 0;
	return { page: url.host + url.pathname, ...page, cookies };
}
async function s4() {
	const phase4 = args.phase ?? "signin";
	const ua =
		args.ua === "chrome"
			? session.defaultSession
					.getUserAgent()
					.replace(/\s(Electron|skyhold-probe-m0-spikes)\/\S+/g, "")
			: null;
	const bands = [band(0.02, 0.33), band(0.34, 0.65), band(0.66, 0.97)];
	S4_ACCOUNTS.forEach((acct, i) => {
		const partition = `persist:s4-${acct}`;
		if (ua) session.fromPartition(partition).setUserAgent(ua);
		makeView(
			acct,
			phase4 === "check" ? "https://www.youtube.com/" : S4_SIGNIN,
			bands[i],
			{ partition },
		);
	});
	results.measurements.userAgent = ua
		? "chrome (Electron token removed)"
		: "electron default";
	if (phase4 === "signin") {
		interactive = true;
		phase = "s4-signin";
		const seconds = Number(args.seconds ?? 1800);
		log(
			`s4: sign in to one account per view; Ctrl+Shift+Escape when done (max ${seconds}s)`,
		);
		const seen = {};
		const end = Date.now() + seconds * 1000;
		while (!stopRequested && Date.now() < end) {
			await sleep(2000);
			for (const acct of S4_ACCOUNTS) {
				const st = await s4State(acct);
				if (st.blocked && !seen[acct]?.blocked)
					note(`S4 ${acct}: Google refused sign-in`, { page: st.page });
				seen[acct] = { ...st, blocked: st.blocked || !!seen[acct]?.blocked };
			}
		}
		await screenshot("s4-signin-final");
		results.measurements.signin = seen;
		for (const acct of S4_ACCOUNTS)
			check(
				`S4 ${acct}: signed in (auth cookies present)`,
				Object.values(seen[acct]?.cookies ?? {}).every(Boolean),
				seen[acct],
			);
	} else {
		phase = "s4-check";
		await sleep(Number(args.settle ?? 15) * 1000);
		await screenshot("s4-check");
		const state = {};
		for (const acct of S4_ACCOUNTS) state[acct] = await s4State(acct);
		results.measurements.check = state;
		for (const acct of S4_ACCOUNTS)
			check(
				`S4 ${acct}: still signed in after restart`,
				Object.values(state[acct].cookies).every(Boolean) &&
					!state[acct].signInButton,
				state[acct],
			);
	}
}

// --- main -----------------------------------------------------------------------------------

app.whenReady().then(async () => {
	const runners = { s1, s2, s3, s4, s5, s6 };
	if (!runners[spike]) {
		console.error(`Unknown --spike=${spike}; use s1, s2, s3, s4, s5 or s6`);
		app.exit(2);
		return;
	}
	win = new BaseWindow({
		fullscreen: true,
		frame: false,
		backgroundColor: "#202020",
	});
	// The compositor sizes the fullscreen window to the output a second or more after creation;
	// before that it reports Electron's default 800x600.
	const display = displays.getPrimaryDisplay().bounds;
	const sized = await waitFor(() => {
		const b = win.getContentBounds();
		return b.width === display.width && b.height === display.height;
	}, 10000);
	if (!sized)
		note("window did not reach display size", {
			display,
			window: win.getContentBounds(),
		});
	const content = win.getContentBounds();
	full = { width: content.width, height: content.height };
	BANNER_HEIGHT = bannerHeight();
	size = { width: full.width, height: full.height - BANNER_HEIGHT };
	results.window = {
		...full,
		testArea: size,
		scaleFactor: displays.getPrimaryDisplay().scaleFactor,
	};
	log(
		`spike ${spike}: window ${full.width}x${full.height} DIPs (test area ${size.width}x${size.height}), scale ${results.window.scaleFactor}`,
	);
	const watchdog = setTimeout(
		() => {
			note("watchdog", { reason: "probe timed out" });
			save();
			app.exit(3);
		},
		Number(args.timeout ?? Math.max(600, Number(args.seconds ?? 0) + 120)) *
			1000,
	);
	try {
		await showInstructions();
		await touch.open();
		await runners[spike]();
	} catch (err) {
		check("probe completed without error", false, {
			error: String(err?.stack ?? err),
		});
	} finally {
		clearTimeout(watchdog);
		await touch.close().catch(() => {});
		save();
		log(`results: ${path.join(outDir, "results.json")}`);
		await sleep(500);
		app.exit(0);
	}
});
