import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	checkKioskPatch,
	KioskInvalid,
	parseKioskEnv,
	renderKioskEnv,
	scanDrm,
} from "../src/kiosk";
import { createHelper, type Runner } from "../src/operations";
import type {
	DrmCard,
	KioskOutcome,
	KioskStatus,
	KioskTrial,
} from "../src/protocol";

let root: string;
let calls: string[][];
let clock: number;
let timers: Array<{ fn: () => void; at: number; done: boolean }>;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "sky-kiosk-"));
	calls = [];
	clock = 1_000_000;
	timers = [];
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A laptop: card0 is a render-only GPU, card1 drives the laptop panel and an HDMI TV. */
function sysfs() {
	const drm = join(root, "drm");
	if (existsSync(drm)) return drm;
	const dev = (card: string, driver: string, bootVga: string) => {
		mkdirSync(join(drm, card, "device"), { recursive: true });
		mkdirSync(join(root, "drivers", driver), { recursive: true });
		symlinkSync(
			join(root, "drivers", driver),
			join(drm, card, "device", "driver"),
		);
		writeFileSync(join(drm, card, "device", "boot_vga"), bootVga);
	};
	const connector = (name: string, status: string, modes: string[]) => {
		mkdirSync(join(drm, name), { recursive: true });
		writeFileSync(join(drm, name, "status"), `${status}\n`);
		writeFileSync(
			join(drm, name, "modes"),
			modes.map((m) => `${m}\n`).join(""),
		);
	};
	dev("card0", "nouveau", "0");
	dev("card1", "i915", "1");
	connector("card1-eDP-1", "connected", ["1920x1080"]);
	connector("card1-HDMI-A-1", "connected", [
		"3840x2160",
		"1920x1080",
		"1920x1080",
	]);
	connector("card1-DP-1", "disconnected", []);
	mkdirSync(join(drm, "renderD128"));
	return drm;
}

const ENV = `# Skyhold kiosk host settings
# Rotation of that output.
# SKYHOLD_TRANSFORM=normal

# Mode.
# SKYHOLD_MODE=3840x2160@30Hz
SKYHOLD_OUTPUT=HDMI-A-1
SKYHOLD_TRANSFORM=normal
SKYHOLD_EXIT_KEY=ctrl+shift+Escape
WLR_DRM_DEVICES=/dev/dri/card1
SKYHOLD_COMMAND=/opt/skyhold/skyhold
`;

describe("kiosk.env", () => {
	it("reads the values it knows, quoted or not, a later line winning", () => {
		expect(
			parseKioskEnv(
				'SKYHOLD_SCALE=1\n# SKYHOLD_MODE=1x1\nSKYHOLD_TOUCH_CALIBRATION="1 0 0 0 1 0"\nSKYHOLD_SCALE=2\nOTHER=x\n',
			),
		).toEqual({
			SKYHOLD_SCALE: "2",
			SKYHOLD_TOUCH_CALIBRATION: "1 0 0 0 1 0",
		});
	});

	it("rewrites only the changed lines, keeping comments, and places a new key by its example", () => {
		const out = renderKioskEnv(ENV, {
			SKYHOLD_TRANSFORM: "90",
			SKYHOLD_MODE: "1920x1080@60Hz",
			SKYHOLD_EXIT_KEY: "",
			WLR_DRM_DEVICES: null,
			SKYHOLD_NOTICE: "Testing rotation",
		});
		expect(out).toBe(`# Skyhold kiosk host settings
# Rotation of that output.
# SKYHOLD_TRANSFORM=normal

# Mode.
# SKYHOLD_MODE=3840x2160@30Hz
SKYHOLD_MODE=1920x1080@60Hz
SKYHOLD_OUTPUT=HDMI-A-1
SKYHOLD_TRANSFORM=90
SKYHOLD_EXIT_KEY=
SKYHOLD_COMMAND=/opt/skyhold/skyhold
SKYHOLD_NOTICE="Testing rotation"
`);
	});

	it("finds GPUs and their connectors, skipping render nodes", async () => {
		const cards = await scanDrm(sysfs());
		expect(cards.map((c) => [c.device, c.driver, c.bootVga])).toEqual([
			["/dev/dri/card0", "nouveau", false],
			["/dev/dri/card1", "i915", true],
		]);
		expect(cards[1]!.connectors).toContainEqual({
			name: "HDMI-A-1",
			connected: true,
			modes: ["3840x2160", "1920x1080"],
		});
	});
});

