/**
 * Errors the admin host returns to the admin server (ADR-031). The code and message are safe to
 * show in the admin GUI; they never contain a password, credential or stored value.
 *
 * Text is a message (ADR-043): a key in the `api` namespace with its params. Its English comes from
 * the shipped en-GB file, `locales/en-GB/api.json`, which the admin console reads too: that English
 * is the error's message, what the audit log records and what the console shows when it has no
 * text for the key. A language pack is laid over the shipped files for display and never changes
 * them, so the log reads the same on every hub.
 */
import {
	catalogueTemplate,
	healthText,
	logTemplate,
	message,
	saysOf,
	type HealthMessage,
	type HealthParam,
	type Translate,
} from "@skyhold/core";
import apiEnGB from "../../locales/en-GB/api.json";

/** A key in the `api` namespace. */
export const api = (key: string, params?: Record<string, HealthParam>) =>
	message(`api.${key}`, params);

const apiTemplate = catalogueTemplate("api", apiEnGB);
// Admin text may hold the hub's health messages (a configuration problem, for one).
const english: Translate = (key, named) =>
	apiTemplate(key, named) ?? logTemplate(key, named);

/** A message in English, from the shipped files only: for the log and as the fallback. */
export const englishOf = (m: HealthMessage): string =>
	healthText(m, english, "en-GB");

export class AdminError extends Error {
	/** What the error says, for the reader's language. */
	readonly says?: HealthMessage;
	constructor(
		readonly code: string,
		/** A message; or English as written, from code that has no key (another module's error). */
		why: HealthMessage | string,
		/** HTTP status for the server to answer with. */
		readonly status = 400,
		readonly details?: Record<string, unknown>,
	) {
		super(typeof why === "string" ? why : englishOf(why));
		this.name = "AdminError";
		if (typeof why !== "string") this.says = why;
	}
}

export const unauthenticated = () =>
	new AdminError("not-signed-in", api("signInFirst"), 401);
export const reauthRequired = () =>
	new AdminError("reauth-required", api("reauth"), 403);
export const passwordChangeRequired = () =>
	new AdminError("password-change-required", api("changeInitialPassword"), 403);
/** `feature` names what is missing: a key in `api.feature`. */
export const notAvailable = (feature: string) =>
	new AdminError(
		"not-available",
		api("notAvailable", { what: api(`feature.${feature}`) }),
		501,
	);

/** A reason for the reader's language, with its English for the log. */
export interface Said {
	text: string;
	says: HealthMessage;
}

export const said = (
	key: string,
	params?: Record<string, HealthParam>,
): Said => {
	const says = api(key, params);
	return { text: englishOf(says), says };
};

/** An AdminError for a refusal described by {@link Said}. */
export const refusal = (code: string, why: Said, status = 400) =>
	new AdminError(code, why.says, status);

/**
 * An AdminError from another module's error, keeping what it says (ADR-043) and its English as
 * written (the system helper's own, for one).
 */
export const passOn = (code: string, error: unknown, status = 400) => {
	const e = new AdminError(code, (error as Error).message, status);
	const says = saysOf(error);
	return says ? Object.assign(e, { says }) : e;
};

/** An admin server protocol error: its code, and the English worded for that code. */
export const protocol = (
	code: string,
	params?: Record<string, HealthParam>,
): { code: string; message: string } => ({
	code,
	message: englishOf(api(`code.${code}`, params)),
});
