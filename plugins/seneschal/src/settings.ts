import { trimTrailingSlashes } from "@skyhold/sdk";

/** An app of one person's, both by their ids: the hub's for the app, Seneschal's for the person. */
export interface Owned {
	app: string;
	person: string;
}

/** The instance's settings (docs/plugins/seneschal.md). The first two are from the pairing code. */
export interface Settings {
	/** Seneschal's own address, such as `wss://seneschal.example:8765`. */
	url: string;
	/** SHA-256 of its certificate: only the server with that one is sent anything. */
	fingerprint: string;
	/** Whose apps they are. An app may be several people's, and a person may have several. */
	people: Owned[];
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
	const people = (Array.isArray(raw.people) ? raw.people : []).map(
		(one: Partial<Record<keyof Owned, unknown>> | null) => ({
			app: String(one?.app ?? ""),
			person: String(one?.person ?? ""),
		}),
	);
	if (people.some(({ app, person }) => !app || !person))
		throw new Error("settings.people must say an app and a person each time");
	return { url, fingerprint, people };
}
