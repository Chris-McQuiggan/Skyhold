/**
 * Backup and restore for the admin remote (ADR-031 "Restoring a backup"). Upload and check first,
 * then restore: everything that can fail without changing anything (format, versions, the
 * passphrase, the restored configuration) is checked before the safety copy is taken and the core
 * is stopped. A restore restarts the hub; undo is applied at the next start.
 */
import { randomBytes } from "node:crypto";
import type { DocumentStore, Logger } from "@skyhold/core";
import {
	BackupError,
	createBackup,
	keepSafetyCopy,
	latestSafetyCopy,
	openSealed,
	parseBackup,
	PLAIN_DOCUMENTS,
	restoredConfig,
	scheduleUndo,
	summarise,
	type ParsedBackup,
	type SealedContents,
} from "../backup";
import { configProblems, parseJsonc, type HostConfig } from "../config";
import { ConfigFile } from "../config-file";
import type { CredentialStore } from "../credentials/store";
import type { AdminServices } from "./services";

export interface BackupDeps {
	dataDir: string;
	documents: DocumentStore;
	/** A consistent copy of the database to this path. */
	backupDb(path: string): Promise<void>;
	configFile: ConfigFile;
	credentials: CredentialStore | null;
	appVersion: string;
	instanceId(): string;
	hostname: string;
	documentVersions: Readonly<Record<string, number>>;
	/** Write the core's pending documents, so a backup or safety copy has the latest. */
	flush(): void;
	/** Stop the core so it writes nothing more before the restart. */
	stopCore(): void;
	restartHub(): Promise<void>;
	log: Logger;
	now?: () => number;
	/** Delay before restarting, so the response reaches the browser first. */
	restartDelayMs?: number;
}

const UPLOAD_TTL_MS = 30 * 60_000;

export function backupService(d: BackupDeps): AdminServices["backup"] {
	const now = d.now ?? Date.now;
	let upload: { id: string; file: ParsedBackup; at: number } | null = null;
	const restartSoon = () =>
		setTimeout(() => void d.restartHub(), d.restartDelayMs ?? 500);
	const currentConfig = (): HostConfig => {
		const snap = d.configFile.read();
		if (!snap.exists) return {};
		try {
			return parseJsonc(snap.text) as HostConfig;
		} catch {
			return {};
		}
	};

	return {
		async export(passphrase) {
			d.flush();
			const snap = d.configFile.read();
			const body = await createBackup({
				documents: d.documents,
				configText: snap.exists ? snap.text : null,
				credentials: passphrase ? (d.credentials?.exportEntries() ?? {}) : {},
				...(passphrase ? { passphrase } : {}),
				appVersion: d.appVersion,
				instanceId: d.instanceId(),
				hostname: d.hostname,
				now: now(),
			});
			const stamp = new Intl.DateTimeFormat("en-CA", {
				year: "numeric",
				month: "2-digit",
				day: "2-digit",
			}).format(now());
			return {
				filename: `skyhold-${d.instanceId()}-${stamp}.skybackup`,
				body,
			};
		},

		async inspect(data) {
			const file = parseBackup(data, {
				appVersion: d.appVersion,
				documentVersions: d.documentVersions,
			});
			upload = { id: randomBytes(12).toString("base64url"), file, at: now() };
			return { uploadId: upload.id, summary: summarise(file) };
		},

		async restore(uploadId, options) {
			if (
				!upload ||
				upload.id !== uploadId ||
				now() - upload.at > UPLOAD_TTL_MS
			)
				throw new BackupError("invalid", "Upload the backup file again");
			const file = upload.file;
			let sealed: SealedContents | null = null;
			if (file.sealed && !options.withoutCredentials) {
				if (!options.passphrase)
					throw new BackupError(
						"passphrase",
						"Enter the backup passphrase, or restore without credentials",
					);
				sealed = await openSealed(file, options.passphrase, d.documentVersions);
			}
			if (sealed && Object.keys(sealed.credentials).length && !d.credentials)
				throw new BackupError(
					"invalid",
					"The credential store is not available, so credentials cannot be restored. Restore without credentials",
				);
			const config = restoredConfig(file.config, currentConfig());
			if (config) {
				const problems = configProblems(config);
				if (problems.length)
					throw new BackupError(
						"invalid",
						`The backup's configuration is not valid here: ${problems.slice(0, 3).join("; ")}`,
					);
			}
			d.flush();
			const copy = await keepSafetyCopy(d.dataDir, d.backupDb, now());
			d.log.warn("Restoring a backup from the admin remote", {
				createdAt: file.createdAt,
				safetyCopy: copy,
				credentials: !!sealed,
			});
			upload = null;
			d.stopCore();
			try {
				d.documents.transaction(() => {
					for (const key of PLAIN_DOCUMENTS) {
						const doc = file.documents[key];
						if (doc) d.documents.write(key, doc.schemaVersion, doc.value);
						else d.documents.remove(key);
					}
					if (sealed) {
						const pin = sealed.documents.pin;
						if (pin) d.documents.write("pin", pin.schemaVersion, pin.value);
						else d.documents.remove("pin");
					}
					// Running timers belong to the hub as it was; they are not restored.
					d.documents.remove("timers");
				});
				if (config) {
					const snap = d.configFile.read();
					d.configFile.write(ConfigFile.render(config), snap.revision);
				}
				if (sealed && d.credentials)
					await d.credentials.replaceAll(sealed.credentials);
			} catch (error) {
				d.log.error(
					"Restoring the backup failed; undo puts the safety copy back",
					{
						error,
					},
				);
				restartSoon();
				throw error;
			}
			restartSoon();
			return { restarting: true };
		},

		async undo() {
			scheduleUndo(d.dataDir);
			d.log.warn("Undoing the last restore at the next start");
			d.stopCore();
			restartSoon();
			return { restarting: true };
		},

		status() {
			return { lastSafetyCopyAt: latestSafetyCopy(d.dataDir)?.at ?? null };
		},
	};
}
