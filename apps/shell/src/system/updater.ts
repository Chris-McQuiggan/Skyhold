/**
 * Skyhold updates (ADR-026, ADR-045):
 *
 * 2. Check: once a day and on demand, read the configured repository's latest release (GitHub
 *    leaves out drafts and pre-releases), with the read-only token from the credential store when
 *    one is set (a private repository needs one; a public one does not), and compare versions.
 *    A check downloads nothing.
 * 3. Download, once someone asks to install: the package for this architecture, `SHA256SUMS` and
 *    `SHA256SUMS.sig` into `<updates>/<version>/`, then check the Ed25519 signature and the hash.
 *    A file that fails is deleted and the failure reported.
 * 4. Install: the helper's `update.install` (ADR-032), which checks everything again.
 * 5. Rollback: the helper's `update.rollback`, offered only when the kept earlier version declares
 *    it can read today's data versions (the package's `Skyhold-Data-Versions` field).
 * 6. Downloading and installing in a quiet hour is a setting, off by default. It leaves out a
 *    version that was skipped.
 *
 * The token is never logged and is sent only to api.github.com: asset downloads follow GitHub's
 * redirect without it.
 */
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, open, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
	ExplainedError,
	logText,
	message,
	saysOf,
	type HealthMessage,
	type HealthParam,
	type UpdateController,
	type UpdatesState,
} from "@skyhold/core";
import { VERSION_PATTERN, type UpdateState } from "@skyhold/system/protocol";
import {
	packageName,
	verifyPackage,
	VerifyError,
} from "@skyhold/system/verify";
import { HelperCallError, type HelperClient } from "./helper-client";

/** An update problem, worded from the shipped locale files (ADR-043). */
const updates = (key: string, params?: Record<string, HealthParam>) =>
	message(`problems.updates.${key}`, params);
const fail = (key: string, params?: Record<string, HealthParam>) => {
	const says = updates(key, params);
	return new ExplainedError(says, logText([says]));
};

/** A GitHub repository, `owner/name`. */
export const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export const RELEASE_KEY_PATH = "/usr/share/skyhold/release-key.pub";
const API = "https://api.github.com";
/** How often download progress is published. */
const PROGRESS_MS = 500;

/** Compare release versions: numeric parts, and `~` sorts before the release (Debian order). */
export function compareReleaseVersions(a: string, b: string): number {
	const split = (v: string) => {
		const [main = "", tilde] = v.split("~");
		return { nums: main.split(".").map((n) => Number(n) || 0), tilde };
	};
	const x = split(a);
	const y = split(b);
	for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
		const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
		if (d) return Math.sign(d);
	}
	if (x.tilde === y.tilde) return 0;
	if (x.tilde === undefined) return 1;
	if (y.tilde === undefined) return -1;
	return x.tilde.localeCompare(y.tilde, undefined, { numeric: true });
}

/** `settings=1 widgets=1 …` from a package's control field. */
export function parseDataVersions(
	field: string,
): Record<string, number> | null {
	const out: Record<string, number> = {};
	for (const part of field
		.trim()
		.split(/[\s,]+/)
		.filter(Boolean)) {
		// Document keys are camelCase (`hubPlayer`), as the package declares them.
		const m = /^([A-Za-z][A-Za-z0-9.]*)=(\d+)$/.exec(part);
		if (!m) return null;
		out[m[1]!] = Number(m[2]);
	}
	return Object.keys(out).length ? out : null;
}

/** Whether a version that reads `reads` can open documents at `current` versions. */
export function readsAll(
	reads: Record<string, number>,
	current: Readonly<Record<string, number>>,
): boolean {
	return Object.entries(current).every(([k, v]) => (reads[k] ?? 0) >= v);
}

export interface UpdaterDeps {
	/** `owner/name`, read at every check so a change on the admin remote applies at once. */
	repository(): string;
	installed: string;
	/** Debian architecture, or null where packages are not built. */
	arch: string | null;
	updatesDir: string;
	token(): string | undefined;
	publicKey(): string | null;
	helper: HelperClient | null;
	documentVersions: Readonly<Record<string, number>>;
	/** Whether this version was skipped, so the quiet hour leaves it alone. */
	isSkipped?(version: string): boolean;
	/**
	 * Called just before the helper replaces the package, which restarts this process. The
	 * function it returns undoes it, when the helper refuses and nothing restarts.
	 */
	beforeRestart?(): () => void;
	/** Read a control field of a downloaded package (`dpkg-deb -f`). */
	controlField?(deb: string, field: string): Promise<string | null>;
	fetch?: typeof fetch;
	now?: () => number;
	log: {
		info(m: string, d?: unknown): void;
		warn(m: string, d?: unknown): void;
	};
}

