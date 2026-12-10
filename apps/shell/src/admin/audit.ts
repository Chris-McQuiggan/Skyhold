/**
 * Admin audit log (admin remote design "Audit log"): time, source address, operation and outcome
 * of each sign-in, change and system action, kept in the database, newest 1 000 only. Records
 * never contain a secret: configuration saves list the changed paths, never values.
 */
import type { DocumentStore } from "@skyhold/core";
import type { AuditRecord } from "./contract";

export const AUDIT_DOC = "admin.audit";
export const AUDIT_LIMIT = 1000;

export class AuditLog {
	private records: AuditRecord[];

	constructor(
		private readonly documents: DocumentStore,
		private readonly now: () => number = Date.now,
		private readonly onRecord?: (record: AuditRecord) => void,
	) {
		const saved = documents.read<{ records?: AuditRecord[] }>(AUDIT_DOC)?.value;
		this.records = Array.isArray(saved?.records) ? saved.records : [];
	}

	add(entry: Omit<AuditRecord, "at">): void {
		const record: AuditRecord = { at: this.now(), ...entry };
		if (record.detail !== undefined)
			record.detail = record.detail.slice(0, 500);
		this.records.push(record);
		if (this.records.length > AUDIT_LIMIT)
			this.records.splice(0, this.records.length - AUDIT_LIMIT);
		try {
			this.documents.write(AUDIT_DOC, 1, { records: this.records });
		} catch {
			// The audit log never stops an operation; the record stays in memory.
		}
		this.onRecord?.(record);
	}

	/** Newest first. */
	list(limit = AUDIT_LIMIT): AuditRecord[] {
		return this.records.slice(-limit).reverse();
	}
}
