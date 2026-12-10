/**
 * Read-only facts the shell reports about the host, for the panel to show (design 9):
 *
 * - `settings.credentials`: how the credential store keeps secrets (ADR-014), so settings can
 *   label unencrypted storage. Never any credential or credential name.
 * - `settings.adminRemote`: the admin remote's state for the buried, read-only page under
 *   Settings › System › Advanced (ADR-031). The panel cannot change it.
 *
 * Only the shell sets these; no command changes them.
 */
import type { StateTree } from "../state";

export interface CredentialStorageState {
	mode: "encrypted" | "plaintext" | "unacknowledged" | "unavailable";
	/** `systemd` (appliance) or `keyring` (desktop) when encrypted. */
	provider: "systemd" | "keyring" | null;
}

export interface AdminRemoteState {
	state: "on" | "off" | "failing";
	/** Why it is off or failing: `no-password`, `disabled`, `port-unavailable`, `certificate`, … */
	reason?: string;
	/** Addresses to open in a browser, for example `https://kitchen.local:8443`. */
	urls: string[];
	/** SHA-256 fingerprint of the certificate, colon-separated hex, when serving HTTPS. */
	fingerprint?: string;
}

export class HostStatusService {
	constructor(private readonly state: StateTree) {
		this.state.set("settings.credentials", null);
		this.state.set("settings.adminRemote", {
			state: "off",
			reason: "not-started",
			urls: [],
		} satisfies AdminRemoteState);
	}

	setCredentials(value: CredentialStorageState): void {
		this.state.set("settings.credentials", value);
	}

	setAdminRemote(value: AdminRemoteState): void {
		this.state.set("settings.adminRemote", value);
	}
}
