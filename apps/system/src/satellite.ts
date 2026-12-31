/**
 * The hub's voice satellite (ADR-048): the fixed part that only root can do. Debian's own packages,
 * the user `skyhold-satellite` and its services. The release itself is fetched and run by that user,
 * confined by its units (`packaging/satellite`); root runs nothing that was downloaded, and reads one
 * file that it wrote, its key.
 */
import { constants } from "node:fs";
import {
	lstat,
	mkdir,
	open,
	readFile,
	readlink,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Runner } from "./operations";
import {
	SATELLITE_NAME,
	SATELLITE_RELEASE,
	type SatelliteOutcome,
	type SatelliteStatus,
} from "./protocol";

export const SATELLITE_USER = "skyhold-satellite";
const UNIT = "skyhold-satellite.service";
const UNITS = [
	UNIT,
	"skyhold-satellite-sound.service",
	"skyhold-satellite-panel.socket",
	"skyhold-satellite-panel.service",
	"skyhold-satellite-firewall.service",
];
/** What the satellite needs beside what the hub has already. */
const PACKAGES = [
	"python3",
	"python3-venv",
	"libmpv2",
	"libpulse0",
	"curl",
	"ca-certificates",
];
/** A release that runs for this long has started. */
const STEADY_MS = 12_000;

export interface SatellitePaths {
	/** The satellite's own folder. */
	home: string;
	/** What Home Assistant shows it as. */
	env: string;
	/** The helper's own folder. */
	store: string;
}

export class SatelliteError extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message);
		this.name = "SatelliteError";
	}
}

export interface Satellite {
	status(): Promise<SatelliteStatus>;
	install(args: Record<string, unknown> | undefined): Promise<SatelliteStatus>;
	rename(args: Record<string, unknown> | undefined): Promise<SatelliteStatus>;
	key(): Promise<{ key: string }>;
	remove(): Promise<SatelliteStatus>;
	/** A change is under way, so the helper must keep running. */
	changing(): boolean;
}

