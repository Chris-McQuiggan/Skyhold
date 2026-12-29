import { trimTrailingSlashes } from "@skyhold/sdk";

/** The instance's settings, both from the pairing code (docs/plugins/seneschal.md). */
export interface Settings {
	/** Seneschal's own address, such as `wss://seneschal.example:8765`. */
	url: string;
	/** SHA-256 of its certificate: only the server with that one is sent anything. */
	fingerprint: string;
}

const ADDRESS = /^wss:\/\/[^\s/?#@]+$/;
const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/i;

export function parseSettings(raw: Record<string, unknown>): Settings {
	const url = trimTrailingSlashes(String(raw.url ?? ""));
	if (!ADDRESS.test(url))
		throw new Error(
			"settings.url must be a wss address, as in the pairing code",
		);
	const fingerprint = String(raw.fingerprint ?? "");
	if (!FINGERPRINT.test(fingerprint))
		throw new Error(
			"settings.fingerprint must be a SHA-256 fingerprint, as in the pairing code",
		);
	return { url, fingerprint };
}
