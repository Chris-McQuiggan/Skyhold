import { gzipSync } from "node:zlib";
import {
	CommandError,
	LOG_LEVELS,
	redact,
	saysOf,
	type LogEntry,
} from "@skyhold/core";
import { DEFAULT_UPDATE_REPOSITORY } from "../../config";
import type { Download, LogsFilter } from "../contract";
import { AdminError, api, notAvailable, passOn } from "../errors";
import type { AdminServices } from "../services";
import { KIOSK_EDITABLE } from "@skyhold/system/protocol";
import { HelperCallError } from "../../system/helper-client";
import {
	currentConfig,
	INSTANCE,
	isHidden,
	NONE,
	obj,
	stoppedInstances,
	type OperationDeps,
	type OperationTable,
	type OpContext,
} from "./common";

/** Where updates come from: the configured repository, and the one the hub uses without it. */
function withSource<T extends object>(services: AdminServices, status: T) {
	return {
		...status,
		repository:
			currentConfig(services).updates?.repository ?? DEFAULT_UPDATE_REPOSITORY,
		defaultRepository: DEFAULT_UPDATE_REPOSITORY,
	};
}

/** Run a system helper call, with its refusals (a package that fails its check) as admin errors. */
async function helperCall<T>(fn: () => Promise<T>): Promise<T> {
	try {
		return await fn();
	} catch (error) {
		if (error instanceof HelperCallError)
			throw passOn(
				error.code,
				error,
				error.code === "unavailable" || error.code === "timeout" ? 503 : 400,
			);
		// The updater's own problems, such as a download that failed.
		if (saysOf(error)) throw passOn("update-failed", error);
		throw error;
	}
}

/** Run a kiosk settings call, with the helper's refusals as admin errors. */
async function kioskCall<T>(
	services: AdminServices,
	fn: (k: NonNullable<AdminServices["kiosk"]>) => Promise<T>,
): Promise<T> {
	if (!services.kiosk) throw notAvailable("kiosk");
	return helperCall(() => fn(services.kiosk!));
}

function backupError(error: unknown): never {
	const code = (error as { code?: string }).code;
	if ((error as Error)?.name === "BackupError" && code)
		throw passOn(code, error, code === "too-large" ? 413 : 400);
	throw error;
}

/** The filter `logs.read` and `logs.export` take. */
const LOGS_FILTER = obj({
	level: { type: "string", enum: [...LOG_LEVELS] },
	scope: { type: "string", maxLength: 64 },
	text: { type: "string", maxLength: 200 },
});

function filterLogs(entries: readonly LogEntry[], f: LogsFilter): LogEntry[] {
	const min = f.level ? LOG_LEVELS.indexOf(f.level) : 0;
	const text = f.text?.toLowerCase();
	return entries.filter(
		(e) =>
			LOG_LEVELS.indexOf(e.level) >= min &&
			(!f.scope || e.scope.startsWith(f.scope)) &&
			(!text ||
				e.message.toLowerCase().includes(text) ||
				JSON.stringify(e.data ?? "")
					.toLowerCase()
					.includes(text)),
	);
}

