/**
 * The plugin manifest (ADR-035): the `skyhold` block of a plugin's package.json, the one place
 * a plugin declares what it is and may do before any of its code runs. Its JSON Schema is
 * `manifest.schema.json`; `validateManifest` applies it and the checks a schema cannot express.
 *
 * The host refuses a plugin whose manifest is missing or invalid, or whose `apiVersion` it cannot
 * serve; refuses an instance whose `hello` claims anything outside the manifest
 * (`helloProblems`); and grants an instance only core commands among `commandRequests`.
 */
import { isCapabilityId } from "./capabilities";
import { isObj } from "./check";
import type { NetworkEntry } from "./net";
import type { ManifestPairing } from "./pairing";
import type { CommandDecl, HelloClaims, PluginKind } from "./protocol";
import { SDK_API_MINOR, SDK_API_VERSION } from "./protocol";
import { assertSupportedSchema, type JsonSchema, validate } from "./schema";
import schemaJson from "./manifest.schema.json";

export const MANIFEST_SCHEMA = schemaJson as unknown as JsonSchema;

export interface ManifestHelp {
	text: string;
	/** An https page that says more; absent when the text says it all. */
	url?: string;
}

/** A product with a key (and perhaps a URL) of its own (ADR-031). */
export interface ManifestConnection {
	id: string;
	name: string;
	key: string;
	/** The setting that holds this connection's URL; absent when the URL is fixed. */
	url?: string;
	/** The origin the URL must have (`https://host[:port]`); present exactly when `url` is. */
	origin?: string;
	optional?: boolean;
	/** What it adds, in a few words, such as "National Rail departure boards". */
	purpose?: string;
	/** Where its key and URL come from. */
	help?: ManifestHelp;
}

export interface PluginManifest {
	/** The SDK API it needs: this major version, at least this minor (`SDK_API_MINOR`). */
	apiVersion: { major: number; minor: number };
	/** Capability IDs it may publish. */
	provides?: string[];
	/** Plugin kinds the core acts on (design 5). */
	kinds?: PluginKind[];
	/** Capability queries it answers (ADR-020). */
	queries?: string[];
	/** Commands the core may route to it, its own included (ADR-011, ADR-023). */
	commands?: string[];
	/** Its own commands (ADR-011); each is also in `commands`. */
	commandDecls?: CommandDecl[];
	/**
	 * Grants it may ask for; an administrator grants from these only. Core commands it may
	 * request (design 5.1), where `notify.raise:alarm` and `notify.raise:interrupt` ask for those
	 * urgencies, and `media:unbounded` for unbounded media responses (ADR-019).
	 */
	commandRequests?: string[];
	/** It serves media on the media port (ADR-019). */
	media?: boolean;
	/** It wants the hub player's progress with its items (ADR-030). */
	progress?: boolean;
	/** Key names it reads, the usual one first; empty when it needs none. */
	credentials?: string[];
	/** The pairing code its service shows, which fills in settings and one of its keys. */
	pairing?: ManifestPairing;
	/** What it adds, in a few words. */
	purpose?: string;
	/** Where its key and URL come from. */
	help?: ManifestHelp;
	connections?: ManifestConnection[];
	/**
	 * JSON Schema of an instance's settings (an object with `additionalProperties: false`), in the
	 * validator's subset with its annotations: `title` and `description` label the form,
	 * `default` is what the plugin assumes when a setting is left out, `deprecated` marks one no
	 * longer used, `x-lookup` offers choices from the plugin's `lookup` of that kind, `x-widget`
	 * says what a text is chosen with (`FORM_WIDGETS`), and `x-advanced` folds a setting away. The
	 * admin remote builds the form from it and refuses settings it does not accept.
	 */
	settings?: JsonSchema;
	/**
	 * Hosts it may contact (`net.ts`): host patterns, `{ setting }` for the host of a URL setting,
	 * `lan` and `*`. Absent: none.
	 */
	network?: NetworkEntry[];
	/**
	 * The memory it expects to need, in MB (ADR-035): the host restarts an instance above
	 * `limitMb` and warns above `warnMb`, else above a share of the limit (80% unless the hub
	 * sets another). An administrator may override either for an instance.
	 */
	memory?: { limitMb: number; warnMb?: number };
	/** Languages its own text comes in besides en-GB, each in `locales/<tag>/plugin.json`. */
	locales?: string[];
	/**
	 * Settings a new instance starts with, in config.jsonc form, each equal to what the plugin
	 * assumes when the setting is left out. Never a URL.
	 */
	defaultSettings?: Record<string, unknown>;
	/** Not ready for households: hidden unless config.jsonc turns `experimental` on. */
	experimental?: boolean;
	/** A declarative plugin's web widget declarations (ADR-033), checked again by the core. */
	webWidgets?: Array<Record<string, unknown> & { key: string; name: string }>;
}

