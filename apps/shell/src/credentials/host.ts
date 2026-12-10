/**
 * Opens the credential store for the shell and reports its state (ADR-014): the storage mode in
 * `settings.credentials`, shown quietly under Settings › System. Unencrypted or unreadable
 * storage is an administrator's concern, so it is a note on the admin remote's Overview and
 * Credentials pages and a log warning, never a panel health item (ADR-014). The
 * plaintext acknowledgement is kept in the `credentials` database document.
 */
import type { Core, DocumentStore } from "@skyhold/core";
import { selectProvider, type SafeStorageLike } from "./providers";
import { CredentialStore } from "./store";

const ACK_DOC = "credentials";

export async function openCredentialStore(options: {
	dir: string;
	documents: DocumentStore;
	allowPlaintext: boolean;
	safeStorage: SafeStorageLike | null;
	core: Core;
	env?: NodeJS.ProcessEnv;
}): Promise<CredentialStore | null> {
	const { core, documents } = options;
	const log = core.log.child("credentials");
	try {
		const provider = await selectProvider(options.safeStorage, options.env);
		const store = await CredentialStore.open({
			dir: options.dir,
			provider,
			allowPlaintext: options.allowPlaintext,
			acknowledgement: {
				given: () =>
					!!documents.read<{ plaintextAcknowledgedAt?: number }>(ACK_DOC)?.value
						?.plaintextAcknowledgedAt,
				record: () =>
					documents.write(ACK_DOC, 1, { plaintextAcknowledgedAt: Date.now() }),
			},
			warn: (message, data) => log.warn(message, data),
		});
		const report = () => reportCredentialStatus(core, store);
		report();
		store.onChange(report);
		log.info("Credential store opened", {
			mode: store.status().mode,
			provider: provider?.id ?? null,
		});
		return store;
	} catch (error) {
		log.error("Credential store could not be opened", { error });
		core.host.setCredentials({ mode: "unavailable", provider: null });
		return null;
	}
}

export function reportCredentialStatus(
	core: Core,
	store: CredentialStore,
): void {
	const status = store.status();
	core.host.setCredentials({ mode: status.mode, provider: status.provider });
	// Not a panel health item (ADR-014): shown on the admin remote only.
}
