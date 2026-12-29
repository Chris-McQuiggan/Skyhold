/**
 * Pairing codes (ADR-035): one line that a service shows once and an administrator pastes, instead
 * of an address, a fingerprint and a key typed one by one. A manifest's `pairing` says what one
 * looks like: a prefix, then JSON in base64url whose fields are settings and one key.
 */
import { isObj } from "./check";

export interface ManifestPairing {
	/** What a code starts with, such as `service:`. */
	prefix: string;
	/** The settings a code fills in: each a field of the same name. */
	settings: string[];
	/** The key it holds: the field, and the credential, of that name. */
	key: string;
}

export type PairingCode =
	| { ok: true; settings: Record<string, string>; key: string }
	/** `other`: not one of this service's codes. `incomplete`: one with a part missing. */
	| { ok: false; problem: "other" | "incomplete" };

/** The longest code read; a code is a few hundred characters. */
const MAX_LENGTH = 8_192;

/** Take a pasted code apart. Spaces and line breaks in it do not matter. */
export function readPairingCode(
	pairing: ManifestPairing,
	pasted: string,
): PairingCode {
	const code = pasted.replace(/\s+/g, "");
	if (!code.startsWith(pairing.prefix) || code.length > MAX_LENGTH)
		return { ok: false, problem: "other" };
	const incomplete: PairingCode = { ok: false, problem: "incomplete" };
	let fields: unknown;
	try {
		const text = code
			.slice(pairing.prefix.length)
			.replaceAll("-", "+")
			.replaceAll("_", "/");
		const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
		fields = JSON.parse(
			new TextDecoder("utf-8", { fatal: true }).decode(bytes),
		);
	} catch {
		return incomplete;
	}
	if (!isObj(fields)) return incomplete;
	const part = (name: string) => {
		const value = fields[name];
		return typeof value === "string" && value ? value : undefined;
	};
	const settings: Record<string, string> = {};
	for (const name of pairing.settings) {
		const value = part(name);
		if (!value) return incomplete;
		settings[name] = value;
	}
	const key = part(pairing.key);
	return key ? { ok: true, settings, key } : incomplete;
}