/**
 * A valid manifest with the plugin's version (its package.json `version`), or why not.
 * `incompatible`: it needs an SDK API this hub does not have, checked before anything else.
 */
export type ManifestResult =
	| {
			ok: true;
			manifest: PluginManifest;
			version: string;
			/**
			 * Its own text in each of its `locales`, read by the host from
			 * `locales/<tag>/plugin.json` (vue-i18n JSON): `purpose`, `help.text`, and
			 * `settings.<name>.title` and `.description`.
			 */
			messages?: Record<string, Record<string, unknown>>;
	  }
	| { ok: false; problems: string[]; incompatible?: true };

/**
 * What the settings form chooses a text with (`x-widget`) where it is not typed: a picker of icons,
 * a list of the panel's apps, whose value is the app's id, or a list of what the plugin's `lookup`
 * offers for the setting's `x-lookup`, whose value is the item's id.
 */
export const FORM_WIDGETS = ["icon", "app", "choice"] as const;

const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}(-[0-9A-Za-z.-]{1,40})?$/;
const API_VERSION: JsonSchema = MANIFEST_SCHEMA.properties!.apiVersion!;

/**
 * The manifest in a plugin's package.json, checked against `MANIFEST_SCHEMA` and the rules a
 * schema cannot express. With `pluginId`, each own command must be `plugin.<pluginId>.<name>`.
 *
 * `apiVersion` is checked first, against `host`: a plugin made for a newer SDK is refused for
 * that, not for a field this version does not know.
 */
export function validateManifest(
	pkg: unknown,
	pluginId?: string,
	host?: { major: number; minor: number },
): ManifestResult {
	const block = isObj(pkg) ? pkg.skyhold : undefined;
	if (block === undefined)
		return { ok: false, problems: ["package.json has no skyhold block"] };
	if (isObj(block) && validate(API_VERSION, block.apiVersion).ok) {
		const api = apiVersionProblem(block as unknown as PluginManifest, host);
		if (api) return { ok: false, problems: [api], incompatible: true };
	}
	const version = isObj(pkg) ? pkg.version : undefined;
	if (typeof version !== "string" || !VERSION.test(version))
		return {
			ok: false,
			problems: ["package.json has no version such as 1.2.3"],
		};
	const checked = validate(MANIFEST_SCHEMA, block);
	if (!checked.ok)
		return {
			ok: false,
			problems: checked.errors.map(
				(e) => `skyhold${e.path.replaceAll("/", ".")}: ${e.message}`,
			),
		};
	const m = block as unknown as PluginManifest;
	const problems: string[] = [];
	const unique = (name: string, list: readonly unknown[] | undefined) => {
		const seen = (list ?? []).filter((v) => v !== undefined);
		if (new Set(seen).size !== seen.length)
			problems.push(`skyhold.${name} has duplicates`);
	};
	unique("provides", m.provides);
	unique("kinds", m.kinds);
	unique("queries", m.queries);
	unique("commands", m.commands);
	unique("commandRequests", m.commandRequests);
	unique("credentials", m.credentials);
	for (const id of m.provides ?? [])
		if (!isCapabilityId(id))
			problems.push(`skyhold.provides: ${id} is not a known capability`);
	const decls = m.commandDecls ?? [];
	unique(
		"commandDecls",
		decls.map((d) => d.commandId),
	);
	for (const d of decls) {
		if (pluginId && !d.commandId.startsWith(`plugin.${pluginId}.`))
			problems.push(
				`skyhold.commandDecls: ${d.commandId} is not plugin.${pluginId}.<name>`,
			);
		if (!m.commands?.includes(d.commandId))
			problems.push(
				`skyhold.commandDecls: ${d.commandId} is not in skyhold.commands`,
			);
		if ((d.args as { type?: unknown }).type !== "object")
			problems.push(
				`skyhold.commandDecls: ${d.commandId} args must be an object schema`,
			);
		try {
			assertSupportedSchema(d.args);
		} catch (error) {
			problems.push(
				`skyhold.commandDecls: ${d.commandId} args: ${(error as Error).message}`,
			);
		}
	}
	for (const c of m.commandRequests ?? [])
		if (c.startsWith("plugin."))
			problems.push(
				`skyhold.commandRequests: ${c} is a plugin command, not a core one`,
			);
	const connections = m.connections ?? [];
	unique(
		"connections ids",
		connections.map((c) => c.id),
	);
	unique(
		"connections keys",
		connections.map((c) => c.key),
	);
	unique(
		"connections URLs",
		connections.map((c) => c.url),
	);
	for (const c of connections) {
		if ((c.url === undefined) !== (c.origin === undefined))
			problems.push(
				`skyhold.connections: ${c.id} needs both url and origin, or neither`,
			);
		if (c.origin !== undefined && !isOrigin(c.origin))
			problems.push(
				`skyhold.connections: ${c.id} origin must be an https origin, such as https://host`,
			);
	}
	if (m.defaultSettings && "url" in m.defaultSettings)
		problems.push("skyhold.defaultSettings must not hold a url");
	if (m.settings) problems.push(...settingsSchemaProblems(m));
	for (const entry of m.network ?? [])
		if (
			typeof entry === "object" &&
			m.settings &&
			!(entry.setting in (m.settings.properties ?? {}))
		)
			problems.push(
				`skyhold.network: ${entry.setting} is not one of its settings`,
			);
	if (m.pairing) {
		unique("pairing.settings", m.pairing.settings);
		for (const name of m.pairing.settings)
			if (!(name in (m.settings?.properties ?? {})))
				problems.push(`skyhold.pairing: ${name} is not one of its settings`);
		if (!m.credentials?.includes(m.pairing.key))
			problems.push(
				`skyhold.pairing: ${m.pairing.key} is not one of its credentials`,
			);
	}
	unique("locales", m.locales);
	if (m.memory?.warnMb !== undefined && m.memory.warnMb >= m.memory.limitMb)
		problems.push("skyhold.memory: warnMb must be below limitMb");
	if (m.locales?.includes("en-GB"))
		problems.push("skyhold.locales: en-GB is the manifest's own text");
	unique(
		"webWidgets keys",
		(m.webWidgets ?? []).map((w) => w.key),
	);
	return problems.length
		? { ok: false, problems }
		: { ok: true, manifest: structuredClone(m), version };
}