export function createSatellite(d: {
	run: Runner;
	paths: SatellitePaths;
	now: () => number;
	log: (message: string) => void;
	wait?: (ms: number) => Promise<void>;
}): Satellite {
	const wait =
		d.wait ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
	const lastPath = join(d.paths.store, "satellite.json");
	let busy = false;

	/** One change at a time. */
	async function alone<T>(task: () => Promise<T>): Promise<T> {
		if (busy)
			throw new SatelliteError("busy", "The satellite is being changed");
		busy = true;
		try {
			return await task();
		} finally {
			busy = false;
		}
	}

	async function must(
		code: string,
		command: string,
		args: string[],
		options?: Parameters<Runner>[2],
	): Promise<string> {
		const r = await d.run(command, args, options);
		if (r.code !== 0)
			throw new SatelliteError(
				code,
				`${command} failed: ${r.stderr.trim().split("\n").slice(-3).join(" ").slice(0, 300)}`,
			);
		return r.stdout;
	}

	/** The release that one of the satellite's links names. Its folder is not root's to trust. */
	async function release(link: string): Promise<string | null> {
		const to = await readlink(join(d.paths.home, link)).catch(() => "");
		const name = basename(to);
		return SATELLITE_RELEASE.test(name) ? name : null;
	}

	async function name(): Promise<string | null> {
		const text = await readFile(d.paths.env, "utf8").catch(() => "");
		return /^SATELLITE_NAME="(.*)"$/m.exec(text)?.[1] ?? null;
	}

	async function last(): Promise<SatelliteOutcome | null> {
		try {
			return JSON.parse(await readFile(lastPath, "utf8")) as SatelliteOutcome;
		} catch {
			return null;
		}
	}

	async function record(outcome: SatelliteOutcome | null): Promise<void> {
		if (!outcome) return rm(lastPath, { force: true });
		await mkdir(d.paths.store, { recursive: true, mode: 0o700 });
		await writeFile(`${lastPath}.tmp`, JSON.stringify(outcome), {
			mode: 0o600,
		});
		await rename(`${lastPath}.tmp`, lastPath);
	}

	const userExists = async () =>
		(await d.run("getent", ["passwd", SATELLITE_USER])).code === 0;

	async function active(): Promise<{ active: boolean; restarts: number }> {
		const r = await d.run("systemctl", [
			"show",
			UNIT,
			"--property=ActiveState,NRestarts",
		]);
		return {
			active: /^ActiveState=active$/m.test(r.stdout),
			restarts: Number(/^NRestarts=(\d+)$/m.exec(r.stdout)?.[1] ?? 0),
		};
	}

	async function status(): Promise<SatelliteStatus> {
		return {
			release: await release("current"),
			previous: await release("previous"),
			name: await name(),
			running: (await active()).active,
			busy,
			last: await last(),
		};
	}

	function wantedName(args: Record<string, unknown> | undefined): string {
		const wanted = args?.name;
		if (typeof wanted !== "string" || !SATELLITE_NAME.test(wanted))
			throw new SatelliteError("invalid-args", "A name is required");
		return wanted;
	}

	async function writeName(wanted: string): Promise<void> {
		await mkdir(dirname(d.paths.env), { recursive: true, mode: 0o755 });
		await writeFile(
			`${d.paths.env}.tmp`,
			`# The hub's voice satellite (ADR-048), set on the admin remote.\nSATELLITE_NAME="${wanted}"\n`,
			{ mode: 0o644 },
		);
		await rename(`${d.paths.env}.tmp`, d.paths.env);
	}

	async function prepare(): Promise<void> {
		await must(
			"packages-failed",
			"apt-get",
			[
				"install",
				"--yes",
				"--no-remove",
				"--no-install-recommends",
				...PACKAGES,
			],
			{ timeoutMs: 20 * 60_000, env: { DEBIAN_FRONTEND: "noninteractive" } },
		);
		if (!(await userExists()))
			await must("user-failed", "useradd", [
				"--system",
				"--home-dir",
				d.paths.home,
				"--shell",
				"/usr/sbin/nologin",
				SATELLITE_USER,
			]);
		await must("user-failed", "install", [
			"-d",
			"-m",
			"0750",
			"-o",
			SATELLITE_USER,
			"-g",
			SATELLITE_USER,
			d.paths.home,
		]);
	}

	/** Start the release that is there, and see that it stays up. */
	async function starts(): Promise<boolean> {
		await d.run("systemctl", ["reset-failed", ...UNITS]);
		const r = await d.run("systemctl", ["restart", UNIT], {
			timeoutMs: 90_000,
		});
		if (r.code !== 0) return false;
		const before = await active();
		await wait(STEADY_MS);
		const now = await active();
		return now.active && now.restarts === before.restarts;
	}

	const fetch = (instance: string) =>
		d.run(
			"systemctl",
			["start", `skyhold-satellite-install@${instance}.service`],
			{ timeoutMs: 16 * 60_000 },
		);

	/** What the installing unit said last, for the administrator. */
	async function said(instance: string): Promise<string> {
		const r = await d.run("journalctl", [
			"-u",
			`skyhold-satellite-install@${instance}.service`,
			"--lines=4",
			"--output=cat",
			"--no-pager",
			"--quiet",
			`_UID=${(await d.run("id", ["-u", SATELLITE_USER])).stdout.trim() || "0"}`,
		]);
		return r.stdout.trim().split("\n").slice(-2).join(" ").slice(0, 300);
	}

	async function removeAll(): Promise<void> {
		await d.run("systemctl", ["disable", "--now", ...UNITS], {
			timeoutMs: 90_000,
		});
		await d.run("systemctl", ["reset-failed", ...UNITS]);
		await rm(d.paths.home, { recursive: true, force: true });
		await rm(d.paths.env, { force: true });
		if (await userExists())
			await must("user-failed", "userdel", [SATELLITE_USER]);
	}

	return {
		status,
		changing: () => busy,

		install: (args) =>
			alone(async () => {
				const wanted = args?.release;
				if (typeof wanted !== "string" || !SATELLITE_RELEASE.test(wanted))
					throw new SatelliteError("invalid-args", "A release is required");
				const called =
					args?.name === undefined ? await name() : wantedName(args);
				if (!called)
					throw new SatelliteError("invalid-args", "A name is required");
				const before = await release("current");
				const outcome = { op: "install" as const, release: wanted };
				try {
					d.log(`installing the satellite ${wanted}`);
					await prepare();
					await writeName(called);
					if ((await fetch(wanted)).code !== 0)
						throw new SatelliteError(
							"fetch-failed",
							`The release could not be installed: ${await said(wanted)}`,
						);
					await must("start-failed", "systemctl", ["enable", UNIT]);
					if (!(await starts())) {
						if (before && before !== wanted) {
							await fetch("back");
							await starts();
						}
						throw new SatelliteError(
							"start-failed",
							"The release did not start",
						);
					}
					await record({ ...outcome, ok: true, at: d.now() });
					d.log(`installed the satellite ${wanted}`);
				} catch (error) {
					// One that was there before stays; of a first one nothing is left.
					if (!before)
						await removeAll().catch((e) =>
							d.log(`clearing up the satellite: ${(e as Error).message}`),
						);
					await record({
						...outcome,
						ok: false,
						at: d.now(),
						message: (error as Error).message.slice(0, 300),
					}).catch(() => {});
					throw error;
				}
			}).then(status),

		rename: (args) =>
			alone(async () => {
				const wanted = wantedName(args);
				if (!(await release("current")))
					throw new SatelliteError("not-installed", "There is no satellite");
				await writeName(wanted);
				await must("start-failed", "systemctl", ["restart", UNIT], {
					timeoutMs: 90_000,
				});
			}).then(status),

		key: async () => {
			// Written by the satellite's user, so nothing about it is taken on trust.
			const path = join(d.paths.home, "encryption.key");
			const none = () =>
				new SatelliteError(
					"no-satellite-key",
					"The satellite has no key so far",
				);
			if (!(await lstat(path).catch(() => null))?.isFile()) throw none();
			const file = await open(
				path,
				constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
			);
			try {
				if (!(await file.stat()).isFile()) throw none();
				const { buffer, bytesRead } = await file.read(
					Buffer.alloc(128),
					0,
					128,
					0,
				);
				const key = buffer.toString("latin1", 0, bytesRead).trim();
				if (!/^[A-Za-z0-9+/]{43}=$/.test(key)) throw none();
				return { key };
			} finally {
				await file.close();
			}
		},

		remove: () =>
			alone(async () => {
				d.log("removing the satellite");
				await removeAll();
				await record(null);
			}).then(status),
	};
}
