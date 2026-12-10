/**
 * Backup and restore (design 7.4, ADR-014, ADR-031 decision 9). A backup is one gzipped JSON file:
 *
 * - `documents`: the household's settings, layouts and photo settings from the database (ADR-009).
 * - `config`: the text of config.jsonc (plugin instances and their settings; never secrets).
 * - `sealed` (only with a backup passphrase): credentials, the settings PIN hash and the admin
 *   account hash, sealed with scrypt and AES-256-GCM (ADR-014). Without a passphrase none of
 *   these is included.
 *
 * Never in a backup: web widget partitions (ADR-014), the audit log, the plaintext
 * acknowledgement, running timers, and host files (TLS, secrets.env).
 *
 * A restore never replaces the current `admin` section of config.jsonc, the admin account, web
 * widget sessions or host files. Before it changes anything, the hub keeps a safety copy that
 * `undo` puts back. Whole-file replacement (the database) happens at the next start, before the
 * database is opened.
 */
import { gunzipSync, gzipSync } from "node:zlib";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { DocumentStore } from "@skyhold/core";
import { parseJsonc, type HostConfig } from "./config";
import { isObject } from "./json";
import {
	checkPassphrase,
	openCredentials,
	sealCredentials,
	type SealedCredentials,
} from "./credentials/backup";
import type { BackupSummary } from "./admin/contract";

export const BACKUP_FORMAT = "skyhold-backup";
export const BACKUP_VERSION = 1;
export const MAX_BACKUP_BYTES = 100 * 1024 * 1024;
/** Database documents a backup carries in the clear. */
export const PLAIN_DOCUMENTS = ["settings", "widgets", "photos"] as const;
/** Database documents a backup carries only inside the sealed part. */
export const SEALED_DOCUMENTS = ["pin", "admin"] as const;
export const SAFETY_DIR = "restore-backup";
export const SAFETY_KEEP = 2;
const UNDO_MARKER = "undo-pending.json";

export interface BackupFile {
	format: typeof BACKUP_FORMAT;
	version: number;
	createdAt: number;
	appVersion: string;
	instanceId: string;
	hostname: string;
	documents: Record<string, { schemaVersion: number; value: unknown }>;
	config: string | null;
	sealed: SealedCredentials | null;
}

/**
 * A backup file as `parseBackup` returns it. Restore relies on the fields it checks; the others
 * are only shown, and `sealed` is checked when it is opened.
 */
export interface ParsedBackup {
	format: typeof BACKUP_FORMAT;
	version: number;
	createdAt: unknown;
	appVersion: unknown;
	instanceId: unknown;
	hostname: unknown;
	documents: BackupFile["documents"];
	config: string | null;
	sealed: unknown;
}

/** What the sealed part holds once opened. */
export interface SealedContents {
	credentials: Record<string, { value: string; at: number }>;
	documents: Record<string, { schemaVersion: number; value: unknown }>;
}

export class BackupError extends Error {
	constructor(
		readonly code:
			| "not-a-backup"
			| "newer-version"
			| "too-large"
			| "invalid"
			| "wrong-passphrase"
			| "passphrase",
		message: string,
	) {
		super(message);
		this.name = "BackupError";
	}
}

/** Compare dotted versions numerically; pre-release tags are ignored. */
export function compareVersions(a: string, b: string): number {
	const parts = (v: string) =>
		v
			.split("-")[0]!
			.split(".")
			.map((n) => Number(n) || 0);
	const x = parts(a);
	const y = parts(b);
	for (let i = 0; i < Math.max(x.length, y.length); i++) {
		const d = (x[i] ?? 0) - (y[i] ?? 0);
		if (d) return Math.sign(d);
	}
	return 0;
}

export async function createBackup(input: {
	documents: DocumentStore;
	configText: string | null;
	credentials: Record<string, { value: string; at: number }>;
	passphrase?: string;
	appVersion: string;
	instanceId: string;
	hostname: string;
	now?: number;
}): Promise<Buffer> {
	const pick = (keys: readonly string[]) => {
		const out: BackupFile["documents"] = {};
		for (const key of keys) {
			const doc = input.documents.read(key);
			if (doc)
				out[key] = { schemaVersion: doc.schemaVersion, value: doc.value };
		}
		return out;
	};
	let sealed: SealedCredentials | null = null;
	if (input.passphrase !== undefined && input.passphrase !== "") {
		const problem = checkPassphrase(input.passphrase);
		if (problem) throw new BackupError("passphrase", problem);
		const contents: SealedContents = {
			credentials: input.credentials,
			documents: pick(SEALED_DOCUMENTS),
		};
		sealed = await sealCredentials(
			contents as unknown as Record<string, unknown>,
			input.passphrase,
		);
	}
	const file: BackupFile = {
		format: BACKUP_FORMAT,
		version: BACKUP_VERSION,
		createdAt: input.now ?? Date.now(),
		appVersion: input.appVersion,
		instanceId: input.instanceId,
		hostname: input.hostname,
		documents: pick(PLAIN_DOCUMENTS),
		config: input.configText,
		sealed,
	};
	return gzipSync(JSON.stringify(file));
}

