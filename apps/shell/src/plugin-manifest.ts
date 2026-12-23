/**
 * Bundled plugins' manifests (ADR-035): the `skyhold` block of each plugin's package.json, next
 * to its entry (`<plugin>/dist/plugin.mjs` → `<plugin>/package.json`), typed and validated by the
 * SDK (`validateManifest`, `packages/sdk/src/manifest.schema.json`).
 *
 * The hub starts no instance of a plugin whose manifest is missing or invalid, or needs a newer
 * SDK API (`manifestProblem` in plugins.ts); refuses an instance whose `hello` claims more than its
 * manifest (the core's plugin host); and grants only core commands among `commandRequests`.
 *
 * The admin remote uses manifests to prefill a new instance (`defaultSettings`), to offer key
 * names (`credentials`), to show each product's key and URL (`connections`, ADR-031), to say what
 * a plugin adds and where its keys come from (`purpose`, `help`), to offer grants
 * (`commandRequests`), and to hide `experimental` plugins unless config.jsonc turns them on.
 *
 * A declarative plugin (ADR-033) has no code: its entry is the package.json itself,
 * and `webWidgets` in the block holds its web widget declarations, which the declarative launcher
 * answers `hello` with. The core checks them again, as for any plugin.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
	declarativeConnection,
	validateManifest,
	type DeclarativeManifest,
	type ManifestResult,
	type PluginInstanceConfig,
	type PluginManifest,
	type SdkConnection,
	type WebWidgetDecl,
} from "@skyhold/core";
import { said, type Said } from "./admin/errors";
import { isObject } from "./json";

export type { PluginManifest };

/**
 * A declarative plugin's web widget declarations, by key and name: what an instance's
 * `declaration` setting chooses, offered separately when adding an instance.
 */
export function declarationsOf(
	manifest: PluginManifest | undefined,
): Array<{ key: string; name: string; mobileSite?: true }> {
	return (manifest?.webWidgets ?? []).map((w) => ({
		key: w.key,
		name: w.name,
		// A new instance gets `mobileSite: false` to show the choice exists.
		...(w.mobileSite === true ? { mobileSite: true as const } : {}),
	}));
}

/**
 * Why a plugin instance's settings may not be saved or tested: each declared connection URL that
 * is set must have its connection's origin and carry no user name or password.
 */
export function connectionUrlProblems(
	manifest: PluginManifest | undefined,
	settings: Record<string, unknown> | undefined,
): Said[] {
	const problems: Said[] = [];
	for (const c of manifest?.connections ?? []) {
		if (!c.url) continue;
		const value = settings?.[c.url];
		if (value === undefined || value === "") continue;
		let ok = false;
		if (typeof value === "string")
			try {
				const u = new URL(value);
				ok = u.origin === c.origin && !u.username && !u.password;
			} catch {
				// not a URL
			}
		if (!ok)
			problems.push(
				said("connectionUrl", {
					connection: c.name,
					setting: `settings.${c.url}`,
					origin: `${c.origin}/`,
				}),
			);
	}
	return problems;
}

/** Each bundled plugin's manifest, or why it is invalid, read once; keyed by plugin id. */
export function readManifests(
	entries: Record<string, string>,
	read: (path: string) => string = (p) => readFileSync(p, "utf8"),
): Record<string, ManifestResult> {
	const out: Record<string, ManifestResult> = {};
	for (const [id, entry] of Object.entries(entries)) {
		try {
			const pkg = packageJsonOf(entry);
			const result = validateManifest(JSON.parse(read(pkg)), id);
			out[id] = result.ok ? withMessages(result, dirname(pkg), read) : result;
		} catch (error) {
			out[id] = {
				ok: false,
				problems: [
					`package.json could not be read: ${(error as Error).message}`,
				],
			};
		}
	}
	return out;
}

/**
 * A valid manifest with its `locales` read from `locales/<tag>/plugin.json` beside it; a file
 * that is missing or not a JSON object makes the manifest invalid.
 */
function withMessages(
	result: Extract<ManifestResult, { ok: true }>,
	dir: string,
	read: (path: string) => string,
): ManifestResult {
	const messages: Record<string, Record<string, unknown>> = {};
	for (const tag of result.manifest.locales ?? []) {
		const file = `locales/${tag}/plugin.json`;
		try {
			const m = JSON.parse(read(join(dir, file))) as unknown;
			if (!isObject(m)) throw new Error("not a JSON object");
			messages[tag] = m;
		} catch (error) {
			return {
				ok: false,
				problems: [`${file} could not be read: ${(error as Error).message}`],
			};
		}
	}
	return Object.keys(messages).length ? { ...result, messages } : result;
}

/** The manifests that are valid, by plugin id. */
export function validManifests(
	results: Record<string, ManifestResult>,
): Record<string, PluginManifest> {
	return Object.fromEntries(
		Object.entries(results).flatMap(([id, r]) =>
			r.ok ? [[id, r.manifest]] : [],
		),
	);
}

/** Whether a bundled plugin's entry is a declarative plugin's package.json. */
export function isDeclarative(entry: string): boolean {
	return basename(entry) === "package.json";
}

function packageJsonOf(entry: string): string {
	return isDeclarative(entry)
		? entry
		: join(dirname(entry), "..", "package.json");
}

/** A declarative plugin's manifest from its package.json; throws when it has none. */
export function parseDeclarative(pkg: unknown): DeclarativeManifest {
	const block = isObject(pkg) ? pkg.skyhold : undefined;
	const list = isObject(block) ? block.webWidgets : undefined;
	if (!Array.isArray(list) || !list.length || !list.every(isObject))
		throw new Error("No web widget declarations in the plugin's manifest");
	return {
		version:
			isObject(pkg) && typeof pkg.version === "string" ? pkg.version : "0.0.0",
		webWidgets: list as unknown as WebWidgetDecl[],
	};
}

export interface DeclarativeFiles {
	read(path: string): string;
	write(path: string, text: string): void;
}

const NODE_FILES: DeclarativeFiles = {
	read: (p) => readFileSync(p, "utf8"),
	write: (p, text) => {
		mkdirSync(dirname(p), { recursive: true });
		writeFileSync(p, text, { mode: 0o600 });
	},
};

/**
 * The launcher for bundled plugins: a declarative one answers from its manifest, read at each
 * start so a changed file applies on restart; every other one starts in `process`.
 *
 * A declarative instance's first declaration is kept in `declarative.json` in its data directory,
 * which outlives the instance's configuration as its partition does. Settings that later name
 * another declaration are refused (YouTube D1).
 */
export function bundledLauncher(
	process: (config: PluginInstanceConfig) => SdkConnection,
	files: DeclarativeFiles = NODE_FILES,
): (config: PluginInstanceConfig) => SdkConnection {
	return (config) => {
		if (!isDeclarative(config.entry)) return process(config);
		const manifest = parseDeclarative(JSON.parse(files.read(config.entry)));
		const record = join(config.dataDir, "declarative.json");
		let createdAs: string | undefined;
		try {
			const kept = JSON.parse(files.read(record)) as { declaration?: unknown };
			if (typeof kept.declaration === "string") createdAs = kept.declaration;
		} catch {
			// First start: nothing kept yet.
		}
		return declarativeConnection(manifest, config, {
			...(createdAs !== undefined ? { createdAs } : {}),
			keep: (key) =>
				files.write(record, JSON.stringify({ declaration: key }) + "\n"),
		});
	};
}
