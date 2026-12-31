/**
 * The helper's operations (ADR-032). This file is the whole root surface: nothing outside the
 * table below can run. Every external program is called with a fixed argument list and no shell.
 *
 * Updates (ADR-026): the hub downloads and checks a release into
 * `/var/lib/skyhold/updates/<version>/`, which the kiosk user can write. The helper copies the
 * three files into its own root-only directory first and checks that copy, so nothing can change
 * between the check and the install. It keeps the previous installed package for rollback.
 */
import { execFile } from "node:child_process";
import {
	copyFile,
	lstat,
	mkdir,
	readFile,
	readdir,
	rm,
	writeFile,
	rename,
} from "node:fs/promises";
import { join } from "node:path";
import {
	VERSION_PATTERN,
	type HelperReply,
	type HelperRequest,
	type UpdateState,
} from "./protocol";
import { packageName, verifyPackage, VerifyError } from "./verify";
import { KioskInvalid } from "./kiosk";
import { createKioskTrials, KioskError, type KioskPaths } from "./kiosk-trial";
import { createSatellite, SatelliteError } from "./satellite";

export interface RunResult {
	code: number;
	stdout: string;
	stderr: string;
}

export type Runner = (
	command: string,
	args: string[],
	options?: { timeoutMs?: number; env?: Record<string, string> },
) => Promise<RunResult>;

const SAFE_PATH = "/usr/sbin:/usr/bin:/sbin:/bin";

/** Runs a program directly (no shell) with a minimal environment. */
export const execRunner: Runner = (command, args, options = {}) =>
	new Promise((resolve) => {
		execFile(
			command,
			args,
			{
				timeout: options.timeoutMs ?? 60_000,
				maxBuffer: 32 * 1024 * 1024,
				env: { PATH: SAFE_PATH, LANG: "C.UTF-8", ...options.env },
			},
			(error, stdout, stderr) =>
				resolve({
					code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
					stdout: String(stdout),
					stderr: String(stderr),
				}),
		);
	});

export interface HelperPaths {
	/** Where the hub puts downloaded, checked releases (kiosk user writable). */
	incoming: string;
	/** The helper's own root-only directory: verified packages and its state. */
	store: string;
	/** The release public key the package installs. */
	publicKey: string;
	/** kiosk.env and the DRM devices (ADR-032). */
	kioskEnv: string;
	drm: string;
	/** The voice satellite's folder and its name (ADR-048). */
	satelliteHome: string;
	satelliteEnv: string;
}

export const DEFAULT_PATHS: HelperPaths = {
	incoming: "/var/lib/skyhold/updates",
	store: "/var/lib/skyhold-system",
	publicKey: "/usr/share/skyhold/release-key.pub",
	kioskEnv: "/etc/skyhold/kiosk.env",
	drm: "/sys/class/drm",
	satelliteHome: "/var/lib/skyhold-satellite",
	satelliteEnv: "/etc/skyhold/satellite.env",
};

export const JOURNAL_UNITS = [
	"skyhold-kiosk.service",
	"skyhold-system.service",
	"skyhold-satellite.service",
	"skyhold-satellite-sound.service",
] as const;
export const JOURNAL_MAX_LINES = 5000;
const MAX_PACKAGE_BYTES = 1024 * 1024 * 1024;

export class HelperError extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message);
		this.name = "HelperError";
	}
}

export interface HelperDeps {
	run: Runner;
	paths: HelperPaths;
	arch: string;
	now?: () => number;
	log?: (message: string) => void;
	/** Timers for kiosk trials, replaceable in tests. */
	setTimer?: (fn: () => void, ms: number) => unknown;
	clearTimer?: (handle: unknown) => void;
	/** Waiting to see that the satellite stays up, replaceable in tests. */
	wait?: (ms: number) => Promise<void>;
}

export interface Helper {
	(req: unknown): Promise<HelperReply>;
	/** A kiosk trial is open or the satellite is being changed, so the helper must keep running. */
	busy(): boolean;
	/** Pick up an open kiosk trial after the helper starts. */
	resume(): Promise<void>;
}