interface Release {
	version: string;
	notes: string;
	assets: Map<string, { id: number; size: number }>;
}

/** What to fetch of a release, once it is known to suit this hub. */
interface Wanted {
	version: string;
	dir: string;
	file: string;
	names: string[];
	publicKeyPem: string;
}

const dpkgField = (deb: string, field: string) =>
	new Promise<string | null>((resolve) =>
		execFile("dpkg-deb", ["-f", deb, field], { timeout: 30_000 }, (e, out) =>
			resolve(e ? null : String(out).trim() || null),
		),
	);

const problemOf = (error: unknown) => ({
	problem: (error as Error).message,
	problemSays: saysOf(error),
});

export class Updater implements UpdateController {
	private state: UpdatesState;
	private readonly listeners = new Set<() => void>();
	private release: Release | null = null;
	private readonly fetch: typeof fetch;
	private readonly now: () => number;

	constructor(private readonly d: UpdaterDeps) {
		this.fetch = d.fetch ?? fetch;
		this.now = d.now ?? Date.now;
		this.state = {
			installed: d.installed,
			available: false,
			checkedAt: null,
			downloaded: false,
			canInstall: false,
			canRollback: false,
			busy: false,
		};
	}

	status(): UpdatesState {
		return { ...this.state };
	}

	onChange(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private set(patch: Partial<UpdatesState>): void {
		this.state = { ...this.state, ...patch };
		for (const k of Object.keys(patch) as Array<keyof UpdatesState>)
			if (patch[k] === undefined) delete this.state[k];
		for (const l of this.listeners) l();
	}

	private headers(accept: string): Record<string, string> {
		const token = this.d.token();
		return {
			Accept: accept,
			"X-GitHub-Api-Version": "2022-11-28",
			"User-Agent": "skyhold-updater",
			...(token ? { Authorization: `Bearer ${token}` } : {}),
		};
	}

	/** Read the helper's kept state: the last outcome and whether going back is possible. */
	async refreshHelper(): Promise<void> {
		if (!this.d.helper) return;
		try {
			const s = await this.d.helper.call<
				UpdateState & { installedVersion: string | null }
			>("update.status");
			const patch: Partial<UpdatesState> = {
				previous: s.previous ?? undefined,
				...(s.last ? { last: s.last } : {}),
			};
			let canRollback = false;
			let blocked: HealthMessage | undefined;
			if (s.previous) {
				const deb = join(
					this.d.updatesDir,
					s.previous,
					packageName(s.previous, this.d.arch ?? ""),
				);
				const field = existsSync(deb)
					? await (this.d.controlField ?? dpkgField)(
							deb,
							"Skyhold-Data-Versions",
						)
					: null;
				const reads = field ? parseDataVersions(field) : null;
				if (!existsSync(deb)) blocked = updates("rollbackNoPackage");
				else if (!reads) blocked = updates("rollbackUnknownData");
				else if (!readsAll(reads, this.d.documentVersions))
					blocked = updates("rollbackCannotRead");
				else canRollback = true;
			}
			this.set({
				...patch,
				canRollback,
				rollbackBlocked: blocked && logText([blocked]),
				rollbackBlockedSays: blocked,
			});
		} catch (error) {
			this.d.log.warn("Could not read the system helper's update state", {
				error: (error as Error).message,
			});
		}
	}

	async check(): Promise<UpdatesState> {
		if (this.state.busy) return this.status();
		this.set({
			busy: true,
			phase: "checking",
			problem: undefined,
			problemSays: undefined,
		});
		let found = false;
		try {
			const release = await this.latest();
			const newer =
				!!release &&
				compareReleaseVersions(release.version, this.d.installed) > 0;
			this.release = newer ? release : null;
			this.set({
				checkedAt: this.now(),
				available: newer,
				version: newer ? release.version : undefined,
				notes: newer ? release.notes.slice(0, 20_000) : undefined,
				sizeBytes: undefined,
				downloaded: false,
				canInstall: false,
			});
			if (newer) {
				found = true;
				// Say now what would stop an install, before anyone asks for one.
				const wanted = this.wanted(release);
				this.set({
					sizeBytes: release.assets.get(wanted.file)!.size || undefined,
					downloaded: await this.have(wanted),
					canInstall: !!this.d.helper,
				});
			}
		} catch (error) {
			this.d.log.warn(
				found ? "This hub cannot install the update" : "Update check failed",
				{ error: (error as Error).message },
			);
			this.set({ checkedAt: this.now(), ...problemOf(error) });
		} finally {
			this.set({ busy: false, phase: undefined });
		}
		await this.refreshHelper();
		return this.status();
	}

	private async latest(): Promise<Release | null> {
		const repository = this.d.repository();
		if (!REPOSITORY.test(repository)) throw fail("badRepository");
		const r = await this.fetch(`${API}/repos/${repository}/releases/latest`, {
			headers: this.headers("application/vnd.github+json"),
			signal: AbortSignal.timeout(30_000),
		});
		if (r.status === 404) {
			// GitHub answers 404 for a private repository without a token, as for one with none.
			if (!this.d.token()) throw fail("noRelease", { repository });
			return null;
		}
		if (r.status === 401 || r.status === 403) throw fail("tokenRefused");
		if (!r.ok) throw fail("httpStatus", { status: r.status });
		const body = (await r.json()) as {
			tag_name?: string;
			body?: string;
			draft?: boolean;
			prerelease?: boolean;
			assets?: Array<{ id: number; name: string; size?: number }>;
		};
		// Tags cannot hold "~": v1.2.0-rc1 is version 1.2.0~rc1.
		const version = String(body.tag_name ?? "")
			.replace(/^v/, "")
			.replace("-", "~");
		if (!VERSION_PATTERN.test(version) || body.draft || body.prerelease)
			return null;
		return {
			version,
			notes: String(body.body ?? ""),
			assets: new Map(
				(body.assets ?? []).map((a) => [
					a.name,
					{ id: a.id, size: Number(a.size) || 0 },
				]),
			),
		};
	}

	/** Download one asset to a file; GitHub redirects to storage, which gets no token. */
	private async asset(
		id: number,
		path: string,
		progress: (received: number) => void,
	): Promise<void> {
		let r = await this.fetch(
			`${API}/repos/${this.d.repository()}/releases/assets/${id}`,
			{
				headers: this.headers("application/octet-stream"),
				redirect: "manual",
				signal: AbortSignal.timeout(10 * 60_000),
			},
		);
		if (r.status >= 300 && r.status < 400) {
			const location = r.headers.get("location");
			if (!location) throw fail("noLocation");
			r = await this.fetch(location, {
				headers: { "User-Agent": "skyhold-updater" },
				signal: AbortSignal.timeout(10 * 60_000),
			});
		}
		if (!r.ok) throw fail("downloadFailed", { status: r.status });
		const file = await open(path, "w");
		try {
			let received = 0;
			for await (const chunk of r.body ?? []) {
				await file.writeFile(chunk);
				progress((received += chunk.byteLength));
			}
		} finally {
			await file.close();
		}
	}

	/** What to fetch of this release, or why this hub cannot install it. */
	private wanted(release: Release): Wanted {
		if (!this.d.arch) throw fail("noArchitecture");
		const publicKeyPem = this.d.publicKey();
		if (!publicKeyPem) throw fail("noKey", { version: release.version });
		const file = packageName(release.version, this.d.arch);
		const names = [file, "SHA256SUMS", "SHA256SUMS.sig"];
		for (const n of names)
			if (!release.assets.has(n)) throw fail("missingAsset", { file: n });
		return {
			version: release.version,
			dir: join(this.d.updatesDir, release.version),
			file,
			names,
			publicKeyPem,
		};
	}

	/** Every file is here. The signature is fetched last, so a cut-off download is not whole. */
	private async have(w: Wanted): Promise<boolean> {
		const files = await readdir(w.dir).catch(() => [] as string[]);
		return w.names.every((n) => files.includes(n));
	}

	private async download(release: Release): Promise<void> {
		const w = this.wanted(release);
		const { dir, file, publicKeyPem } = w;
		if (!(await this.have(w))) {
			this.set({ phase: "downloading", receivedBytes: 0 });
			await mkdir(dir, { recursive: true, mode: 0o750 });
			let last = -Infinity;
			const size = release.assets.get(file)!.size;
			for (const n of w.names)
				await this.asset(
					release.assets.get(n)!.id,
					join(dir, n),
					(receivedBytes) => {
						const at = performance.now();
						if (n !== file) return;
						if (receivedBytes < size && at - last < PROGRESS_MS) return;
						last = at;
						this.set({ receivedBytes });
					},
				);
		}
		this.set({ phase: "verifying", receivedBytes: undefined });
		try {
			await verifyPackage({
				sums: readFileSync(join(dir, "SHA256SUMS")),
				signature: readFileSync(join(dir, "SHA256SUMS.sig")),
				publicKeyPem,
				packagePath: join(dir, file),
				packageFile: file,
			});
		} catch (error) {
			await rm(dir, { recursive: true, force: true });
			this.set({ downloaded: false });
			if (error instanceof VerifyError)
				throw new ExplainedError(
					updates("verifyFailed"),
					`The downloaded update failed its check: ${error.message}`,
				);
			throw error;
		}
		this.d.log.info("Update downloaded and verified", {
			version: release.version,
		});
		this.set({ downloaded: true });
		await this.prune(release.version);
	}

	/** Keep the new release, and the installed and previous ones (rollback reads its field). */
	private async prune(keep: string): Promise<void> {
		const keepAlso = [this.d.installed, this.state.previous].filter(
			Boolean,
		) as string[];
		for (const n of await readdir(this.d.updatesDir).catch(
			() => [] as string[],
		))
			if (n !== keep && !keepAlso.includes(n))
				await rm(join(this.d.updatesDir, n), { recursive: true, force: true });
	}

	async install(): Promise<void> {
		if (!this.d.helper) throw fail("installNeedsHelper");
		if (this.state.busy) throw fail("busy");
		const release = this.release;
		if (!release || !this.state.canInstall) throw fail("notReady");
		this.set({ busy: true, problem: undefined, problemSays: undefined });
		// Know the kept earlier version first, so the clean-up after a download keeps it.
		await this.refreshHelper();
		try {
			await this.download(release);
		} catch (error) {
			this.d.log.warn("Update download failed", {
				error: (error as Error).message,
			});
			this.set({
				busy: false,
				phase: undefined,
				receivedBytes: undefined,
				...problemOf(error),
			});
			throw error;
		}
		this.d.log.warn("Installing a Skyhold update", {
			version: release.version,
		});
		// The package's maintainer scripts restart the kiosk; the result is kept by the helper.
		await this.replace("installing", "update.install", {
			version: release.version,
		});
	}

	/** Have the helper put another version in place, which restarts this process. */
	private async replace(
		phase: "installing" | "rollingBack",
		op: "update.install" | "update.rollback",
		args: Record<string, unknown>,
	): Promise<void> {
		this.set({ busy: true, phase });
		const undo = this.d.beforeRestart?.();
		try {
			await this.d.helper!.call(op, args, 25 * 60_000);
		} catch (error) {
			// Without an answer the helper may still be working, so the restart may still come.
			if (
				error instanceof HelperCallError &&
				!["unavailable", "timeout"].includes(error.code)
			)
				undo?.();
			throw error;
		} finally {
			this.set({ busy: false, phase: undefined });
			await this.refreshHelper();
		}
	}

	async rollback(): Promise<void> {
		if (!this.d.helper) throw fail("rollbackNeedsHelper");
		if (this.state.busy) throw fail("busy");
		this.d.log.warn("Rolling Skyhold back", { to: this.state.previous });
		await this.replace("rollingBack", "update.rollback", {});
	}

	/** Daily checks, and installing in the configured quiet hour (`HH`, local time). */
	schedule(quietHour: number | null): () => void {
		let lastCheck = 0;
		const tick = () => {
			const at = this.now();
			if (at - lastCheck >= 24 * 60 * 60_000) {
				lastCheck = at;
				void this.check();
			}
			if (
				quietHour !== null &&
				this.state.canInstall &&
				!this.state.busy &&
				!this.d.isSkipped?.(this.state.version ?? "") &&
				new Date(at).getHours() === quietHour
			)
				void this.install().catch((e) =>
					this.d.log.warn("Quiet-hour install failed", {
						error: (e as Error).message,
					}),
				);
		};
		const first = setTimeout(tick, 60_000);
		const every = setInterval(tick, 15 * 60_000);
		first.unref?.();
		every.unref?.();
		return () => {
			clearTimeout(first);
			clearInterval(every);
		};
	}
}