/** Read and check a backup: format, size, versions. Nothing is changed. */
export function parseBackup(
	data: Uint8Array,
	current: {
		appVersion: string;
		documentVersions: Readonly<Record<string, number>>;
	},
): ParsedBackup {
	if (data.byteLength > MAX_BACKUP_BYTES)
		throw new BackupError("too-large", "A backup file is at most 100 MB");
	let parsed: unknown;
	try {
		parsed = JSON.parse(
			gunzipSync(data, { maxOutputLength: 4 * MAX_BACKUP_BYTES }).toString(
				"utf8",
			),
		);
	} catch {
		throw new BackupError("not-a-backup", "This is not a Skyhold backup file");
	}
	const file = isObject(parsed) ? parsed : {};
	const { version, appVersion, documents, config } = file;
	if (file.format !== BACKUP_FORMAT || typeof version !== "number")
		throw new BackupError("not-a-backup", "This is not a Skyhold backup file");
	if (version > BACKUP_VERSION)
		throw new BackupError(
			"newer-version",
			"This backup was made by a newer Skyhold; update this hub first",
		);
	if (
		typeof appVersion === "string" &&
		compareVersions(appVersion, current.appVersion) > 0
	)
		throw new BackupError(
			"newer-version",
			`This backup was made by Skyhold ${appVersion.slice(0, 20)}, newer than this hub's ${current.appVersion}; update this hub first`,
		);
	if (!documents || typeof documents !== "object")
		throw new BackupError("invalid", "The backup's settings are missing");
	const checked: ParsedBackup["documents"] = {};
	for (const [key, doc] of Object.entries(documents)) {
		if (!(PLAIN_DOCUMENTS as readonly string[]).includes(key))
			throw new BackupError(
				"invalid",
				`The backup holds an unexpected part (${key.slice(0, 40)})`,
			);
		const known = current.documentVersions[key];
		const { schemaVersion, value } = isObject(doc) ? doc : {};
		if (
			known === undefined ||
			typeof schemaVersion !== "number" ||
			schemaVersion > known
		)
			throw new BackupError(
				"newer-version",
				"This backup holds data from a newer Skyhold; update this hub first",
			);
		checked[key] = { schemaVersion, value };
	}
	if (config !== null && typeof config !== "string")
		throw new BackupError("invalid", "The backup's configuration is not valid");
	return {
		format: BACKUP_FORMAT,
		version,
		createdAt: file.createdAt,
		appVersion,
		instanceId: file.instanceId,
		hostname: file.hostname,
		documents: checked,
		config,
		sealed: file.sealed,
	};
}

export function summarise(file: ParsedBackup): BackupSummary {
	let instances = 0;
	if (file.config) {
		try {
			const config = parseJsonc(file.config);
			if (isObject(config) && Array.isArray(config.plugins))
				instances = config.plugins.length;
		} catch {
			instances = 0;
		}
	}
	return {
		createdAt: Number(file.createdAt) || 0,
		appVersion: String(file.appVersion).slice(0, 40),
		instanceId: String(file.instanceId).slice(0, 64),
		hostname: String(file.hostname).slice(0, 64),
		settings: !!file.documents.settings,
		layouts: !!file.documents.widgets,
		pluginInstances: instances,
		credentialsIncluded: file.sealed !== null,
	};
}

export async function openSealed(
	file: ParsedBackup,
	passphrase: string,
	documentVersions: Readonly<Record<string, number>>,
): Promise<SealedContents> {
	if (!file.sealed) return { credentials: {}, documents: {} };
	let opened: Record<string, unknown>;
	try {
		opened = await openCredentials(file.sealed, passphrase);
	} catch (error) {
		if ((error as { code?: string }).code === "wrong-passphrase")
			throw new BackupError(
				"wrong-passphrase",
				"The backup passphrase is not right",
			);
		throw new BackupError("invalid", "The backup's sealed part is not valid");
	}
	const credentials: SealedContents["credentials"] = {};
	if (isObject(opened.credentials))
		for (const [k, e] of Object.entries(opened.credentials))
			if (isObject(e) && typeof e.value === "string")
				credentials[k] = { value: e.value, at: Number(e.at) || 0 };
	const documents: SealedContents["documents"] = {};
	if (isObject(opened.documents))
		for (const [k, d] of Object.entries(opened.documents)) {
			if (!(SEALED_DOCUMENTS as readonly string[]).includes(k)) continue;
			const known = k === "admin" ? 1 : documentVersions[k];
			if (
				known !== undefined &&
				isObject(d) &&
				typeof d.schemaVersion === "number" &&
				d.schemaVersion <= known
			)
				documents[k] = { schemaVersion: d.schemaVersion, value: d.value };
		}
	return { credentials, documents };
}