/** What is wrong with a manifest's settings schema, and with its defaults against it. */
function settingsSchemaProblems(m: PluginManifest): string[] {
	const schema = m.settings!;
	const at = "skyhold.settings";
	try {
		assertSupportedSchema(schema);
	} catch (error) {
		return [`${at}: ${(error as Error).message}`];
	}
	if (
		schema.type !== "object" ||
		!schema.properties ||
		schema.additionalProperties !== false
	)
		return [
			`${at} must be an object schema with properties and additionalProperties: false`,
		];
	const problems: string[] = [];
	const walk = (s: JsonSchema, path: string) => {
		if (s.default !== undefined && !validate(s, s.default).ok)
			problems.push(`${path}: its default does not match its schema`);
		const lookup = s["x-lookup"];
		if (
			lookup !== undefined &&
			(typeof lookup !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(lookup))
		)
			problems.push(`${path}: x-lookup must be a lookup kind`);
		const widget = s["x-widget"];
		if (widget !== undefined && !FORM_WIDGETS.some((one) => one === widget))
			problems.push(`${path}: x-widget must be ${FORM_WIDGETS.join(", ")}`);
		if (widget === "choice" && lookup === undefined)
			problems.push(`${path}: x-widget choice needs x-lookup`);
		const advanced = s["x-advanced"];
		if (advanced !== undefined && typeof advanced !== "boolean")
			problems.push(`${path}: x-advanced must be true or false`);
		for (const [name, sub] of Object.entries(s.properties ?? {}))
			walk(sub, `${path}.${name}`);
		if (typeof s.additionalProperties === "object")
			walk(s.additionalProperties, `${path}.*`);
		if (s.items) walk(s.items, `${path}[]`);
		s.anyOf?.forEach((sub) => walk(sub, path));
		s.oneOf?.forEach((sub) => walk(sub, path));
	};
	walk(schema, at);
	if (m.defaultSettings) {
		const checked = validate(schema, m.defaultSettings);
		if (!checked.ok)
			problems.push(
				...checked.errors.map(
					(e) =>
						`skyhold.defaultSettings${e.path.replaceAll("/", ".")}: ${e.message}`,
				),
			);
	}
	return problems;
}

