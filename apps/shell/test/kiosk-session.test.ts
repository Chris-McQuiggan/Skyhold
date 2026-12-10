import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The kiosk session script (ADR-027) is POSIX sh for Linux appliance hosts; Windows-native
// development has no sh, so these tests run elsewhere only.
const script = fileURLToPath(
	new URL("../deploy/kiosk-session", import.meta.url),
);
const linuxOnly = process.platform === "win32" ? it.skip : it;

function config(env: Record<string, string> = {}): string[] {
	const out = execFileSync("sh", [script, "--print-config"], {
		env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...env },
		encoding: "utf8",
	});
	return out.split("\n").filter((l) => l && !l.startsWith("#"));
}
const hasSway =
	process.platform !== "win32" &&
	spawnSync("sh", ["-c", "command -v sway"]).status === 0;

describe("kiosk-session (sway kiosk configuration)", () => {
	linuxOnly("locks sway down to one fullscreen app with no bindings", () => {
		const lines = config();
		expect(lines).toContain("for_window [all] fullscreen enable");
		expect(lines).toContain("default_border none");
		expect(lines).toContain("xwayland disable");
		expect(lines).toContain("swaynag_command -");
		expect(lines.some((l) => /^bind(sym|code)\b/.test(l))).toBe(false);
		expect(lines.some((l) => l.startsWith("bar"))).toBe(false);
		expect(lines.at(-1)).toBe(
			`exec /bin/sh -c 'env -u XCURSOR_PATH -u XCURSOR_THEME -u XCURSOR_SIZE /opt/skyhold/skyhold --kiosk --ozone-platform=wayland & echo $! >"$XDG_RUNTIME_DIR/skyhold-shell.pid"; wait $!; swaymsg exit'`,
		);
	});

	linuxOnly(
		"uses only the configured output and maps touch and pen to it",
		() => {
			const lines = config({
				SKYHOLD_OUTPUT: "HDMI-A-1",
				SKYHOLD_TRANSFORM: "90",
				SKYHOLD_MODE: "3840x2160@30Hz",
			});
			expect(lines).toContain("output * disable");
			expect(lines).toContain(
				"output HDMI-A-1 enable transform 90 scale 1 mode 3840x2160@30Hz",
			);
			expect(lines).toContain("input type:touch map_to_output HDMI-A-1");
			expect(lines).toContain("input type:tablet_tool map_to_output HDMI-A-1");
			// The output lines come before the app starts.
			expect(lines.indexOf("output * disable")).toBeLessThan(
				lines.findIndex((l) => l.startsWith("exec ")),
			);
		},
	);

	linuxOnly("leaves outputs and input alone when no output is set", () => {
		const lines = config();
		expect(lines.some((l) => l.startsWith("output "))).toBe(false);
		expect(lines.some((l) => l.includes("map_to_output"))).toBe(false);
	});

	linuxOnly("adds a calibration matrix only when one is set", () => {
		expect(config().some((l) => l.includes("calibration_matrix"))).toBe(false);
		expect(
			config({ SKYHOLD_TOUCH_CALIBRATION: "1 0 0.01 0 1 -0.02" }),
		).toContain("input type:touch calibration_matrix 1 0 0.01 0 1 -0.02");
	});

	linuxOnly("binds only the configured escape hatch key", () => {
		const lines = config({ SKYHOLD_EXIT_KEY: "ctrl+shift+Escape" });
		const bindings = lines.filter((l) => /^bind(sym|code)\b/.test(l));
		expect(bindings).toEqual([
			`bindsym --no-repeat --inhibited ctrl+shift+Escape exec /bin/sh -c 'touch "$XDG_RUNTIME_DIR/skyhold-exit"; kill -TERM $(cat "$XDG_RUNTIME_DIR/skyhold-shell.pid") || swaymsg exit'`,
		]);
		expect(
			config({ SKYHOLD_EXIT_KEY: "" }).some((l) => l.startsWith("bind")),
		).toBe(false);
	});

	// The generated cursor's header and its one image chunk (Xcursor, little endian).
	function readCursor(dir: string) {
		const base = join(dir, "skyhold-cursors", "skyhold-hidden", "cursors");
		if (!existsSync(join(base, "default"))) return null;
		const b = readFileSync(join(base, "default"));
		const pos = b.readUInt32LE(24);
		return {
			magic: b.toString("latin1", 0, 4),
			width: b.readUInt32LE(pos + 16),
			height: b.readUInt32LE(pos + 20),
			pixel: b.readUInt32LE(pos + 36),
			leftPtr: existsSync(join(base, "left_ptr")),
		};
	}

	// A stand-in sway on PATH: it records its configuration and, when told to, leaves the marker
	// the escape hatch binding writes, as if the key had been pressed.
	function runSession(pressKey: boolean, swayStatus = 0, notice?: string) {
		const dir = mkdtempSync(join(tmpdir(), "sky-kiosk-"));
		try {
			const bin = join(dir, "bin");
			mkdirSync(bin);
			const fake = join(bin, "sway");
			writeFileSync(
				fake,
				`#!/bin/sh\ncp "$2" "${dir}/seen.config"\n${pressKey ? `touch "$XDG_RUNTIME_DIR/skyhold-exit"\n` : ""}exit ${swayStatus}\n`,
			);
			chmodSync(fake, 0o755);
			const r = spawnSync("sh", [script], {
				env: {
					PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
					XDG_RUNTIME_DIR: dir,
					SKYHOLD_EXIT_KEY: "ctrl+shift+Escape",
					...(notice ? { SKYHOLD_NOTICE: notice } : {}),
				},
				encoding: "utf8",
			});
			const noticeFile = join(dir, "skyhold-notice.sh");
			return {
				status: r.status,
				markerLeft: existsSync(join(dir, "skyhold-exit")),
				configWritten: existsSync(join(dir, "seen.config")),
				cursor: readCursor(dir),
				...(notice
					? {
							notice: readFileSync(noticeFile, "utf8"),
							config: readFileSync(join(dir, "seen.config"), "utf8"),
							dir,
						}
					: {}),
			};
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}

	linuxOnly("exits 75 after the escape hatch so the unit stays stopped", () => {
		expect(runSession(true)).toMatchObject({
			status: 75,
			markerLeft: false,
			configWritten: true,
		});
	});

	linuxOnly(
		"gives sway an invisible cursor theme, and the shell the system one",
		() => {
			// sway draws its own arrow as a pen comes into range and after it lifts; the
			// theme makes that invisible. The shell keeps normal pointers for a mouse.
			expect(config()).toContain("seat * xcursor_theme skyhold-hidden 24");
			const { cursor } = runSession(false);
			expect(cursor).toEqual({
				magic: "Xcur",
				width: 1,
				height: 1,
				pixel: 0,
				leftPtr: true,
			});
		},
	);

	linuxOnly(
		"on stop, asks the shell to quit before sway goes, and ends cleanly",
		async () => {
			const dir = mkdtempSync(join(tmpdir(), "sky-kiosk-"));
			try {
				const bin = join(dir, "bin");
				mkdirSync(bin);
				const order = join(dir, "order");
				// A stand-in sway that starts a stand-in shell as its exec line does. Each notes
				// when it is asked to stop.
				writeFileSync(
					join(bin, "sway"),
					[
						"#!/bin/sh",
						`sh -c 'trap "echo shell >>${order}; exit 0" TERM; while :; do sleep 0.05; done' &`,
						'echo $! >"$XDG_RUNTIME_DIR/skyhold-shell.pid"',
						`trap 'echo sway >>${order}; exit 0' TERM`,
						"while :; do sleep 0.05; done",
						"",
					].join("\n"),
				);
				chmodSync(join(bin, "sway"), 0o755);
				const child = spawn("sh", [script], {
					env: {
						PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
						XDG_RUNTIME_DIR: dir,
					},
				});
				const exited = new Promise<number | null>((done) =>
					child.on("exit", (code) => done(code)),
				);
				const pid = join(dir, "skyhold-shell.pid");
				for (let i = 0; i < 100 && !existsSync(pid); i++)
					await new Promise((r) => setTimeout(r, 20));
				child.kill("SIGTERM");
				expect(await exited).toBe(0);
				expect(readFileSync(order, "utf8").split("\n").filter(Boolean)).toEqual(
					["shell", "sway"],
				);
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		},
	);

	linuxOnly("passes sway's own exit status through otherwise", () => {
		expect(runSession(false, 0).status).toBe(0);
		expect(runSession(false, 3).status).toBe(3);
	});

	linuxOnly("rejects an escape hatch key that is not a key name", () => {
		const r = spawnSync("sh", [script, "--print-config"], {
			env: { PATH: process.env.PATH ?? "", SKYHOLD_EXIT_KEY: "x; exec rm" },
			encoding: "utf8",
		});
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/SKYHOLD_EXIT_KEY/);
	});

	linuxOnly("shows a notice only when one is set", () => {
		expect(config().some((l) => l.startsWith("bar"))).toBe(false);
		const lines = config({
			SKYHOLD_NOTICE: "Check",
			XDG_RUNTIME_DIR: "/run/user/997",
		});
		expect(lines).toContain("bar {");
		expect(lines).toContain("\tmode overlay");
		expect(lines).toContain("\tworkspace_buttons no");
		// sway splits commands at ";", so the status command must not contain one.
		expect(lines).toContain(
			"\tstatus_command /bin/sh /run/user/997/skyhold-notice.sh",
		);
	});

	linuxOnly("writes the notice script without quotes or $", () => {
		const r = runSession(false, 0, `Check: it's "safe" $HOME`);
		expect(r.notice).toBe(
			'#!/bin/sh\nwhile echo "Check: its safe HOME"; do sleep 30; done\n',
		);
		expect(r.config).toContain(
			`status_command /bin/sh ${r.dir}/skyhold-notice.sh`,
		);
	});

	linuxOnly("rejects a transform sway does not accept", () => {
		const r = spawnSync("sh", [script, "--print-config"], {
			env: { PATH: process.env.PATH ?? "", SKYHOLD_TRANSFORM: "left" },
			encoding: "utf8",
		});
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/SKYHOLD_TRANSFORM/);
	});

	// Where sway is installed (the appliance hosts), check the result with sway itself.
	(hasSway ? it : it.skip)("produces a configuration sway accepts", () => {
		const out = execFileSync("sh", [script, "--print-config"], {
			env: {
				PATH: process.env.PATH ?? "",
				SKYHOLD_OUTPUT: "HDMI-A-1",
				SKYHOLD_TRANSFORM: "90",
				SKYHOLD_TOUCH_CALIBRATION: "1 0 0 0 1 0",
				SKYHOLD_EXIT_KEY: "ctrl+shift+Escape",
				SKYHOLD_NOTICE: "Kiosk check",
			},
			encoding: "utf8",
		});
		// sway cannot read its configuration from a pipe, so use a file.
		const dir = mkdtempSync(join(tmpdir(), "sky-sway-"));
		try {
			const file = join(dir, "config");
			writeFileSync(file, out);
			// sway starts a backend even to validate: use the headless one, with no display or
			// input devices, and its own runtime directory.
			const r = spawnSync("sway", ["--validate", "--config", file], {
				encoding: "utf8",
				env: {
					PATH: process.env.PATH ?? "",
					XDG_RUNTIME_DIR: dir,
					WLR_BACKENDS: "headless",
					WLR_LIBINPUT_NO_DEVICES: "1",
				},
			});
			expect(r.status).toBe(0);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