/**
 * The backup's configuration with this hub's own `admin` section (ADR-031 decision 9), still to
 * be checked with `configProblems`.
 */
export function restoredConfig(
	backupConfig: string | null,
	current: HostConfig,
): Record<string, unknown> | null {
	if (backupConfig === null) return null;
	let parsed: unknown;
	try {
		parsed = parseJsonc(backupConfig);
	} catch {
		throw new BackupError(
			"invalid",
			"The backup's configuration is not valid JSONC",
		);
	}
	// Anything but an object would restore as an empty configuration.
	if (!isObject(parsed))
		throw new BackupError("invalid", "The backup's configuration is not valid");
	const { admin: _ignored, ...rest } = parsed;
	return current.admin ? { ...rest, admin: current.admin } : rest;
}

// ---- Safety copies and undo -----------------------------------------------------------------

const SAFETY_FILES = [
	"skyhold.db",
	"config.jsonc",
	"credentials.bin",
	"credentials.json",
];

/**
 * Copy the current database (consistent, through `backupDb`), config.jsonc and credential store
 * to `restore-backup/<time>/`, keeping the newest two. Returns the copy's directory.
 */
export async function keepSafetyCopy(
	dataDir: string,
	backupDb: (path: string) => Promise<void>,
	now = Date.now(),
): Promise<string> {
	const root = join(dataDir, SAFETY_DIR);
	const dir = join(root, String(now));
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	await backupDb(join(dir, "skyhold.db"));
	for (const f of SAFETY_FILES.slice(1))
		if (existsSync(join(dataDir, f))) cpSync(join(dataDir, f), join(dir, f));
	const copies = readdirSync(root)
		.filter((d) => /^\d+$/.test(d))
		.sort((a, b) => Number(b) - Number(a));
	for (const old of copies.slice(SAFETY_KEEP))
		rmSync(join(root, old), { recursive: true, force: true });
	return dir;
}

export function latestSafetyCopy(
	dataDir: string,
): { dir: string; at: number } | null {
	const root = join(dataDir, SAFETY_DIR);
	if (!existsSync(root)) return null;
	const newest = readdirSync(root)
		.filter((d) => /^\d+$/.test(d))
		.sort((a, b) => Number(b) - Number(a))[0];
	return newest ? { dir: join(root, newest), at: Number(newest) } : null;
}

/** Ask the next start to put the newest safety copy back. */
export function scheduleUndo(dataDir: string): number {
	const copy = latestSafetyCopy(dataDir);
	if (!copy) throw new BackupError("invalid", "There is no restore to undo");
	writeFileSync(
		join(dataDir, SAFETY_DIR, UNDO_MARKER),
		JSON.stringify({ copy: copy.at }),
		{ mode: 0o600 },
	);
	return copy.at;
}

/**
 * At start, before the database opens: if an undo is pending, put the safety copy's files back.
 * Returns what happened, for the log.
 */
export function applyPendingUndo(dataDir: string): string | null {
	const marker = join(dataDir, SAFETY_DIR, UNDO_MARKER);
	if (!existsSync(marker)) return null;
	let at: number;
	try {
		const request = JSON.parse(readFileSync(marker, "utf8")) as {
			copy?: unknown;
		};
		at = Number(request.copy);
	} catch {
		rmSync(marker, { force: true });
		return "An undo request could not be read and was ignored";
	}
	rmSync(marker, { force: true });
	const dir = join(dataDir, SAFETY_DIR, String(at));
	if (!existsSync(join(dir, "skyhold.db")))
		return "The safety copy to undo to is missing";
	for (const suffix of ["-wal", "-shm"])
		rmSync(join(dataDir, `skyhold.db${suffix}`), { force: true });
	for (const f of SAFETY_FILES) {
		const from = join(dir, f);
		const to = join(dataDir, f);
		if (existsSync(from)) {
			cpSync(from, `${to}.undo-tmp`);
			renameSync(`${to}.undo-tmp`, to);
		} else rmSync(to, { force: true });
	}
	return `The restore was undone: the hub is back to the copy from ${new Date(at).toISOString()}`;
}
