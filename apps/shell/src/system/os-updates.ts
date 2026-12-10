/**
 * The operating system's updates, as the admin remote shows them (read only). Debian installs
 * security updates by itself through unattended-upgrades, without rebooting (skyhold-setup, ADR-026);
 * this says whether that is on and working, what is waiting, and whether a reboot is needed for an
 * update to take effect. Nothing here needs root: the hub runs as the kiosk user and only reads
 * apt's state, simulates an upgrade and asks systemd.
 *
 * A reboot is needed when a package said so (`/run/reboot-required`, written by packages that use
 * Debian's reboot notification) or when a kernel image changed since the host started, which Debian's
 * kernel packages do not announce.
 */
import { execFile } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { uptime } from "node:os";
import { join } from "node:path";
import type { OsUpdatesStatus } from "../admin/contract";

export interface OsUpdatesDeps {
	run(command: string, args: string[]): Promise<string>;
	/** A file's text, or null when it is missing or unreadable. */
	read(path: string): Promise<string | null>;
	/** A file's modification time in ms, or null. */
	mtime(path: string): Promise<number | null>;
	list(dir: string): Promise<string[]>;
	exists(path: string): Promise<boolean>;
	now(): number;
	uptimeSec(): number;
}

/** At most this many package names are listed. */
const MAX_LISTED = 50;
/** A file changed this long after boot counts as changed since boot (clock and boot slack). */
const BOOT_SLACK_MS = 120_000;
const PERIODIC = "/var/lib/apt/periodic";

const realDeps: OsUpdatesDeps = {
	run: (command, args) =>
		new Promise((resolve, reject) =>
			execFile(
				command,
				args,
				{
					timeout: 60_000,
					maxBuffer: 8 * 1024 * 1024,
					env: { ...process.env, LC_ALL: "C" },
				},
				(error, stdout) => (error ? reject(error) : resolve(stdout)),
			),
		),
	read: (path) => readFile(path, "utf8").catch(() => null),
	mtime: (path) =>
		stat(path).then(
			(s) => s.mtimeMs,
			() => null,
		),
	list: (dir) => readdir(dir).catch(() => []),
	exists: (path) =>
		stat(path).then(
			() => true,
			() => false,
		),
	now: () => Date.now(),
	uptimeSec: uptime,
};

/** One line of `apt-get -s` output: `Inst name [old] (new origin [arch])`. */
const INST = /^Inst (\S+) (?:\[[^\]]*\] )?\((\S+) ([^)]*)\)/;

/** Updates waiting, from a simulated full upgrade. */
export function parseSimulation(
	output: string,
): NonNullable<OsUpdatesStatus["pending"]> {
	const packages: string[] = [];
	let security = 0;
	for (const line of output.split("\n")) {
		const m = INST.exec(line);
		if (!m) continue;
		packages.push(m[1]!);
		if (/security/i.test(m[3]!)) security += 1;
	}
	return {
		total: packages.length,
		security,
		packages: packages.slice(0, MAX_LISTED),
	};
}

/** `apt-config shell V <key>` prints `V='value'`, or nothing when it is not set. */
function configValue(output: string): string | null {
	const m = /^V='(.*)'$/m.exec(output);
	return m ? m[1]! : null;
}

/** A `systemctl show --timestamp=unix` timestamp (`@1733612345`), in ms. */
function unixTimestamp(value: string | undefined): number | null {
	const m = /^@(\d+)$/.exec(value?.trim() ?? "");
	return m ? Number(m[1]) * 1000 : null;
}

function properties(output: string): Record<string, string> {
	return Object.fromEntries(
		output
			.split("\n")
			.map((line) => line.split(/=(.*)/s, 2) as [string, string?])
			.filter((p): p is [string, string] => p[1] !== undefined),
	);
}

export function osUpdates(deps: OsUpdatesDeps = realDeps) {
	const attempt = <T>(fn: () => Promise<T>): Promise<T | null> =>
		fn().catch(() => null);

	async function rebootStatus(
		bootedAt: number,
	): Promise<OsUpdatesStatus["reboot"]> {
		const reasons: string[] = [];
		let required = await deps.exists("/run/reboot-required");
		if (required) {
			const pkgs = await deps.read("/run/reboot-required.pkgs");
			reasons.push(
				...new Set(
					(pkgs ?? "")
						.split("\n")
						.map((l) => l.trim())
						.filter(Boolean),
				),
			);
		}
		// A kernel image installed or replaced since boot: Debian (vmlinuz-*) and Raspberry Pi OS
		// (kernel*.img in the firmware partition).
		const kernels = [
			...(await deps.list("/boot"))
				.filter((n) => n.startsWith("vmlinuz-"))
				.map((n) => join("/boot", n)),
			...(await deps.list("/boot/firmware"))
				.filter((n) => /^kernel.*\.img$/.test(n))
				.map((n) => join("/boot/firmware", n)),
		];
		for (const path of kernels) {
			const at = await deps.mtime(path);
			if (at !== null && at > bootedAt + BOOT_SLACK_MS) {
				required = true;
				if (!reasons.includes("kernel")) reasons.push("kernel");
			}
		}
		return { required, reasons };
	}

	async function read(): Promise<OsUpdatesStatus> {
		const now = deps.now();
		const bootedAt = now - deps.uptimeSec() * 1000;
		const reboot = await rebootStatus(bootedAt);
		const base = {
			bootedAt,
			checkedAt: now,
			reboot,
		};
		if (!(await deps.exists("/usr/bin/apt-get")))
			return {
				...base,
				supported: false,
				automatic: null,
				lastSuccessAt: null,
				lastRun: null,
				listsUpdatedAt: null,
				pending: null,
			};

		const [periodic, installed, simulated, service] = await Promise.all([
			attempt(() =>
				deps.run("apt-config", [
					"shell",
					"V",
					"APT::Periodic::Unattended-Upgrade",
				]),
			),
			deps.exists("/usr/bin/unattended-upgrade"),
			attempt(() => deps.run("apt-get", ["-s", "-q", "dist-upgrade"])),
			attempt(() =>
				deps.run("systemctl", [
					"show",
					"apt-daily-upgrade.service",
					"--timestamp=unix",
					"-p",
					"Result",
					"-p",
					"ExecMainExitTimestamp",
				]),
			),
		]);
		const value = periodic === null ? null : configValue(periodic);
		const automatic = !installed
			? false
			: periodic === null
				? null
				: !!value && value !== "0";
		const props = service ? properties(service) : {};
		const ranAt = unixTimestamp(props.ExecMainExitTimestamp);
		return {
			...base,
			supported: true,
			automatic,
			lastSuccessAt: await deps.mtime(
				join(PERIODIC, "unattended-upgrades-stamp"),
			),
			lastRun:
				ranAt !== null ? { at: ranAt, ok: props.Result === "success" } : null,
			listsUpdatedAt: await deps.mtime(join(PERIODIC, "update-success-stamp")),
			pending: simulated === null ? null : parseSimulation(simulated),
		};
	}

	return { read };
}