describe("checking a change", () => {
	let cards: DrmCard[];
	beforeEach(async () => (cards = await scanDrm(sysfs())));
	const current = parseKioskEnv(ENV);
	const problems = (set: unknown) => {
		try {
			checkKioskPatch(set, current, cards);
			return [];
		} catch (e) {
			return (e as KioskInvalid).problems;
		}
	};

	it("accepts the options the GUI offers", () => {
		expect(
			problems({
				SKYHOLD_OUTPUT: "eDP-1",
				SKYHOLD_TRANSFORM: "270",
				SKYHOLD_MODE: "1920x1080@59.94Hz",
				SKYHOLD_SCALE: "1.25",
				SKYHOLD_TOUCH_CALIBRATION: "1 0 -0.02 0 1 0.015",
				SKYHOLD_EXIT_KEY: "",
				SKYHOLD_SWAY_DEBUG: "1",
				SKYHOLD_NOTICE: "Checking the new mode (ctrl+shift+Escape leaves)",
			}),
		).toEqual([]);
	});

	it("refuses a GPU without outputs, a disconnected or unknown output, and an unoffered mode", () => {
		expect(problems({ WLR_DRM_DEVICES: "/dev/dri/card0" })).toEqual([
			"/dev/dri/card0 has no display outputs",
		]);
		expect(problems({ WLR_DRM_DEVICES: "/etc/passwd" })).toEqual([
			"/etc/passwd is not a GPU on this host",
		]);
		expect(problems({ SKYHOLD_OUTPUT: "DP-1" })).toEqual([
			"DP-1 has no display connected",
		]);
		expect(problems({ SKYHOLD_OUTPUT: "HDMI-A-9" })).toEqual([
			"HDMI-A-9 is not an output of the GPU in use",
		]);
		expect(problems({ SKYHOLD_MODE: "2560x1440" })[0]).toContain(
			"HDMI-A-1 does not offer 2560x1440",
		);
	});

	it("refuses anything that could break out of the file or sway's configuration", () => {
		expect(problems({ SKYHOLD_COMMAND: "/bin/sh" })).toEqual([
			"SKYHOLD_COMMAND cannot be changed here",
		]);
		expect(problems({ SKYHOLD_OUTPUT: "HDMI-A-1; exec x" })).toHaveLength(1);
		expect(problems({ SKYHOLD_EXIT_KEY: "ctrl+x exec reboot" })).toHaveLength(
			1,
		);
		expect(problems({ SKYHOLD_NOTICE: 'a" ; b' })).toHaveLength(1);
		expect(problems({ SKYHOLD_NOTICE: "$(reboot)" })).toHaveLength(1);
		expect(problems({ SKYHOLD_NOTICE: "two\nlines" })).toHaveLength(1);
		expect(problems({ SKYHOLD_TOUCH_CALIBRATION: "1 0 0 0 1" })).toHaveLength(
			1,
		);
		expect(problems({ SKYHOLD_SCALE: "9" })).toHaveLength(1);
		expect(problems({ SKYHOLD_TRANSFORM: "45" })).toHaveLength(1);
		expect(problems({ SKYHOLD_MODE: "" })).toHaveLength(1);
		expect(problems({})).toEqual(["nothing to change"]);
	});
});

