/**
 * Skyhold updates (ADR-026):
 *
 * 2. Check: once a day and on demand, read the configured repository's latest release (GitHub
 *    leaves out drafts and pre-releases), with the read-only token from the credential store when
 *    one is set (a private repository needs one; a public one does not), and compare versions.
 * 3. Download: the package for this architecture, `SHA256SUMS` and `SHA256SUMS.sig` into
 *    `<updates>/<version>/`, then check the Ed25519 signature and the hash. A file that fails is
 *    deleted and the failure reported.
 * 4. Install: the helper's `update.install` (ADR-032), which checks everything again.
 * 5. Rollback: the helper's `update.rollback`, offered only when the kept earlier version declares
 *    it can read today's data versions (the package's `Skyhold-Data-Versions` field).
 * 6. Installing in a quiet hour is a setting, off by default.
 *
 * The token is never logged and is sent only to api.github.com: asset downloads follow GitHub's
 * redirect without it.
 */
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { UpdateController, UpdatesState } from "@skyhold/core";
import { VERSION_PATTERN, type UpdateState } from "@skyhold/system/protocol";
import {
	packageName,
	verifyPackage,
	VerifyError,
} from "@skyhold/system/verify";
import type { HelperClient } from "./helper-client";

/** A GitHub repository, `owner/name`. */
export const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export const RELEASE_KEY_PATH = "/usr/share/skyhold/release-key.pub";
const API = "https://api.github.com";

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
	assets: Map<string, number>;
}

const dpkgField = (deb: string, field: string) =>
	new Promise<string | null>((resolve) =>
		execFile("dpkg-deb", ["-f", deb, field], { timeout: 30_000 }, (e, out) =>
			resolve(e ? null : String(out).trim() || null),
		),
	);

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
			let blocked: string | undefined;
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
				if (!existsSync(deb))
					blocked =
						"The earlier version's package is not on this hub (it was not installed by an update); restore a backup to go back";
				else if (!reads)
					blocked =
						"The earlier version does not say which data it reads; restore a backup to go back";
				else if (!readsAll(reads, this.d.documentVersions))
					blocked =
						"The earlier version cannot read today's data; restore a backup to go back";
				else canRollback = true;
			}
			this.set({ ...patch, canRollback, rollbackBlocked: blocked });
		} catch (error) {
			this.d.log.warn("Could not read the system helper's update state", {
				error: (error as Error).message,
			});
		}
	}

	async check(): Promise<UpdatesState> {
		if (this.state.busy) return this.status();
		this.set({ busy: true, problem: undefined });
		// Know the kept earlier version first, so the clean-up after a download keeps it.
		await this.refreshHelper();
		// The stage a failure is logged under: checking GitHub, or fetching what it found.
		let stage: "check" | "download" = "check";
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
				downloaded: false,
				canInstall: false,
			});
			if (newer) {
				stage = "download";
				await this.download(release);
			}
		} catch (error) {
			const message = (error as Error).message;
			this.d.log.warn(
				stage === "check" ? "Update check failed" : "Update download failed",
				{ error: message },
			);
			this.set({ checkedAt: this.now(), problem: message });
		} finally {
			this.set({ busy: false });
		}
		await this.refreshHelper();
		return this.status();
	}

	private async latest(): Promise<Release | null> {
		const repository = this.d.repository();
		if (!REPOSITORY.test(repository))
			throw new Error("The update repository is not valid");
		const r = await this.fetch(`${API}/repos/${repository}/releases/latest`, {
			headers: this.headers("application/vnd.github+json"),
			signal: AbortSignal.timeout(30_000),
		});
		if (r.status === 404) {
			// GitHub answers 404 for a private repository without a token, as for one with none.
			if (!this.d.token())
				throw new Error(
					`No release found in ${repository}. If the repository is private, set a token for updates`,
				);
			return null;
		}
		if (r.status === 401 || r.status === 403)
			throw new Error("GitHub refused the update token");
		if (!r.ok) throw new Error(`GitHub answered HTTP ${r.status}`);
		const body = (await r.json()) as {
			tag_name?: string;
			body?: string;
			draft?: boolean;
			prerelease?: boolean;
			assets?: Array<{ id: number; name: string }>;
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
			assets: new Map((body.assets ?? []).map((a) => [a.name, a.id])),
		};
	}

	/** Download one asset; GitHub redirects to storage, which gets no token. */
	private async asset(id: number): Promise<Buffer> {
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
			if (!location) throw new Error("GitHub redirected without a location");
			r = await this.fetch(location, {
				headers: { "User-Agent": "skyhold-updater" },
				signal: AbortSignal.timeout(10 * 60_000),
			});
		}
		if (!r.ok)
			throw new Error(`Downloading a release file failed (HTTP ${r.status})`);
		return Buffer.from(await r.arrayBuffer());
	}

	private async download(release: Release): Promise<void> {
		if (!this.d.arch)
			throw new Error("Packages are not built for this architecture");
		const publicKeyPem = this.d.publicKey();
		if (!publicKeyPem)
			throw new Error(
				`Skyhold ${release.version} is available, but this hub cannot verify it, so it is not downloaded: the release signing key that comes with the installed package is missing. When running from source, set SKYHOLD_RELEASE_KEY to a copy of the key.`,
			);
		const file = packageName(release.version, this.d.arch);
		const names = [file, "SHA256SUMS", "SHA256SUMS.sig"];
		for (const n of names)
			if (!release.assets.has(n)) throw new Error(`The release has no ${n}`);
		const dir = join(this.d.updatesDir, release.version);
		await mkdir(dir, { recursive: true, mode: 0o750 });
		const have = (await readdir(dir).catch(() => [] as string[])).filter((n) =>
			names.includes(n),
		);
		if (have.length !== names.length)
			for (const n of names)
				await writeFile(join(dir, n), await this.asset(release.assets.get(n)!));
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
			if (error instanceof VerifyError)
				throw new Error(
					`The downloaded update failed its check: ${error.message}`,
					{ cause: error },
				);
			throw error;
		}
		this.d.log.info("Update downloaded and verified", {
			version: release.version,
		});
		this.set({ downloaded: true, canInstall: !!this.d.helper });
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
		if (!this.d.helper) throw new Error("Installing needs the system helper");
		if (!this.state.version || !this.state.downloaded)
			throw new Error("No verified update is ready to install");
		this.d.log.warn("Installing a Skyhold update", {
			version: this.state.version,
		});
		this.set({ busy: true });
		try {
			// The package's maintainer scripts restart the kiosk; the result is kept by the helper.
			await this.d.helper.call(
				"update.install",
				{ version: this.state.version },
				25 * 60_000,
			);
		} finally {
			this.set({ busy: false });
			await this.refreshHelper();
		}
	}

	async rollback(): Promise<void> {
		if (!this.d.helper) throw new Error("Going back needs the system helper");
		this.d.log.warn("Rolling Skyhold back", { to: this.state.previous });
		this.set({ busy: true });
		try {
			await this.d.helper.call("update.rollback", {}, 25 * 60_000);
		} finally {
			this.set({ busy: false });
			await this.refreshHelper();
		}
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