/**
 * Why settings do not match a plugin's settings schema (ADR-035), one line per problem; empty
 * when they do, or when the manifest declares no schema.
 */
export function settingsProblems(
	manifest: PluginManifest | undefined,
	settings: Record<string, unknown> | undefined,
): string[] {
	if (!manifest?.settings) return [];
	const checked = validate(manifest.settings, settings ?? {});
	return checked.ok
		? []
		: checked.errors.map(
				(e) => `settings${e.path.replaceAll("/", ".")}: ${e.message}`,
			);
}

/** An https origin written exactly as `URL.origin` gives it. */
function isOrigin(v: string): boolean {
	try {
		const u = new URL(v);
		return u.protocol === "https:" && u.origin === v;
	} catch {
		return false;
	}
}

/** Why this host cannot run a plugin with this manifest, or null when it can. */
export function apiVersionProblem(
	manifest: PluginManifest,
	host: { major: number; minor: number } = {
		major: SDK_API_VERSION,
		minor: SDK_API_MINOR,
	},
): string | null {
	const { major, minor } = manifest.apiVersion;
	if (major !== host.major || minor > host.minor)
		return `It needs SDK API ${major}.${minor}; this hub has ${host.major}.${host.minor}`;
	return null;
}

const canonical = (v: unknown): string =>
	JSON.stringify(v, (_key, value: unknown) =>
		isObj(value)
			? Object.fromEntries(
					Object.keys(value)
						.sort()
						.map((k) => [k, value[k]]),
				)
			: value,
	);

/** Claims in `hello` that its manifest does not make (ADR-035); empty when there are none. */
export function helloProblems(
	manifest: PluginManifest,
	claims: Partial<HelloClaims>,
): string[] {
	const problems: string[] = [];
	const within = (name: string, claimed: unknown, allowed?: string[]) => {
		if (!Array.isArray(claimed)) return;
		const extra = claimed.filter(
			(v) => typeof v !== "string" || !allowed?.includes(v),
		);
		if (extra.length)
			problems.push(`${name} not in its manifest: ${extra.join(", ")}`);
	};
	within("provides", claims.provides, manifest.provides);
	within("kinds", claims.kinds, manifest.kinds);
	within("queries", claims.queries, manifest.queries);
	within("commands", claims.commands, manifest.commands);
	if (Array.isArray(claims.commandDecls)) {
		const declared = new Map(
			(manifest.commandDecls ?? []).map((d) => [d.commandId, canonical(d)]),
		);
		const extra = claims.commandDecls.filter(
			(d) => declared.get(d?.commandId) !== canonical(d),
		);
		if (extra.length)
			problems.push(
				`commandDecls not as in its manifest: ${extra.map((d) => String(d?.commandId)).join(", ")}`,
			);
	}
	if (claims.media === true && manifest.media !== true)
		problems.push("media not in its manifest");
	if (claims.progress === true && manifest.progress !== true)
		problems.push("progress not in its manifest");
	return problems;
}

/**
 * Differences between a plugin's claims and its manifest, both ways: for a plugin's own tests,
 * so the manifest neither misses a claim nor keeps one the code no longer makes.
 */
export function manifestMismatches(
	manifest: PluginManifest,
	claims: HelloClaims,
): string[] {
	const problems = helloProblems(manifest, claims);
	const unclaimed = (name: string, declared?: string[], claimed?: string[]) => {
		const extra = (declared ?? []).filter((v) => !claimed?.includes(v));
		if (extra.length)
			problems.push(
				`${name} in the manifest but not claimed: ${extra.join(", ")}`,
			);
	};
	unclaimed("provides", manifest.provides, claims.provides);
	unclaimed("kinds", manifest.kinds, claims.kinds);
	unclaimed("queries", manifest.queries, claims.queries);
	unclaimed("commands", manifest.commands, claims.commands);
	unclaimed(
		"commandDecls",
		manifest.commandDecls?.map((d) => d.commandId),
		claims.commandDecls?.map((d) => d.commandId),
	);
	if (manifest.media === true && claims.media !== true)
		problems.push("media in the manifest but not claimed");
	if (manifest.progress === true && claims.progress !== true)
		problems.push("progress in the manifest but not claimed");
	return problems;
}