describe("trying kiosk settings with an automatic revert", () => {
	const run: Runner = async (command, args) => {
		calls.push([command, ...args]);
		if (command === "journalctl")
			return {
				code: 0,
				stdout:
					"kiosk-session: starting\n[ERROR] sway: Could not set mode 3840x2160@30Hz\n",
				stderr: "",
			};
		return { code: 0, stdout: "", stderr: "" };
	};
	const fire = () => {
		for (const t of timers.filter((x) => !x.done && x.at <= clock)) {
			t.done = true;
			t.fn();
		}
	};
	const advance = async (ms: number) => {
		clock += ms;
		fire();
		// Let the revert's file work finish, then fire the restart it schedules.
		for (let i = 0; i < 10; i++) {
			await new Promise((r) => setTimeout(r, 5));
			fire();
		}
	};
	const helper = () =>
		createHelper({
			run,
			arch: "amd64",
			paths: {
				incoming: join(root, "incoming"),
				store: join(root, "store"),
				publicKey: join(root, "key.pub"),
				kioskEnv: join(root, "kiosk.env"),
				drm: sysfs(),
				satelliteHome: join(root, "satellite"),
				satelliteEnv: join(root, "satellite.env"),
			},
			now: () => clock,
			setTimer: (fn, ms) => {
				const t = { fn, at: clock + ms, done: false };
				timers.push(t);
				return t;
			},
			clearTimer: (h) => {
				(h as { done: boolean }).done = true;
			},
		});
	const envPath = () => join(root, "kiosk.env");
	const restarts = () =>
		calls.filter((c) => c[0] === "systemctl" && c[1] === "restart").length;
	type Ok<T> = { ok: true; result: T };

	it("writes the change, restarts the kiosk, and keeps it when confirmed", async () => {
		writeFileSync(envPath(), ENV);
		const h = helper();
		const r = (await h({
			op: "kiosk.try",
			args: { set: { SKYHOLD_TRANSFORM: "90" } },
		})) as Ok<KioskTrial>;
		expect(r.result.changes).toEqual([
			{ key: "SKYHOLD_TRANSFORM", from: "normal", to: "90" },
		]);
		expect(readFileSync(envPath(), "utf8")).toContain("SKYHOLD_TRANSFORM=90");
		expect(statSync(envPath()).mode & 0o777).toBe(0o644);
		expect(h.busy()).toBe(true);
		expect(existsSync(join(root, "store", "kiosk-trial.open"))).toBe(true);
		await advance(500);
		expect(restarts()).toBe(1);

		const observed = {
			output: "HDMI-A-1",
			found: true,
			active: true,
			mode: "3840x2160@30Hz",
			scale: 1,
			transform: "90",
		};
		await h({ op: "kiosk.report", args: { observed } });
		const status = (await h({ op: "kiosk.read" })) as Ok<KioskStatus>;
		expect(status.result.trial).toMatchObject({
			phase: "waiting",
			deadline: clock + 120_000,
			observed,
		});
		expect(status.result.values.SKYHOLD_TRANSFORM).toBe("90");
		const kept = (await h({ op: "kiosk.confirm" })) as Ok<KioskOutcome>;
		expect(kept.result).toMatchObject({ result: "kept", reason: "confirmed" });
		expect(existsSync(join(root, "store", "kiosk-trial.open"))).toBe(false);
		expect(h.busy()).toBe(false);
		await advance(200_000);
		expect(readFileSync(envPath(), "utf8")).toContain("SKYHOLD_TRANSFORM=90");
		expect(restarts()).toBe(1);
	});

	it("puts the old file back with the kiosk's journal when the hub does not start", async () => {
		writeFileSync(envPath(), ENV);
		const h = helper();
		await h({
			op: "kiosk.try",
			args: { set: { SKYHOLD_MODE: "3840x2160@30Hz" } },
		});
		await advance(90_000);
		expect(readFileSync(envPath(), "utf8")).toBe(ENV);
		await advance(500);
		expect(restarts()).toBe(2);
		const s = (await h({ op: "kiosk.read" })) as Ok<KioskStatus>;
		expect(s.result.trial).toBeNull();
		expect(s.result.last).toMatchObject({
			result: "reverted",
			reason: "not-started",
			changes: [{ key: "SKYHOLD_MODE", from: null, to: "3840x2160@30Hz" }],
			journal: [
				"kiosk-session: starting",
				"[ERROR] sway: Could not set mode 3840x2160@30Hz",
			],
		});
	});

	it("reverts when the hub started but nobody confirmed, naming what it saw", async () => {
		writeFileSync(envPath(), ENV);
		const h = helper();
		await h({ op: "kiosk.try", args: { set: { SKYHOLD_SCALE: "2" } } });
		await advance(10_000);
		await h({
			op: "kiosk.report",
			args: {
				observed: {
					output: "HDMI-A-1",
					found: true,
					active: true,
					mode: "3840x2160@30Hz",
					scale: 2,
					transform: "normal",
				},
			},
		});
		await advance(119_000);
		expect(readFileSync(envPath(), "utf8")).toContain("SKYHOLD_SCALE=2");
		await advance(1_000);
		expect(readFileSync(envPath(), "utf8")).toBe(ENV);
		const s = (await h({ op: "kiosk.read" })) as Ok<KioskStatus>;
		expect(s.result.last).toMatchObject({
			result: "reverted",
			reason: "not-confirmed",
			observed: { scale: 2 },
		});
		expect(s.result.last!.journal).toBeUndefined();
	});

	it("keeps the confirmed file through a second change, and removes a file that did not exist", async () => {
		const h = helper();
		await h({
			op: "kiosk.try",
			args: { set: { SKYHOLD_OUTPUT: "HDMI-A-1" } },
		});
		const second = (await h({
			op: "kiosk.try",
			args: { set: { SKYHOLD_TRANSFORM: "180" } },
		})) as Ok<KioskTrial>;
		expect(second.result.changes.map((c) => c.key)).toEqual([
			"SKYHOLD_OUTPUT",
			"SKYHOLD_TRANSFORM",
		]);
		const r = (await h({ op: "kiosk.revert" })) as Ok<KioskOutcome>;
		expect(r.result).toMatchObject({ result: "reverted", reason: "admin" });
		expect(existsSync(envPath())).toBe(false);
	});

	it("reverts an overdue trial when the helper starts again", async () => {
		writeFileSync(envPath(), ENV);
		await helper()({
			op: "kiosk.try",
			args: { set: { SKYHOLD_TRANSFORM: "90" } },
		});
		timers.length = 0;
		clock += 100_000;
		const h = helper();
		await h.resume();
		await advance(0);
		expect(readFileSync(envPath(), "utf8")).toBe(ENV);
	});

	it("refuses an invalid change without writing, and a report or confirm with no trial", async () => {
		writeFileSync(envPath(), ENV);
		const h = helper();
		expect(
			await h({ op: "kiosk.try", args: { set: { SKYHOLD_OUTPUT: "DP-1" } } }),
		).toMatchObject({ ok: false, code: "invalid-settings" });
		expect(readFileSync(envPath(), "utf8")).toBe(ENV);
		expect(await h({ op: "kiosk.confirm" })).toMatchObject({
			ok: false,
			code: "no-trial",
		});
		expect(
			await h({ op: "kiosk.report", args: { observed: { found: true } } }),
		).toEqual({ ok: true, result: { trial: null } });
		await h({ op: "kiosk.try", args: { set: { SKYHOLD_SCALE: "2" } } });
		expect(
			await h({
				op: "kiosk.report",
				args: { observed: { output: "x; y", found: true, active: true } },
			}),
		).toMatchObject({ ok: false, code: "invalid-args" });
	});
});
