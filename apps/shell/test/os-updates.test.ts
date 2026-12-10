import { describe, expect, it } from "vitest";
import {
	osUpdates,
	parseSimulation,
	type OsUpdatesDeps,
} from "../src/system/os-updates";

const NOW = 1_800_000_000_000;
const UPTIME_SEC = 86_400;
const BOOTED = NOW - UPTIME_SEC * 1000;

const SIMULATION = `NOTE: This is only a simulation!
Reading package lists...
Inst base-files [13.8] (13.9 Debian:13.9/stable [amd64])
Inst libssl3t64 [3.5.1-1] (3.5.1-1+deb13u1 Debian-Security:13/stable-security [amd64])
Inst linux-image-amd64 [6.12.38-1] (6.12.41-1 Debian-Security:13/stable-security [amd64])
Conf base-files (13.9 Debian:13.9/stable [amd64])
`;

function deps(over: {
	files?: Record<string, string>;
	mtimes?: Record<string, number>;
	dirs?: Record<string, string[]>;
	commands?: Record<string, string | Error>;
}): OsUpdatesDeps {
	const files = over.files ?? {};
	const mtimes = over.mtimes ?? {};
	const exists = new Set([
		"/usr/bin/apt-get",
		"/usr/bin/unattended-upgrade",
		...Object.keys(files),
	]);
	const commands: Record<string, string | Error> = {
		"apt-config": "V='1'\n",
		"apt-get": SIMULATION,
		systemctl: "Result=success\nExecMainExitTimestamp=@1799990000\n",
		...over.commands,
	};
	return {
		run: async (command) => {
			const out = commands[command];
			if (out === undefined || out instanceof Error)
				throw out ?? new Error(`no ${command}`);
			return out;
		},
		read: async (path) => files[path] ?? null,
		mtime: async (path) => mtimes[path] ?? null,
		list: async (dir) => over.dirs?.[dir] ?? [],
		exists: async (path) =>
			path in files ? true : path in mtimes || exists.has(path),
		now: () => NOW,
		uptimeSec: () => UPTIME_SEC,
	};
}

describe("operating system updates", () => {
	it("counts updates waiting, and the security ones", () => {
		expect(parseSimulation(SIMULATION)).toEqual({
			total: 3,
			security: 2,
			packages: ["base-files", "libssl3t64", "linux-image-amd64"],
		});
		expect(parseSimulation("Reading package lists...\n")).toEqual({
			total: 0,
			security: 0,
			packages: [],
		});
	});

	it("says automatic updates are on and when they last ran", async () => {
		const status = await osUpdates(
			deps({
				mtimes: {
					"/var/lib/apt/periodic/unattended-upgrades-stamp": NOW - 3_600_000,
					"/var/lib/apt/periodic/update-success-stamp": NOW - 7_200_000,
				},
			}),
		).read();
		expect(status).toMatchObject({
			supported: true,
			automatic: true,
			lastSuccessAt: NOW - 3_600_000,
			listsUpdatedAt: NOW - 7_200_000,
			lastRun: { at: 1_799_990_000_000, ok: true },
			pending: { total: 3, security: 2 },
			reboot: { required: false, reasons: [] },
			bootedAt: BOOTED,
		});
	});

	it("reports a failed run, and automatic updates turned off or not installed", async () => {
		const failed = await osUpdates(
			deps({
				commands: {
					"apt-config": "V='0'\n",
					systemctl: "Result=exit-code\nExecMainExitTimestamp=@1799990000\n",
				},
			}),
		).read();
		expect(failed.automatic).toBe(false);
		expect(failed.lastRun).toEqual({ at: 1_799_990_000_000, ok: false });
		// Not since boot: systemd has no exit time.
		const fresh = await osUpdates(
			deps({
				commands: { systemctl: "Result=success\nExecMainExitTimestamp=\n" },
			}),
		).read();
		expect(fresh.lastRun).toBeNull();
		const unset = await osUpdates(
			deps({ commands: { "apt-config": "" } }),
		).read();
		expect(unset.automatic).toBe(false);
	});

	it("needs a reboot when a package asks, or a kernel changed since boot", async () => {
		const asked = await osUpdates(
			deps({
				files: {
					"/run/reboot-required": "*** System restart required ***\n",
					"/run/reboot-required.pkgs": "libc6\nlibc6\ndbus\n",
				},
			}),
		).read();
		expect(asked.reboot).toEqual({
			required: true,
			reasons: ["libc6", "dbus"],
		});

		const kernel = await osUpdates(
			deps({
				dirs: {
					"/boot": ["vmlinuz-6.12.41-amd64", "config-6.12.41-amd64"],
					"/boot/firmware": ["kernel8.img"],
				},
				mtimes: {
					"/boot/vmlinuz-6.12.41-amd64": NOW - 60_000,
					"/boot/firmware/kernel8.img": BOOTED - 1000,
				},
			}),
		).read();
		expect(kernel.reboot).toEqual({ required: true, reasons: ["kernel"] });

		// A kernel from before boot is the one running.
		const old = await osUpdates(
			deps({
				dirs: { "/boot": ["vmlinuz-6.12.38-amd64"] },
				mtimes: { "/boot/vmlinuz-6.12.38-amd64": BOOTED - 86_400_000 },
			}),
		).read();
		expect(old.reboot.required).toBe(false);
	});

	it("knows nothing about updates without apt, and survives commands failing", async () => {
		const d = deps({});
		const none = await osUpdates({
			...d,
			exists: async (p) => p !== "/usr/bin/apt-get" && (await d.exists(p)),
		}).read();
		expect(none).toMatchObject({
			supported: false,
			pending: null,
			automatic: null,
		});

		const failing = await osUpdates(
			deps({
				commands: {
					"apt-get": new Error("locked"),
					"apt-config": new Error("gone"),
					systemctl: new Error("no bus"),
				},
			}),
		).read();
		expect(failing).toMatchObject({
			supported: true,
			automatic: null,
			pending: null,
			lastRun: null,
		});
	});
});