export function createHelper(d: HelperDeps): Helper {
	const now = d.now ?? Date.now;
	const log = d.log ?? (() => {});
	const kioskPaths: KioskPaths = {
		env: d.paths.kioskEnv,
		store: d.paths.store,
		drm: d.paths.drm,
	};
	const kiosk = createKioskTrials({
		run: d.run,
		paths: kioskPaths,
		now,
		log,
		...(d.setTimer ? { setTimer: d.setTimer } : {}),
		...(d.clearTimer ? { clearTimer: d.clearTimer } : {}),
	});
	const satellite = createSatellite({
		run: d.run,
		paths: {
			home: d.paths.satelliteHome,
			env: d.paths.satelliteEnv,
			store: d.paths.store,
		},
		now,
		log,
		...(d.wait ? { wait: d.wait } : {}),
	});
	const statePath = join(d.paths.store, "state.json");
	const packagesDir = join(d.paths.store, "packages");

	async function readState(): Promise<UpdateState> {
		try {
			const s = JSON.parse(await readFile(statePath, "utf8")) as UpdateState;
			return {
				installed: s.installed ?? null,
				previous: s.previous ?? null,
				last: s.last ?? null,
			};
		} catch {
			return { installed: null, previous: null, last: null };
		}
	}

	async function writeState(state: UpdateState): Promise<void> {
		await mkdir(d.paths.store, { recursive: true, mode: 0o700 });
		const tmp = `${statePath}.tmp`;
		await writeFile(tmp, JSON.stringify(state), { mode: 0o600 });
		await rename(tmp, statePath);
	}

	async function installedVersion(): Promise<string | null> {
		const r = await d.run("dpkg-query", ["-W", "-f=${Version}", "skyhold"]);
		return r.code === 0 && r.stdout.trim() ? r.stdout.trim() : null;
	}

	async function versionGreater(a: string, b: string): Promise<boolean> {
		return (await d.run("dpkg", ["--compare-versions", a, "gt", b])).code === 0;
	}

	function version(args: Record<string, unknown> | undefined): string {
		const v = args?.version;
		if (typeof v !== "string" || !VERSION_PATTERN.test(v))
			throw new HelperError("invalid-args", "A release version is required");
		return v;
	}

	/** Copy a release from the hub's directory into the helper's own, refusing links. */
	async function takeRelease(v: string): Promise<string> {
		const from = join(d.paths.incoming, v);
		const to = join(packagesDir, v);
		const files = [packageName(v, d.arch), "SHA256SUMS", "SHA256SUMS.sig"];
		await rm(to, { recursive: true, force: true });
		await mkdir(to, { recursive: true, mode: 0o700 });
		for (const f of files) {
			let st;
			try {
				st = await lstat(join(from, f));
			} catch {
				throw new HelperError(
					"not-downloaded",
					"The release has not been downloaded",
				);
			}
			if (!st.isFile() || st.size > MAX_PACKAGE_BYTES)
				throw new HelperError(
					"invalid-release",
					"The release files are not valid",
				);
			await copyFile(join(from, f), join(to, f));
		}
		return to;
	}

	async function check(dir: string, v: string): Promise<string> {
		const file = packageName(v, d.arch);
		let publicKeyPem: string;
		try {
			publicKeyPem = await readFile(d.paths.publicKey, "utf8");
		} catch {
			throw new HelperError(
				"no-key",
				"The release public key is not installed",
			);
		}
		try {
			await verifyPackage({
				sums: await readFile(join(dir, "SHA256SUMS")),
				signature: await readFile(join(dir, "SHA256SUMS.sig")),
				publicKeyPem,
				packagePath: join(dir, file),
				packageFile: file,
			});
		} catch (error) {
			if (error instanceof VerifyError)
				throw new HelperError(`verify-${error.code}`, error.message);
			throw error;
		}
		return join(dir, file);
	}

	async function apt(deb: string, downgrade: boolean): Promise<void> {
		const r = await d.run(
			"apt-get",
			[
				"install",
				"--yes",
				"--no-remove",
				...(downgrade ? ["--allow-downgrades"] : []),
				"-o",
				"Dpkg::Options::=--force-confdef",
				"-o",
				"Dpkg::Options::=--force-confold",
				deb,
			],
			{ timeoutMs: 20 * 60_000, env: { DEBIAN_FRONTEND: "noninteractive" } },
		);
		if (r.code !== 0)
			throw new HelperError(
				"install-failed",
				`apt-get failed: ${r.stderr.trim().split("\n").slice(-3).join(" ").slice(0, 300)}`,
			);
	}

	async function prune(keep: string[]): Promise<void> {
		const names = await readdir(packagesDir).catch(() => [] as string[]);
		for (const n of names)
			if (!keep.includes(n))
				await rm(join(packagesDir, n), { recursive: true, force: true });
	}

	async function record(
		state: UpdateState,
		op: string,
		v: string,
		error?: unknown,
	): Promise<void> {
		state.last = {
			op,
			version: v,
			ok: !error,
			at: now(),
			...(error ? { message: (error as Error).message.slice(0, 300) } : {}),
		};
		await writeState(state);
	}

	const ops: Record<
		string,
		(args: Record<string, unknown> | undefined) => Promise<unknown>
	> = {
		"system.reboot": async () => {
			log("reboot requested");
			// Answer first; the reboot ends this process.
			setTimeout(() => void d.run("systemctl", ["reboot"]), 200);
			return { rebooting: true };
		},

		"logs.journal": async (args) => {
			const since = args?.since;
			const lines = args?.lines ?? JOURNAL_MAX_LINES;
			if (typeof since !== "number" || !Number.isInteger(since) || since < 0)
				throw new HelperError(
					"invalid-args",
					"since must be a time in milliseconds",
				);
			if (
				typeof lines !== "number" ||
				!Number.isInteger(lines) ||
				lines < 1 ||
				lines > JOURNAL_MAX_LINES
			)
				throw new HelperError(
					"invalid-args",
					`lines must be 1 to ${JOURNAL_MAX_LINES}`,
				);
			const r = await d.run("journalctl", [
				...JOURNAL_UNITS.flatMap((u) => ["-u", u]),
				`--since=@${Math.floor(since / 1000)}`,
				`--lines=${lines}`,
				"--output=json",
				"--no-pager",
				"--quiet",
			]);
			if (r.code !== 0)
				throw new HelperError(
					"journal-failed",
					"The journal could not be read",
				);
			return r.stdout
				.split("\n")
				.filter(Boolean)
				.map((line) => {
					try {
						const e = JSON.parse(line) as Record<string, unknown>;
						const message = Array.isArray(e.MESSAGE)
							? Buffer.from(e.MESSAGE as number[]).toString("utf8")
							: String(e.MESSAGE ?? "");
						const at = Math.floor(Number(e.__REALTIME_TIMESTAMP) / 1000);
						return `${new Date(at).toISOString()} ${String(e._SYSTEMD_UNIT ?? "")} ${message}`;
					} catch {
						return null;
					}
				})
				.filter((x): x is string => x !== null)
				.slice(-lines);
		},

		"update.status": async () => ({
			...(await readState()),
			installedVersion: await installedVersion(),
		}),

		"update.install": async (args) => {
			const v = version(args);
			const state = await readState();
			try {
				const current = await installedVersion();
				if (current && !(await versionGreater(v, current)))
					throw new HelperError(
						"not-newer",
						`Version ${v} is not newer than ${current}`,
					);
				const deb = await check(await takeRelease(v), v);
				log(`installing ${v}`);
				await apt(deb, false);
				state.previous = current;
				state.installed = v;
				await prune([v, ...(current ? [current] : [])]);
				await record(state, "update.install", v);
				log(`installed ${v}`);
				return { installed: v };
			} catch (error) {
				await record(state, "update.install", v, error).catch(() => {});
				throw error;
			}
		},

		"update.rollback": async () => {
			const state = await readState();
			const v = state.previous;
			if (!v)
				throw new HelperError(
					"no-previous",
					"There is no earlier version to go back to",
				);
			try {
				const deb = await check(join(packagesDir, v), v);
				log(`rolling back to ${v}`);
				await apt(deb, true);
				const from = state.installed;
				state.installed = v;
				state.previous = null;
				await prune([v]);
				await record(state, "update.rollback", v);
				log(`rolled back from ${from ?? "unknown"} to ${v}`);
				return { installed: v };
			} catch (error) {
				await record(state, "update.rollback", v, error).catch(() => {});
				throw error;
			}
		},

		// Kiosk settings (ADR-032): kiosk.env with an automatic revert.
		"kiosk.read": () => kiosk.status(),
		"kiosk.try": (args) => kiosk.try(args),
		"kiosk.report": (args) => kiosk.report(args),
		"kiosk.confirm": () => kiosk.confirm(),
		"kiosk.revert": () => kiosk.revert(),

		// The hub's own voice satellite (ADR-048).
		"satellite.status": () => satellite.status(),
		"satellite.install": (args) => satellite.install(args),
		"satellite.rename": (args) => satellite.rename(args),
		"satellite.key": () => satellite.key(),
		"satellite.remove": () => satellite.remove(),
	};

	const handle = async (raw: unknown): Promise<HelperReply> => {
		const req = raw as HelperRequest | null;
		if (!req || typeof req !== "object" || typeof req.op !== "string")
			return { ok: false, code: "bad-request", message: "Not a request" };
		const op = Object.hasOwn(ops, req.op) ? ops[req.op] : undefined;
		if (!op)
			return {
				ok: false,
				code: "unknown-operation",
				message: "No such operation",
			};
		if (
			req.args !== undefined &&
			(typeof req.args !== "object" ||
				req.args === null ||
				Array.isArray(req.args))
		)
			return {
				ok: false,
				code: "invalid-args",
				message: "Arguments must be an object",
			};
		try {
			const result = await op(req.args);
			log(`${req.op}: ok`);
			return { ok: true, result };
		} catch (error) {
			const known =
				error instanceof HelperError ||
				error instanceof KioskError ||
				error instanceof SatelliteError;
			const code =
				error instanceof KioskInvalid
					? "invalid-settings"
					: known
						? error.code
						: "failed";
			log(`${req.op}: ${code}`);
			return {
				ok: false,
				code,
				message:
					known || error instanceof KioskInvalid
						? error.message
						: "The operation failed",
			};
		}
	};
	return Object.assign(handle, {
		busy: () => kiosk.pending() || satellite.changing(),
		resume: kiosk.resume,
	});
}