/** Journal lines go through the same redaction as log data before they leave the hub. */
function redactLine(line: string): string {
	return line.replace(
		/((?:pass(?:word|phrase)?|secret|token|api[-_]?key|authorization)["']?\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi,
		"$1[redacted]",
	);
}

/** A diagnostics bundle (admin remote design "System"): redacted, gzipped JSON. */
export function diagnosticsBundle(parts: Record<string, unknown>): Buffer {
	return gzipSync(JSON.stringify(redact(parts), null, 1));
}

/** Plugins, updates, the host and kiosk, health and logs, downloads, backup and storage. */
export function systemOperations({ services, internals }: OperationDeps) {
	return {
		// --- Plugins -------------------------------------------------------------------------
		"plugins.list": {
			args: NONE,
			audit: false,
			run: () =>
				services.plugins
					.statuses()
					.filter((s) => !isHidden(services, s.pluginId)),
		},
		"plugins.restart": {
			args: obj({ instanceId: INSTANCE }, ["instanceId"]),
			run: async ({ instanceId }: { instanceId: string }, ctx) => {
				ctx.detail = instanceId;
				const p = services
					.runningConfig()
					.plugins?.find((x) => x.instanceId === instanceId);
				if (p && isHidden(services, p.plugin))
					throw new AdminError("not-found", api("noInstance"), 404);
				try {
					await services.plugins.restart(instanceId);
				} catch {
					throw new AdminError("not-found", api("noInstance"), 404);
				}
			},
		},
		// --- Updates (ADR-026) ---------------------------------------------------------------
		"updates.status": {
			args: NONE,
			audit: false,
			run: async () =>
				withSource(services, await services.system.updatesStatus()),
		},
		"updates.check": {
			args: NONE,
			audit: false,
			run: async () =>
				withSource(services, await services.system.checkUpdates()),
		},
		"updates.install": {
			args: NONE,
			reauth: true,
			run: async () => {
				if (!services.system.installUpdate) throw notAvailable("install");
				const install = services.system.installUpdate;
				await helperCall(() => install());
			},
		},
		"updates.skip": {
			args: obj(
				{
					version: { type: "string", minLength: 1, maxLength: 64 },
					skip: { type: "boolean" },
				},
				["version", "skip"],
			),
			run: async (
				{ version, skip }: { version: string; skip: boolean },
				ctx,
			) => {
				if (!services.system.skipUpdate) throw notAvailable("install");
				ctx.detail = `${skip ? "skipped" : "no longer skipped"} ${version}`;
				try {
					services.system.skipUpdate(version, skip);
				} catch (error) {
					if (error instanceof CommandError)
						throw new AdminError("not-found", api("updateNotOffered"), 409);
					throw error;
				}
				return withSource(services, await services.system.updatesStatus());
			},
		},
		"updates.rollback": {
			args: NONE,
			reauth: true,
			run: async () => {
				if (!services.system.rollback) throw notAvailable("rollback");
				const rollback = services.system.rollback;
				await helperCall(() => rollback());
			},
		},
		// --- System --------------------------------------------------------------------------
		"system.restart": {
			args: NONE,
			reauth: true,
			run: () => {
				// Answer first; the restart ends this process.
				setTimeout(() => void services.system.restartHub(), 500);
				return { restarting: true };
			},
		},
		// The operating system's own updates (unattended-upgrades) and whether a reboot is needed.
		"osUpdates.read": {
			args: NONE,
			audit: false,
			run: async () => {
				if (!services.system.osUpdates) throw notAvailable("osUpdates");
				return {
					...(await services.system.osUpdates()),
					canReboot: !!services.system.reboot,
				};
			},
		},
		"system.reboot": {
			args: NONE,
			reauth: true,
			run: async () => {
				if (!services.system.reboot) throw notAvailable("reboot");
				const reboot = services.system.reboot;
				setTimeout(() => void reboot(), 500);
				return { rebooting: true };
			},
		},
		// --- Kiosk settings (ADR-032) --------------------------------------------
		"kiosk.read": {
			args: NONE,
			audit: false,
			run: () => kioskCall(services, (k) => k.read()),
		},
		"kiosk.apply": {
			args: obj(
				{
					set: {
						type: "object",
						additionalProperties: false,
						properties: Object.fromEntries(
							KIOSK_EDITABLE.map((k) => [
								k,
								{ type: ["string", "null"], maxLength: 128 },
							]),
						),
					},
				},
				["set"],
			),
			// The wrong GPU stops sway, and with it the hub and this remote, until the revert.
			reauth: (args) => Object.hasOwn(args.set ?? {}, "WLR_DRM_DEVICES"),
			run: async (
				{ set }: { set: Record<string, string | null> },
				ctx: OpContext,
			) => {
				const trial = await kioskCall(services, (k) => k.apply(set));
				ctx.detail = trial.changes
					.map((c) => `${c.key} ${c.from ?? "unset"} -> ${c.to ?? "unset"}`)
					.join("; ")
					.slice(0, 500);
				return trial;
			},
		},
		"kiosk.confirm": {
			args: NONE,
			run: () => kioskCall(services, (k) => k.confirm()),
		},
		"kiosk.revert": {
			args: NONE,
			run: () => kioskCall(services, (k) => k.revert()),
		},
		// --- Observe -------------------------------------------------------------------------
		"health.read": {
			args: NONE,
			audit: false,
			run: async () => ({
				...services.health(),
				plugins: services.plugins.statuses(),
				// Configured but not running, so the page can say why (turned off, not started).
				stopped: stoppedInstances(services),
				credentials: services.credentials?.status() ?? null,
				remote: services.remoteState(),
				host: await services.hostStats(),
			}),
		},
		"host.stats": {
			args: NONE,
			audit: false,
			run: () => services.hostStats(),
		},
		"logs.read": {
			args: LOGS_FILTER,
			audit: false,
			run: (f: LogsFilter) => filterLogs(services.logs.list(), f),
		},
		"logs.journal": {
			args: obj({ since: { type: "integer", minimum: 0 } }, ["since"]),
			audit: false,
			run: async ({ since }: { since: number }) => {
				if (!services.system.journal) throw notAvailable("journal");
				const lines = await services.system.journal(since);
				return lines.slice(-5000).map((l) => String(redactLine(l)));
			},
		},
		"audit.list": {
			args: obj({ limit: { type: "integer", minimum: 1, maximum: 1000 } }),
			audit: false,
			run: ({ limit }: { limit?: number }) => internals.audit.list(limit),
		},
		// --- Export --------------------------------------------------------------------------
		"logs.export": {
			args: LOGS_FILTER,
			audit: false,
			run: (f: LogsFilter): Download => ({
				download: {
					filename: `skyhold-log-${Date.now()}.jsonl`,
					contentType: "application/x-ndjson",
					body: Buffer.from(
						filterLogs(services.logs.list(), f)
							.map((e) => JSON.stringify(e))
							.join("\n") + "\n",
					),
				},
			}),
		},
		"diagnostics.export": {
			args: NONE,
			run: async (): Promise<Download> => ({
				download: {
					filename: `skyhold-diagnostics-${Date.now()}.json.gz`,
					contentType: "application/gzip",
					body: await services.diagnostics(),
				},
			}),
		},
		// --- Backup and restore (design 7.4, ADR-014, ADR-031 decision 9) --------------------
		"backup.status": {
			args: NONE,
			audit: false,
			run: () => services.backup.status(),
		},
		"backup.export": {
			args: obj({ passphrase: { type: "string", maxLength: 256 } }),
			reauth: true,
			run: async (
				{ passphrase }: { passphrase?: string },
				ctx,
			): Promise<Download> => {
				const withSecrets = !!passphrase;
				const file = await services.backup
					.export(passphrase || undefined)
					.catch(backupError);
				ctx.detail = withSecrets ? "with credentials" : "without credentials";
				return {
					download: {
						filename: file.filename,
						contentType: "application/gzip",
						body: file.body,
					},
				};
			},
		},
		"backup.restore": {
			args: obj(
				{
					uploadId: { type: "string", pattern: "^[A-Za-z0-9_-]{8,64}$" },
					passphrase: { type: "string", maxLength: 256 },
					withoutCredentials: { type: "boolean" },
				},
				["uploadId"],
			),
			reauth: true,
			run: async (
				args: {
					uploadId: string;
					passphrase?: string;
					withoutCredentials?: boolean;
				},
				ctx,
			) => {
				const r = await services.backup
					.restore(args.uploadId, {
						...(args.passphrase ? { passphrase: args.passphrase } : {}),
						...(args.withoutCredentials ? { withoutCredentials: true } : {}),
					})
					.catch(backupError);
				ctx.detail = args.withoutCredentials
					? "without credentials"
					: "restored";
				return r;
			},
		},
		"backup.undoRestore": {
			args: NONE,
			reauth: true,
			run: () => services.backup.undo().catch(backupError),
		},
		// --- Storage -------------------------------------------------------------------------
		"storage.summary": {
			args: NONE,
			audit: false,
			run: () => services.storage.summary(),
		},
		"storage.clearUpdates": {
			args: NONE,
			run: async () => {
				if (!services.storage.clearUpdates) throw notAvailable("downloads");
				return { removed: await services.storage.clearUpdates() };
			},
		},
		"storage.pruneConfigHistory": {
			args: obj({ keep: { type: "integer", minimum: 0, maximum: 5 } }, [
				"keep",
			]),
			run: ({ keep }: { keep: number }, ctx) => {
				const removed = services.configFile.prune(keep);
				ctx.detail = `removed ${removed}`;
				return { removed };
			},
		},
		"storage.compactDatabase": {
			args: NONE,
			run: () => services.storage.compactDatabase(),
		},
	} satisfies Partial<OperationTable>;
}
