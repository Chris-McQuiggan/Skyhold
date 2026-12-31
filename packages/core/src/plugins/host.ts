/**
 * Plugin host and supervision (design 5.4, ADR-002, ADR-012). The core sees each plugin
 * instance only through an `SdkConnection`; the shell supplies the launcher (an Electron utility
 * process), and tests supply an in-process one. Nothing here imports Electron.
 *
 * Supervision: a JSON-RPC heartbeat every 5 s, unresponsive after 3 missed beats; on exit,
 * error or unresponsiveness the instance becomes `degraded` and restarts with exponential
 * backoff from 1 s to 60 s; 5 failures within 10 minutes open the circuit breaker and the
 * instance is `down` until someone taps retry (`plugin.restart`).
 */
import {
	type CapabilityId,
	type CommandDecl,
	MediaClient,
	QUERY_LIMITS,
	PLAYING_KINDS,
	SDK_API_VERSION,
	type HelloResult,
	type WidgetTemplate,
	type JsonRpcMessage,
	type LookupParams,
	type LookupResult,
	MAX_LOOKUP_ITEMS,
	type MediaChannel,
	type ProbeResult,
	type SignInParams,
	type SignInResult,
	type WebAddress,
	type WebWidgetDecl,
	helloProblems,
	isSafeId,
	JSON_RPC_ERRORS,
	normaliseText,
	parseJsonRpc,
	PLUGIN_KINDS,
	resolveNetwork,
	type PluginKind,
	type PluginManifest,
} from "@skyhold/sdk";
import type { Clock } from "../clock";
import {
	CommandError,
	type CommandRegistry,
	type CommandResult,
	type PluginGrants,
} from "../commands/registry";
import type { Logger } from "../log";
import { busy } from "../services/busy";
import type { HealthModel, HealthStatus } from "../services/health";
import {
	list,
	logText,
	message,
	type HealthMessage,
} from "../services/health-text";
import { pluginHealthMessages } from "./health-message";
import type { StateTree } from "../state";
import type { CapabilityStore } from "./capability-store";

export interface SdkConnection {
	send(message: JsonRpcMessage): void;
	onMessage(listener: (message: unknown) => void): void;
	onExit(listener: (reason: string) => void): void;
	kill(): void;
	/** Second port for media frames (ADR-019), when the launcher provides one. */
	media?: MediaChannel;
	/** The process id, when the launcher runs one, for memory supervision (ADR-035). */
	pid?(): number | undefined;
}

export interface PluginInstanceConfig {
	instanceId: string;
	pluginId: string;
	/** Entry module for the launcher (for example a bundled `.mjs` file). */
	entry: string;
	settings: Record<string, unknown>;
	/** Secrets for `hello`. Never stored in state, never logged. */
	credentials: Record<string, string>;
	/** Core commands this instance may request (explicit host grants, design 5.1). */
	grants: string[];
	dataDir: string;
	/** Restricted by the host (ADR-029): never a default source. The plugin cannot change it. */
	restricted?: boolean;
	/**
	 * The plugin's validated manifest (ADR-035). When present, an instance whose `hello` claims
	 * anything outside it is refused. The shell always passes it for configured instances.
	 */
	manifest?: PluginManifest;
	/** The plugin's package.json `version`; with `manifest`, `hello` must report the same. */
	version?: string;
	/** Its own text by locale (`locales/<tag>/plugin.json`), for its health reasons (ADR-043). */
	locales?: Record<string, Record<string, unknown>>;
	/**
	 * Level adjustment for the sound this instance plays on the hub, a percentage from 25 to 200
	 * (ADR-036). Absent is 100.
	 */
	level?: number;
}

/** The levels an instance's level adjustment may take (ADR-036). */
export const LEVEL_MIN = 25;
export const LEVEL_MAX = 200;

/** A usable level adjustment, else 100. */
export function levelOf(value: unknown): number {
	return typeof value === "number" &&
		Number.isInteger(value) &&
		value >= LEVEL_MIN &&
		value <= LEVEL_MAX
		? value
		: 100;
}

export type PluginLauncher = (config: PluginInstanceConfig) => SdkConnection;

export interface SupervisionPolicy {
	heartbeatMs: number;
	missedBeats: number;
	helloTimeoutMs: number;
	backoffMinMs: number;
	backoffMaxMs: number;
	breakerFailures: number;
	breakerWindowMs: number;
	shutdownGraceMs: number;
}

export const DEFAULT_SUPERVISION: SupervisionPolicy = {
	heartbeatMs: 5_000,
	missedBeats: 3,
	helloTimeoutMs: 10_000,
	backoffMinMs: 1_000,
	backoffMaxMs: 60_000,
	breakerFailures: 5,
	breakerWindowMs: 10 * 60_000,
	shutdownGraceMs: 2_000,
};

/** A status with why, in English for the log and as a message for people (ADR-043). */
const because = (status: HealthStatus, why: HealthMessage) => ({
	status,
	reason: logText([why]),
	messages: [why],
});

export interface InstanceStatus {
	instanceId: string;
	pluginId: string;
	status: HealthStatus | "starting";
	/** English, for the log and older readers. */
	reason?: string;
	/** The same for people, in their language (ADR-043). */
	messages?: HealthMessage[];
	visibility?: "display" | "admin";
	restarts: number;
	nextAttemptAt?: number;
	provides: string[];
	/** Capability queries the instance answers (ADR-020). */
	queries: string[];
	/** Whether it serves media (ADR-019). */
	media: boolean;
	/** Commands the core may route to it (ADR-023, ADR-011). */
	commands: string[];
	/** What it is, beyond a provider of data (design 5): a cast target, a voice assistant. */
	kinds?: PluginKind[];
	/** Wants `media.progress` for its items the hub player plays (ADR-030). */
	progress?: boolean;
	/** Marked restricted in the host configuration (ADR-029). */
	restricted?: boolean;
	/** Its level adjustment when not 100 (ADR-036); renderers and the shell apply it. */
	level?: number;
	/** Configured widget templates from its last start (ADR-029), checked for shape only. */
	widgets?: WidgetTemplate[];
	/** T3 web widgets it offers (ADR-033), checked by `sanitizeWebWidgets`. */
	webWidgets?: WebWidgetDecl[];
	/** A cast target's own device id. */
	castDeviceId?: string;
	/** It can say which page of its web widget shows one of its items. */
	webPages?: boolean;
}

/**
 * A one-shot request's parameters with the instance's network declaration resolved against the
 * settings it carries (ADR-035), when the plugin's manifest is known.
 */
function withNetwork(config: PluginInstanceConfig, params: unknown): unknown {
	if (!config.manifest || !params || typeof params !== "object") return params;
	const settings =
		(params as { settings?: Record<string, unknown> }).settings ??
		config.settings;
	return { ...params, network: resolveNetwork(config.manifest, settings) };
}

const TEMPLATE_KEY = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** A plugin's widget templates with anything malformed dropped (at most 8). */
function sanitizeTemplates(value: unknown): WidgetTemplate[] {
	if (!Array.isArray(value)) return [];
	const short = (v: unknown, max: number): v is string =>
		typeof v === "string" && v.length > 0 && v.length <= max;
	const out: WidgetTemplate[] = [];
	for (const t of value as Array<Record<string, unknown>>) {
		if (!t || typeof t !== "object") continue;
		if (typeof t.key !== "string" || !TEMPLATE_KEY.test(t.key)) continue;
		if (!short(t.type, 64) || !short(t.name, 60)) continue;
		if (!Array.isArray(t.capabilities)) continue;
		out.push({
			key: t.key,
			type: t.type,
			name: t.name,
			...(short(t.icon, 40) ? { icon: t.icon } : {}),
			capabilities: t.capabilities
				.filter((c): c is string => short(c, 64))
				.slice(0, 16),
			...(typeof t.restricted === "boolean"
				? { restricted: t.restricted }
				: {}),
		});
		if (out.length === 8) break;
	}
	return out;
}

const HOST =
	/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const DAY_MS = 86_400_000;

/** The longest URL a declaration may give (a start page or an origin). */
const DECL_URL_MAX = 2000;
/**
 * The longest URL a page may navigate to: Chromium's own limit (`url::kMaxURLChars`). Sign-in
 * flows carry long tokens, for example Google's last step through `accounts.youtube.com`.
 */
const NAV_URL_MAX = 2 * 1024 * 1024;

/** An `http:` or `https:` URL without credentials, or null. */
function webUrl(value: unknown, max = DECL_URL_MAX): URL | null {
	if (typeof value !== "string" || value.length > max) return null;
	try {
		const u = new URL(value);
		if (u.protocol !== "https:" && u.protocol !== "http:") return null;
		if (u.username || u.password) return null;
		return u;
	} catch {
		return null;
	}
}

/**
 * A plugin's web widget declarations with anything malformed dropped (at most 4): a start URL
 * inside a `domain` or `locked` scope, never `open` (ADR-010).
 */
export function sanitizeWebWidgets(value: unknown): WebWidgetDecl[] {
	if (!Array.isArray(value)) return [];
	const out: WebWidgetDecl[] = [];
	for (const raw of value as Array<Record<string, unknown>>) {
		if (!raw || typeof raw !== "object") continue;
		if (typeof raw.key !== "string" || !TEMPLATE_KEY.test(raw.key)) continue;
		if (typeof raw.name !== "string" || !raw.name || raw.name.length > 60)
			continue;
		const start = webUrl(raw.startUrl);
		const scope = raw.scope as Record<string, unknown> | undefined;
		if (!start || !scope || typeof scope !== "object") continue;
		let decl: WebWidgetDecl["scope"];
		if (scope.kind === "domain") {
			const host = String(scope.host ?? "").toLowerCase();
			if (!HOST.test(host)) continue;
			decl = {
				kind: "domain",
				host,
				...(scope.subdomains === true ? { subdomains: true } : {}),
			};
		} else if (scope.kind === "locked" && Array.isArray(scope.origins)) {
			const origins = scope.origins
				.map((o) => webUrl(o)?.origin)
				.filter((o): o is string => !!o)
				.slice(0, 20);
			if (!origins.length) continue;
			decl = { kind: "locked", origins };
		} else continue;
		if (!webInScope(start.toString(), decl)) continue;
		const mobile = raw.mobileSite === true && raw.mobile === true;
		const names = otherNames(raw.names);
		out.push({
			key: raw.key,
			name: raw.name,
			...(names.length ? { names } : {}),
			...(typeof raw.icon === "string" && raw.icon.length <= 40
				? { icon: raw.icon }
				: {}),
			startUrl: start.toString(),
			scope: decl,
			...(raw.media === true ? { media: true } : {}),
			...(raw.holdWhileOpen === true ? { holdWhileOpen: true } : {}),
			...(typeof raw.resumeWindowMs === "number" &&
			raw.resumeWindowMs >= 0 &&
			raw.resumeWindowMs <= DAY_MS
				? { resumeWindowMs: Math.round(raw.resumeWindowMs) }
				: {}),
			...(raw.mobileSite === true ? { mobileSite: true } : {}),
			...(mobile ? { mobile: true } : {}),
			...(typeof raw.zoom === "number" && raw.zoom >= 0.25 && raw.zoom <= 3
				? { zoom: raw.zoom }
				: {}),
			...(typeof raw.minWidth === "number" &&
			raw.minWidth >= 320 &&
			raw.minWidth <= 4000
				? { minWidth: Math.round(raw.minWidth) }
				: {}),
			...positionOf(raw.position, raw.media === true),
			// A letter only: never a key that moves in the page, confirms or closes something.
			...(raw.media === true &&
			!mobile &&
			typeof raw.nextKey === "string" &&
			/^(Shift\+)?[A-Z]$/.test(raw.nextKey)
				? { nextKey: raw.nextKey }
				: {}),
			...(raw.media === true && !mobile ? searchOf(raw.search) : {}),
			...(typeof raw.maxVideoHeight === "number" &&
			raw.maxVideoHeight >= 144 &&
			raw.maxVideoHeight <= 4320
				? { maxVideoHeight: Math.round(raw.maxVideoHeight) }
				: {}),
		});
		if (out.length === 4) break;
	}
	return out;
}

/** What else a web widget is called, as text of one line each. */
const otherNames = (value: unknown): string[] =>
	(Array.isArray(value) ? value : [])
		.flatMap((v) => text(v, 60) ?? [])
		.slice(0, 8);

/** A page of the site, as `WebAddress` has it: whole names in the path, so that it leads nowhere else. */
const PATH = /^(\/|(\/[\w~-][\w.~-]*)+\/?)$/;
const PARAM = /^[A-Za-z0-9_-]{1,20}$/;

function addressOf(value: unknown): WebAddress | undefined {
	const { path, param } = (value ?? {}) as Partial<
		Record<keyof WebAddress, unknown>
	>;
	return typeof path === "string" &&
		path.length <= 100 &&
		PATH.test(path) &&
		typeof param === "string" &&
		PARAM.test(param)
		? { path, param }
		: undefined;
}

/** A well-formed `search` declaration: two different pages of the site, and what is found there. */
function searchOf(value: unknown): Pick<WebWidgetDecl, "search"> {
	const s = (value ?? {}) as Record<string, unknown>;
	const results = addressOf(s.results);
	const item = addressOf(s.item);
	const finds = PLAYING_KINDS.find((kind) => kind === s.finds);
	if (!results || !item || !finds || results.path === item.path) return {};
	const itemPaths = (Array.isArray(s.itemPaths) ? s.itemPaths : [])
		.filter(
			(v): v is string =>
				typeof v === "string" &&
				v.length <= 100 &&
				PATH.test(v) &&
				/[^/]\/$/.test(v),
		)
		.slice(0, 4);
	return {
		search: {
			results,
			item,
			...(itemPaths.length ? { itemPaths } : {}),
			finds,
		},
	};
}

/** A well-formed `position` declaration; only with the media bridge, which reads it. */
function positionOf(
	value: unknown,
	media: boolean,
): { position?: NonNullable<WebWidgetDecl["position"]> } {
	const p = value as { param?: unknown; paths?: unknown } | null;
	if (!media || !p || typeof p !== "object") return {};
	if (typeof p.param !== "string" || !PARAM.test(p.param)) return {};
	if (p.paths === undefined) return { position: { param: p.param } };
	if (!Array.isArray(p.paths)) return {};
	const paths = p.paths
		.filter(
			(x): x is string =>
				typeof x === "string" && x.startsWith("/") && x.length <= 100,
		)
		.slice(0, 10);
	return paths.length ? { position: { param: p.param, paths } } : {};
}

/** Whether a URL is inside a web widget's navigation scope (ADR-010). */
export function webInScope(
	url: string,
	scope: WebWidgetDecl["scope"],
): boolean {
	const u = webUrl(url, NAV_URL_MAX);
	if (!u) return false;
	if (scope.kind === "locked") return scope.origins.includes(u.origin);
	const host = u.hostname.toLowerCase();
	return (
		host === scope.host ||
		(scope.subdomains === true && host.endsWith(`.${scope.host}`))
	);
}

/** How a one-shot request to a short-lived plugin copy (probe, sign-in, lookup) ended. */
type OneShotOutcome =
	| { kind: "result"; result: unknown }
	| { kind: "error"; code?: number }
	| { kind: "timeout" | "start" | "exit" };

/**
 * A one-shot outcome as the plugin's result or a failure to report: `unsupported` when the plugin
 * does not implement the method, `failed` when it answered with any other error.
 */
function oneShotResult(
	r: OneShotOutcome,
	unsupported: string,
	failed: string,
):
	| { ok: true; result: unknown }
	| {
			ok: false;
			code: "timeout" | "error" | "not-supported";
			message: string;
	  } {
	switch (r.kind) {
		case "result":
			return { ok: true, result: r.result };
		case "timeout":
			return {
				ok: false,
				code: "timeout",
				message: "The plugin did not answer in time",
			};
		case "start":
			return {
				ok: false,
				code: "error",
				message: "The plugin could not start",
			};
		case "exit":
			return { ok: false, code: "error", message: "The plugin stopped" };
		case "error":
			return r.code === JSON_RPC_ERRORS.methodNotFound
				? { ok: false, code: "not-supported", message: unsupported }
				: { ok: false, code: "error", message: failed };
	}
}

/**
 * Text from a plugin's answer, normalised to one line and cut to `max` (ADR-041); undefined when
 * it is empty or not text.
 */
const text = (v: unknown, max: number): string | undefined =>
	(typeof v === "string" && normaliseText(v, "text", max).trim()) || undefined;

/** A plugin's `lookup` answer, trimmed to plain, bounded text. */
function checkLookupResult(value: unknown): LookupResult {
	const r = (value ?? {}) as Record<string, unknown>;
	if (r.ok !== true)
		return {
			ok: false,
			code: (typeof r.code === "string" ? r.code : "error") as Extract<
				LookupResult,
				{ ok: false }
			>["code"],
			message: text(r.message, 300) ?? "The lookup failed",
		};
	const items = (Array.isArray(r.items) ? r.items : [])
		.flatMap((i: unknown) => {
			const item = (i ?? {}) as Record<string, unknown>;
			// Saved into settings and sent back, so checked, never altered (ADR-041).
			const id =
				isSafeId(item.id, 200) && item.id.length > 0 ? item.id : undefined;
			const name = text(item.name, 200);
			if (!id || !name) return [];
			const detail = text(item.detail, 200);
			return [{ id, name, ...(detail ? { detail } : {}) }];
		})
		.slice(0, MAX_LOOKUP_ITEMS);
	const notice = text(r.notice, 300);
	return { ok: true, items, ...(notice ? { notice } : {}) };
}

/** A plugin's `signIn` answer, checked for shape; anything else is a failure. */
function checkSignInResult(value: unknown): SignInResult {
	const r = value as Record<string, unknown> | null;
	const str = (v: unknown, max: number): v is string =>
		typeof v === "string" && v.length > 0 && v.length <= max;
	const bad: SignInResult = {
		status: "failed",
		code: "error",
		message: "The plugin's answer was not valid",
	};
	if (!r || typeof r !== "object") return bad;
	switch (r.status) {
		case "code":
			return str(r.code, 20) && str(r.state, 4096)
				? {
						status: "code",
						code: r.code,
						state: r.state,
						...(typeof r.expiresInSec === "number"
							? { expiresInSec: r.expiresInSec }
							: {}),
					}
				: bad;
		case "pending":
			return { status: "pending" };
		case "signed-out":
			return { status: "signed-out" };
		case "done": {
			const c = r.credentials as Record<string, unknown> | undefined;
			if (!c || typeof c !== "object") return bad;
			const credentials: Record<string, string> = {};
			for (const [k, v] of Object.entries(c).slice(0, 8))
				if (/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(k) && str(v, 16384))
					credentials[k] = v;
			if (!Object.keys(credentials).length) return bad;
			return {
				status: "done",
				credentials,
				...(str(r.account, 100) ? { account: r.account } : {}),
				...(Array.isArray(r.warnings)
					? {
							warnings: r.warnings
								.filter((w): w is string => str(w, 300))
								.slice(0, 20),
						}
					: {}),
			};
		}
		case "failed":
			return {
				status: "failed",
				code: (str(r.code, 20) ? r.code : "error") as Extract<
					SignInResult,
					{ status: "failed" }
				>["code"],
				message: str(r.message, 300) ? r.message : "Signing in failed",
			};
		default:
			return bad;
	}
}

export type Reply = {
	result?: unknown;
	error?: { message: string; data?: { code?: string } };
};

/** How long a command routed to a plugin may take. */
export const PLUGIN_COMMAND_TIMEOUT_MS = 10_000;

/** The voice channel is for voice assistants only (ADR-047). */
const NOT_VOICE: CommandResult<never> = {
	status: "rejected",
	reason: "not-exposed",
	message: "Only a voice assistant can ask by voice",
};

class Supervisor {
	private conn: SdkConnection | null = null;
	private generation = 0;
	private nextId = 1;
	private pending = new Map<
		number,
		(result: { result?: unknown; error?: { message: string } }) => void
	>();
	private beatTimer: unknown = null;
	private restartTimer: unknown = null;
	private missed = 0;
	private failures: number[] = [];
	private stopped = false;
	/** Messages that arrive before the hello reply has been processed. */
	private early: unknown[] = [];
	private mediaClient: MediaClient | null = null;
	private inFlight = 0;
	private readonly waiting: Array<() => void> = [];
	status: InstanceStatus;

	constructor(
		private readonly config: PluginInstanceConfig,
		private readonly host: PluginHost,
	) {
		this.status = {
			instanceId: config.instanceId,
			pluginId: config.pluginId,
			status: "starting",
			restarts: 0,
			provides: [],
			queries: [],
			media: false,
			commands: [],
			...(config.restricted ? { restricted: true } : {}),
			...(levelOf(config.level) !== 100
				? { level: levelOf(config.level) }
				: {}),
		};
	}

	start(): void {
		this.stopped = false;
		const generation = ++this.generation;
		this.missed = 0;
		this.early = [];
		this.update({ status: "starting" });
		let conn: SdkConnection;
		try {
			conn = this.host.launcher(this.config);
		} catch (error) {
			this.fail(
				message("problems.plugin.couldNotStart", {
					detail: (error as Error).message,
				}),
			);
			return;
		}
		this.conn = conn;
		this.mediaClient = conn.media
			? new MediaClient(conn.media, this.host.clock, () =>
					this.host.mayStreamUnbounded(this.config.instanceId),
				)
			: null;
		conn.onMessage((m) => generation === this.generation && this.receive(m));
		conn.onExit(
			(reason) =>
				generation === this.generation &&
				this.fail(message("problems.plugin.exited", { detail: reason })),
		);
		const { clock } = this.host;
		const helloTimeout = clock.setTimeout(
			() =>
				generation === this.generation &&
				this.fail(message("problems.plugin.noHello")),
			this.host.policy.helloTimeoutMs,
		);
		void this.request("hello", {
			apiVersion: SDK_API_VERSION,
			instanceId: this.config.instanceId,
			hubId: this.host.hubId,
			settings: this.config.settings,
			credentials: this.config.credentials,
			dataDir: this.config.dataDir,
			...(this.config.manifest
				? {
						network: resolveNetwork(this.config.manifest, this.config.settings),
					}
				: {}),
		}).then((reply) => {
			clock.clearTimeout(helloTimeout);
			if (generation !== this.generation) return;
			if (reply.error)
				return this.fail(
					message("problems.plugin.refusedHello", {
						detail: reply.error.message,
					}),
				);
			const hello = reply.result as HelloResult;
			const refused = this.config.manifest
				? helloProblems(this.config.manifest, hello)
				: [];
			if (
				this.config.manifest &&
				this.config.version !== undefined &&
				hello.version !== this.config.version
			)
				refused.push(
					`version ${String(hello.version)} is not its package.json version ${this.config.version}`,
				);
			if (refused.length) return this.refuse(refused.join("; "));
			this.update({
				status: "ok",
				provides: hello.provides ?? [],
				queries: Array.isArray(hello.queries)
					? hello.queries.filter((q) => typeof q === "string").slice(0, 100)
					: [],
				media: hello.media === true && !!this.mediaClient,
				commands: Array.isArray(hello.commands)
					? hello.commands.filter((c) => typeof c === "string").slice(0, 100)
					: [],
				kinds: PLUGIN_KINDS.filter(
					(k) => Array.isArray(hello.kinds) && hello.kinds.includes(k),
				),
				progress: hello.progress === true,
				widgets: sanitizeTemplates(hello.widgets),
				webWidgets: sanitizeWebWidgets(hello.webWidgets),
				webPages: hello.webPages === true,
				...(typeof hello.castDeviceId === "string" &&
				/^[A-Za-z0-9:._-]{1,100}$/.test(hello.castDeviceId)
					? { castDeviceId: hello.castDeviceId }
					: {}),
			});
			this.host.shareHubDevices(this.config.instanceId);
			if (this.is("cast-target"))
				this.host.onCastTarget(this.config.instanceId);
			if (this.is("voice")) this.host.onVoiceAssistant(this.config.instanceId);
			if (Array.isArray(hello.commandDecls))
				this.host.registerPluginCommands(
					this.config.pluginId,
					hello.commandDecls.slice(0, 50),
				);
			this.host.capabilities.setStale(this.config.instanceId, false);
			const early = this.early;
			this.early = [];
			for (const m of early) this.receive(m);
			this.beat(generation);
		});
	}

	async stop(): Promise<void> {
		this.stopped = true;
		const { clock, policy } = this.host;
		clock.clearTimeout(this.restartTimer);
		clock.clearTimeout(this.beatTimer);
		const conn = this.conn;
		this.generation++;
		if (!conn) return;
		await Promise.race([
			this.requestOn(conn, "shutdown", {}),
			new Promise((r) =>
				clock.setTimeout(() => r(null), policy.shutdownGraceMs),
			),
		]);
		conn.kill();
		this.conn = null;
		this.dropConnection();
	}

	notify(method: string, params: unknown): void {
		this.conn?.send({ jsonrpc: "2.0", method, params });
	}

	/** Whether it said at its last start that it is of this kind. */
	is(kind: PluginKind): boolean {
		return this.status.kinds?.includes(kind) === true;
	}

	/** Media for this instance, while it is running and serves media. */
	media(): MediaClient | null {
		const { status, media } = this.status;
		return media && (status === "ok" || status === "degraded")
			? this.mediaClient
			: null;
	}

	/** A capability query, at most `inFlightPerInstance` at once, with a timeout (ADR-020). */
	async query(
		capability: string,
		query: string,
		params: unknown,
		signal?: AbortSignal,
	): Promise<Reply> {
		const cancelled: Reply = { error: { message: "cancelled" } };
		if (signal?.aborted) return cancelled;
		// A finished query hands its slot straight to the next waiter. A waiter whose consumer
		// has gone away leaves the queue and never takes a slot. A query already sent keeps its
		// slot until it ends, because the plugin is still working on it.
		if (this.inFlight >= QUERY_LIMITS.inFlightPerInstance) {
			const admitted = await new Promise<boolean>((resolve) => {
				const onAbort = () => {
					const at = this.waiting.indexOf(admit);
					if (at >= 0) this.waiting.splice(at, 1);
					resolve(false);
				};
				const admit = () => {
					signal?.removeEventListener("abort", onAbort);
					resolve(true);
				};
				this.waiting.push(admit);
				signal?.addEventListener("abort", onAbort, { once: true });
			});
			if (!admitted) return cancelled;
		} else this.inFlight++;
		try {
			const { clock } = this.host;
			let timer: unknown;
			const timeout = new Promise<Reply>((r) => {
				timer = clock.setTimeout(
					() => r({ error: { message: "timeout" } }),
					QUERY_LIMITS.timeoutMs,
				);
			});
			const reply = await Promise.race([
				this.request("capability.query", { capability, query, params }),
				timeout,
			]);
			clock.clearTimeout(timer);
			return reply;
		} finally {
			const next = this.waiting.shift();
			if (next) next();
			else this.inFlight--;
		}
	}

	/** Run a command the core routes to this instance, with a timeout. */
	async command(commandId: string, args: unknown): Promise<Reply> {
		const { status } = this.status;
		if (status !== "ok" && status !== "degraded")
			return { error: { message: "not connected" } };
		const { clock } = this.host;
		let timer: unknown;
		const timeout = new Promise<Reply>((r) => {
			timer = clock.setTimeout(
				() => r({ error: { message: "timeout" } }),
				PLUGIN_COMMAND_TIMEOUT_MS,
			);
		});
		const reply = await Promise.race([
			this.request("command.invoke", { commandId, args }),
			timeout,
		]);
		clock.clearTimeout(timer);
		return reply;
	}

	private dropConnection(): void {
		this.mediaClient?.close();
		this.mediaClient = null;
		const pending = [...this.pending.values()];
		this.pending.clear();
		for (const resolve of pending)
			resolve({ error: { message: "connection lost" } });
	}

	/** Its process id while it runs. */
	pid(): number | undefined {
		return this.conn?.pid?.();
	}

	/**
	 * Over its memory limit (ADR-035): restarted like a crash, through backoff and the circuit
	 * breaker, so one that keeps growing ends up down rather than restarting forever.
	 */
	exceeded(reason: HealthMessage): void {
		const { status } = this.status;
		if (status === "ok" || status === "degraded") this.fail(reason);
	}

	/** The user's retry: closes the circuit breaker and starts again now. */
	retry(): void {
		this.failures = [];
		this.host.clock.clearTimeout(this.restartTimer);
		this.conn?.kill();
		this.conn = null;
		this.dropConnection();
		this.start();
	}

	private beat(generation: number): void {
		const { clock, policy } = this.host;
		this.beatTimer = clock.setTimeout(() => {
			if (generation !== this.generation) return;
			if (this.missed >= policy.missedBeats)
				return this.fail(message("problems.plugin.stoppedResponding"));
			this.missed++;
			void this.request("heartbeat", {}).then(() => {
				if (generation === this.generation) this.missed = 0;
			});
			this.beat(generation);
		}, policy.heartbeatMs);
	}

	/**
	 * Down at once, without restarts: the plugin claimed more than its manifest (ADR-035), which
	 * another start would not change. `plugin.restart` tries again.
	 */
	private refuse(reason: string): void {
		this.generation++;
		this.host.clock.clearTimeout(this.beatTimer);
		this.conn?.kill();
		this.conn = null;
		this.dropConnection();
		this.host.capabilities.setStale(this.config.instanceId, true);
		this.host.log.error(
			"Plugin instance refused: it claims more than its manifest",
			{
				instanceId: this.config.instanceId,
				reason,
			},
		);
		this.update(
			because("down", message("problems.plugin.refused", { detail: reason })),
		);
	}

	private fail(why: HealthMessage): void {
		const reason = logText([why]);
		if (this.stopped) return;
		const { clock, policy } = this.host;
		this.generation++;
		clock.clearTimeout(this.beatTimer);
		this.conn?.kill();
		this.conn = null;
		this.dropConnection();
		this.host.capabilities.setStale(this.config.instanceId, true);
		const now = clock.now();
		this.failures = [
			...this.failures.filter((t) => now - t < policy.breakerWindowMs),
			now,
		];
		if (this.failures.length >= policy.breakerFailures) {
			this.host.log.error("Plugin instance is down after repeated failures", {
				instanceId: this.config.instanceId,
				reason,
			});
			this.update(because("down", why));
			return;
		}
		const delay = Math.min(
			policy.backoffMaxMs,
			policy.backoffMinMs * 2 ** (this.failures.length - 1),
		);
		this.host.log.warn("Plugin instance failed; restarting", {
			instanceId: this.config.instanceId,
			reason,
			delay,
		});
		this.update({
			...because("degraded", why),
			restarts: this.status.restarts + 1,
			nextAttemptAt: now + delay,
		});
		this.restartTimer = clock.setTimeout(() => this.start(), delay);
	}

	private receive(raw: unknown): void {
		busy.note(`plugin ${this.config.instanceId}`);
		busy.time(
			() => {
				const m = raw as Record<string, unknown> | null;
				const method = typeof m?.method === "string" ? m.method : "reply";
				let size = "";
				try {
					size = ` ${JSON.stringify(raw)?.length ?? 0} bytes`;
				} catch {
					// Not JSON: no size.
				}
				return `plugin ${this.config.instanceId} ${method}${size}`;
			},
			() => this.handle(raw),
		);
	}

	private handle(raw: unknown): void {
		const m = parseJsonRpc(raw);
		if (!m) return;
		if (!("method" in m)) {
			if (typeof m.id !== "number") return;
			const resolve = this.pending.get(m.id);
			this.pending.delete(m.id);
			resolve?.(m);
			return;
		}
		if (this.status.status === "starting") {
			if (this.early.length < 100) this.early.push(m);
			return;
		}
		const params = (m.params ?? {}) as Record<string, unknown>;
		const id = this.config.instanceId;
		/** Answers a request; a notification gets no answer. */
		const reply = (result: unknown) => {
			if ("id" in m) this.conn?.send({ jsonrpc: "2.0", id: m.id, result });
		};
		switch (m.method) {
			case "state.update": {
				const capability = String(params.capability);
				if (!this.status.provides.includes(capability)) {
					this.host.log.warn(
						"Plugin published a capability it does not provide",
						{ instanceId: id, capability },
					);
					return;
				}
				const refusedBefore =
					this.host.capabilities.refusedCapabilities(id).length;
				if (params.data === null)
					this.host.capabilities.withdraw(id, capability);
				else this.host.capabilities.update(id, capability, params.data);
				// Refused data shows the instance as degraded until it sends data that is accepted.
				if (
					this.host.capabilities.refusedCapabilities(id).length !==
					refusedBefore
				)
					this.host.publish();
				return;
			}
			case "health": {
				const status = params.status;
				if (status === "ok" || status === "degraded" || status === "down") {
					const reason =
						typeof params.reason === "string"
							? normaliseText(params.reason, "text", 200)
							: undefined;
					const said = pluginHealthMessages(
						this.config.pluginId,
						params.messages,
						this.config.locales,
					);
					// Only a note on a working instance may be admin-only: a degraded or down
					// instance always shows on the panel, whatever the plugin asks (design 9).
					const visibility =
						params.visibility === "admin" && status === "ok"
							? "admin"
							: "display";
					if (status !== this.status.status || reason !== this.status.reason)
						this.host.log[status === "ok" ? "info" : "warn"](
							"Plugin health changed",
							{
								instanceId: id,
								status,
								...(reason ? { reason } : {}),
							},
						);
					this.update({
						status,
						visibility,
						...(said
							? { reason: logText(said), messages: said }
							: reason !== undefined
								? { reason }
								: {}),
					});
					// A degraded plugin may say what of its data is out of date; one that is down has none that
					// is not.
					this.host.capabilities.setStale(
						id,
						status === "degraded" && Array.isArray(params.stale)
							? params.stale.map(String)
							: status !== "ok",
					);
				}
				return;
			}
			case "log": {
				const level = ["debug", "info", "warn", "error"].includes(
					String(params.level),
				)
					? (params.level as "info")
					: "info";
				const logger = this.host.log.child(id);
				// One line, so a plugin cannot forge further log entries (ADR-041).
				logger[level](
					normaliseText(String(params.message), "text", 500),
					params.data,
				);
				return;
			}
			case "timers.suggest": {
				this.host.onTimerSuggestion?.(id, params);
				return;
			}
			case "cast.load":
			case "cast.transport":
			case "cast.volume":
			case "cast.queued": {
				if (!this.is("cast-target")) {
					this.host.log.warn("A plugin that is not a cast target sent a cast", {
						instanceId: id,
					});
					return;
				}
				this.host.onCast?.(id, m.method, params);
				return;
			}
			case "cast.authorise": {
				const decision = this.is("cast-target")
					? (this.host.onCastAuthorise?.(id, params) ?? Promise.resolve("none"))
					: Promise.resolve("none");
				void decision.then(reply);
				return;
			}
			case "voice.invoke": {
				if (this.is("voice")) {
					void this.host
						.onVoice(id, String(params.commandId), params.args)
						.then(reply);
					return;
				}
				this.host.log.warn(
					"A plugin that is not a voice assistant asked for a command by voice",
					{ instanceId: id },
				);
				reply(NOT_VOICE);
				return;
			}
			case "voice.words": {
				if (this.is("voice")) this.host.onVoiceWords(id, params);
				else
					this.host.log.warn(
						"A plugin that is not a voice assistant sent words to show",
						{ instanceId: id },
					);
				return;
			}
			case "voice.wait": {
				if (this.is("voice")) this.host.onVoiceWait(params.ms);
				return;
			}
			case "command.invoke": {
				void this.host.commands
					.invoke(String(params.commandId), params.args, {
						channel: "plugin",
						source: `plugin:${id}`,
						pluginInstanceId: id,
					})
					.then(reply);
				return;
			}
		}
	}

	/** Asks for an item's page; null when it does not answer in time. */
	async webPage(id: string): Promise<unknown> {
		const { clock } = this.host;
		let timer: unknown;
		const reply = await Promise.race([
			this.request("web.page", { id }),
			new Promise<Reply>((r) => {
				timer = clock.setTimeout(
					() => r({ error: { message: "timeout" } }),
					5_000,
				);
			}),
		]);
		clock.clearTimeout(timer);
		return reply.result ?? null;
	}

	private request(method: string, params: unknown): Promise<Reply> {
		return this.conn
			? this.requestOn(this.conn, method, params)
			: Promise.resolve({ error: { message: "not connected" } });
	}

	private requestOn(
		conn: SdkConnection,
		method: string,
		params: unknown,
	): Promise<Reply> {
		const id = this.nextId++;
		return new Promise<Reply>((resolve) => {
			this.pending.set(id, resolve);
			try {
				conn.send({ jsonrpc: "2.0", id, method, params });
			} catch {
				this.pending.delete(id);
				resolve({ error: { message: "send failed" } });
			}
		});
	}

	private update(patch: Partial<InstanceStatus>): void {
		const next: InstanceStatus = { ...this.status, ...patch };
		if (patch.status && !("visibility" in patch)) next.visibility = "display";
		if (
			patch.status &&
			patch.status !== "degraded" &&
			patch.status !== "down" &&
			!("reason" in patch)
		)
			delete next.reason;
		if (!("messages" in patch) && (patch.status || "reason" in patch))
			delete next.messages;
		if (patch.status !== "degraded") delete next.nextAttemptAt;
		this.status = next;
		this.host.publish();
	}
}

export class PluginHost implements PluginGrants {
	private readonly supervisors = new Map<string, Supervisor>();
	/** Asks on the device whether a new sender may cast (DLNA D1), set by the core. */
	onCastAuthorise:
		((instanceId: string, params: unknown) => Promise<string>) | null = null;
	/** Receives cast notifications from cast target instances, set by the core. */
	onCast:
		((instanceId: string, method: string, params: unknown) => void) | null =
		null;
	/** Called when an instance is removed, set by the core. */
	onRemoved: ((instanceId: string) => void) | null = null;
	/**
	 * Builds an instance's configuration afresh from the current settings and keys, set by the
	 * shell; null when it would not start now. A retry uses it, so a key saved since the instance
	 * started takes effect.
	 */
	reconfigure: ((instanceId: string) => PluginInstanceConfig | null) | null =
		null;
	/** Receives `timers.suggest` offers (design 4.5), set by the core. */
	onTimerSuggestion: ((instanceId: string, params: unknown) => void) | null =
		null;

	constructor(
		readonly launcher: PluginLauncher,
		readonly state: StateTree,
		readonly capabilities: CapabilityStore,
		readonly commands: CommandRegistry,
		readonly health: HealthModel,
		readonly clock: Clock,
		readonly log: Logger,
		readonly policy: SupervisionPolicy = DEFAULT_SUPERVISION,
		/** The hub's own id, which plugins are told. */
		readonly hubId = "skyhold",
	) {
		commands.setGrants(this);
		capabilities.setRestriction(
			(id) => this.configs.get(id)?.restricted === true,
		);
		this.publish();
	}

	/**
	 * Explicit host grants (design 5.1). A `notify.raise` grant is limited by urgency (design 4.1):
	 * `notify.raise` allows `info` and `notice`; `notify.raise:alarm` and `notify.raise:interrupt`
	 * allow those urgencies as well.
	 */
	isGranted(instanceId: string, commandId: string, args?: unknown): boolean {
		const grants = this.configOf(instanceId)?.grants ?? [];
		if (commandId !== "notify.raise") return grants.includes(commandId);
		const urgency = (args as { urgency?: string } | undefined)?.urgency;
		if (urgency === "alarm" || urgency === "interrupt")
			return grants.includes(`notify.raise:${urgency}`);
		return (
			grants.includes("notify.raise") ||
			grants.includes("notify.raise:alarm") ||
			grants.includes("notify.raise:interrupt")
		);
	}

	add(config: PluginInstanceConfig): void {
		if (this.supervisors.has(config.instanceId))
			throw new Error(`Plugin instance ${config.instanceId} exists`);
		const supervisor = new Supervisor(config, this);
		this.supervisors.set(config.instanceId, supervisor);
		this.configs.set(config.instanceId, config);
		supervisor.start();
	}

	/** Running instances' process ids, for memory supervision (ADR-035). */
	processes(): Array<{ instanceId: string; pid: number }> {
		return [...this.supervisors.entries()].flatMap(([instanceId, s]) => {
			const pid = s.pid();
			return pid === undefined ? [] : [{ instanceId, pid }];
		});
	}

	/** Restart an instance over its memory limit, through backoff (ADR-035). */
	overMemory(instanceId: string, reason: HealthMessage): void {
		this.supervisors.get(instanceId)?.exceeded(reason);
	}

	/**
	 * Retry now: ends backoff or an open circuit breaker. `plugin.restart` and the admin remote.
	 * If its settings or keys changed since it started, it starts again with the new ones.
	 */
	async restart(instanceId: string): Promise<void> {
		const s = this.supervisors.get(instanceId);
		if (!s)
			throw new CommandError("unknown-instance", "No such plugin instance");
		const fresh = this.reconfigure?.(instanceId);
		const current = this.configs.get(instanceId);
		if (
			fresh &&
			current &&
			(JSON.stringify(fresh.settings) !== JSON.stringify(current.settings) ||
				JSON.stringify(fresh.credentials) !==
					JSON.stringify(current.credentials))
		)
			return this.replace(fresh);
		s.retry();
	}

	/** Stop an instance and forget it and its capability data (configuration changed). */
	async remove(instanceId: string): Promise<void> {
		const s = this.supervisors.get(instanceId);
		if (!s) return;
		await s.stop();
		this.supervisors.delete(instanceId);
		this.configs.delete(instanceId);
		this.capabilities.remove(instanceId);
		this.onRemoved?.(instanceId);
		this.health.clear(`plugin:${instanceId}`);
		this.publish();
	}

	/** Start an instance again with new settings or credentials. */
	async replace(config: PluginInstanceConfig): Promise<void> {
		await this.remove(config.instanceId);
		this.add(config);
	}

	/**
	 * Test connection (ADR-031): start a short-lived copy of the plugin, send `probe` as its only
	 * request (no `hello`, so it never starts or joins the hub), then stop it. The config's
	 * settings and credentials are unsaved values and are never stored or logged.
	 */
	async probe(
		config: PluginInstanceConfig,
		timeoutMs = 15_000,
	): Promise<ProbeResult> {
		const r = oneShotResult(
			await this.oneShot(
				config,
				"probe",
				{
					settings: config.settings,
					credentials: config.credentials,
					hubId: this.hubId,
				},
				timeoutMs,
			),
			"Test connection is not available for this plugin",
			"The test failed",
		);
		if (!r.ok) return { ok: false, code: r.code, message: r.message };
		const result = (r.result ?? { ok: false, code: "error" }) as ProbeResult;
		const connections = Array.isArray(result.connections)
			? result.connections
					.filter(
						(c) =>
							typeof c === "object" &&
							c !== null &&
							typeof c.id === "string" &&
							c.id.length <= 64,
					)
					.slice(0, 20)
					.map((c) => ({
						id: c.id,
						ok: c.ok === true,
						...(typeof c.code === "string" ? { code: c.code } : {}),
						...(text(c.message, 300) ? { message: text(c.message, 300) } : {}),
					}))
			: undefined;
		return {
			ok: result.ok === true,
			...(result.code ? { code: result.code } : {}),
			...(text(result.message, 300)
				? { message: text(result.message, 300) }
				: {}),
			...(connections?.length ? { connections } : {}),
		};
	}

	/**
	 * One step of signing an instance in from the admin remote (ADR-031): a
	 * short-lived copy of the plugin receives `signIn` as its only request, like `probe`. The
	 * result may carry credentials; the caller stores them and never logs or forwards them.
	 */
	async signIn(
		config: PluginInstanceConfig,
		params: SignInParams,
		timeoutMs = 20_000,
	): Promise<SignInResult> {
		const r = oneShotResult(
			await this.oneShot(config, "signIn", params, timeoutMs),
			"This plugin has no sign-in",
			"Signing in failed",
		);
		if (!r.ok) return { status: "failed", code: r.code, message: r.message };
		return checkSignInResult(r.result);
	}

	/**
	 * Choices for the admin remote's settings form (ADR-031): a short-lived copy of
	 * the plugin receives `lookup` as its only request, like `probe`. The result is trimmed to
	 * plain, bounded text before it reaches the remote.
	 */
	async lookup(
		config: PluginInstanceConfig,
		params: LookupParams,
		timeoutMs = 30_000,
	): Promise<LookupResult> {
		const r = oneShotResult(
			await this.oneShot(config, "lookup", params, timeoutMs),
			"This plugin offers no choices",
			"The lookup failed",
		);
		if (!r.ok) return { ok: false, code: r.code, message: r.message };
		return checkLookupResult(r.result);
	}

	/** Start a plugin process, send one request without `hello`, and stop it. */
	private oneShot(
		config: PluginInstanceConfig,
		method: string,
		params: unknown,
		timeoutMs: number,
	): Promise<OneShotOutcome> {
		type Out = OneShotOutcome;
		return new Promise<Out>((resolve) => {
			let done = false;
			let conn: SdkConnection | null = null;
			const finish = (out: Out) => {
				if (done) return;
				done = true;
				this.clock.clearTimeout(timer);
				conn?.kill();
				resolve(out);
			};
			const timer = this.clock.setTimeout(
				() => finish({ kind: "timeout" }),
				timeoutMs,
			);
			try {
				conn = this.launcher(config);
			} catch {
				finish({ kind: "start" });
				return;
			}
			conn.onExit(() => finish({ kind: "exit" }));
			conn.onMessage((raw) => {
				const m = raw as {
					id?: unknown;
					result?: unknown;
					error?: { code?: number };
				};
				if (m?.id !== method) return;
				if (m.error)
					finish({
						kind: "error",
						...(typeof m.error.code === "number" ? { code: m.error.code } : {}),
					});
				else finish({ kind: "result", result: m.result });
			});
			conn.send({
				jsonrpc: "2.0",
				id: method,
				method,
				params: withNetwork(config, params),
			});
		});
	}

	/** A cast target instance has started; set by the core. */
	onCastTarget: (instanceId: string) => void = () => {};
	/** A voice assistant has started; set by the core. */
	onVoiceAssistant: (instanceId: string) => void = () => {};
	/** A voice assistant asks for a command for someone who spoke (ADR-047); set by the core. */
	onVoice: (
		instanceId: string,
		commandId: string,
		args: unknown,
	) => Promise<CommandResult> = () => Promise.resolve(NOT_VOICE);
	/** What a voice assistant heard and says, which is never logged; set by the core. */
	onVoiceWords: (instanceId: string, words: unknown) => void = () => {};
	onVoiceWait: (ms: unknown) => void = () => {};

	/** The instances of a kind that have started. */
	ofKind(kind: PluginKind): string[] {
		return [...this.supervisors].flatMap(([id, s]) => (s.is(kind) ? [id] : []));
	}

	/**
	 * The instances set up that are of a kind, or provide a capability, whether they have started or
	 * not: one that fails to start is still what its manifest says.
	 */
	setUpAs({
		kind,
		provides,
	}: {
		kind?: PluginKind;
		provides?: CapabilityId;
	}): string[] {
		return [...this.configs].flatMap(([id, { manifest }]) => {
			const status = this.status(id);
			const is =
				(kind &&
					(status?.kinds?.includes(kind) || manifest?.kinds?.includes(kind))) ||
				(provides &&
					(status?.provides.includes(provides) ||
						manifest?.provides?.includes(provides)));
			return is ? [id] : [];
		});
	}

	/**
	 * Unbounded media (ADR-019): cast targets, or the host grant `media:unbounded`.
	 * The grant comes only from the host configuration.
	 */
	mayStreamUnbounded(instanceId: string): boolean {
		return (
			this.supervisors.get(instanceId)?.is("cast-target") === true ||
			(this.configOf(instanceId)?.grants ?? []).includes("media:unbounded")
		);
	}

	/**
	 * Tells `media.players` providers which devices are this hub's own cast targets, so they can
	 * recognise it among their speakers: everyone when a cast target has started, else the one
	 * instance that has.
	 */
	shareHubDevices(started: string): void {
		const ids = [...this.supervisors.values()].flatMap((s) =>
			s.status.castDeviceId && s.is("cast-target")
				? [s.status.castDeviceId]
				: [],
		);
		const all = !!this.supervisors.get(started)?.status.castDeviceId;
		for (const [id, s] of this.supervisors)
			if (
				(all || id === started) &&
				s.status.provides.includes("media.players")
			)
				s.notify("hub.devices", { ids });
	}

	/** The page of an instance's web widget that shows one of its items, or null. */
	async webPage(
		instanceId: string,
		id: string,
	): Promise<{ key: string; url: string } | null> {
		const s = this.supervisors.get(instanceId);
		if (!s?.status.webPages) return null;
		const r = (await s.webPage(id)) as
			{ key?: unknown; url?: unknown } | null | undefined;
		if (typeof r?.key !== "string" || typeof r.url !== "string") return null;
		const decl = s.status.webWidgets?.find((w) => w.key === r.key);
		// The page must be one its own declaration allows.
		return decl && webInScope(r.url, decl.scope)
			? { key: r.key, url: r.url }
			: null;
	}

	/** Send a notification to a running instance (for example `cast.status`). */
	notify(instanceId: string, method: string, params: unknown): void {
		this.supervisors.get(instanceId)?.notify(method, params);
	}

	instanceIds(): string[] {
		return [...this.supervisors.keys()];
	}

	async stopAll(): Promise<void> {
		await Promise.all([...this.supervisors.values()].map((s) => s.stop()));
	}

	registerCommands(registry: CommandRegistry): void {
		registry.register<{ instanceId: string }, void>({
			commandId: "plugin.restart",
			exposure: ["ui"],
			args: {
				type: "object",
				additionalProperties: false,
				required: ["instanceId"],
				properties: {
					instanceId: { type: "string", minLength: 1, maxLength: 64 },
				},
			},
			handler: ({ instanceId }) => this.restart(instanceId),
		});
	}

	status(instanceId: string): InstanceStatus | undefined {
		return this.supervisors.get(instanceId)?.status;
	}

	statuses(): InstanceStatus[] {
		return [...this.supervisors.values()].map((s) => s.status);
	}

	/** Send a capability query to one instance (ADR-020); the caller validates both ends. */
	query(
		instanceId: string,
		capability: string,
		query: string,
		params: unknown,
		signal?: AbortSignal,
	): Promise<Reply> {
		const s = this.supervisors.get(instanceId);
		return s
			? s.query(capability, query, params, signal)
			: Promise.resolve({ error: { message: "unknown instance" } });
	}

	private readonly pluginCommands = new Set<string>();

	/**
	 * Register a plugin's own commands (ADR-011) the first time an instance of it declares them:
	 * UI-only, in the plugin's namespace, with a required `instanceId` that picks the instance.
	 */
	registerPluginCommands(pluginId: string, decls: unknown[]): void {
		const prefix = `plugin.${pluginId}.`;
		for (const raw of decls) {
			const decl = raw as Partial<CommandDecl> | null;
			const commandId = decl?.commandId;
			if (typeof commandId !== "string" || this.pluginCommands.has(commandId))
				continue;
			const args = decl!.args as
				| { properties?: Record<string, unknown>; required?: string[] }
				| undefined;
			if (
				!commandId.startsWith(prefix) ||
				!args ||
				typeof args !== "object" ||
				(args as { type?: unknown }).type !== "object"
			) {
				this.log.warn("Ignored a plugin command declaration", {
					pluginId,
					commandId: String(commandId).slice(0, 100),
				});
				continue;
			}
			try {
				this.commands.register<Record<string, unknown>, unknown>({
					commandId,
					exposure: ["ui"],
					...(decl!.requiresLocalConfirmation === true
						? { requiresLocalConfirmation: true }
						: {}),
					args: {
						...(args as Record<string, unknown>),
						type: "object",
						additionalProperties: false,
						required: [
							"instanceId",
							...(Array.isArray(args.required) ? args.required : []),
						],
						properties: {
							...(args.properties ?? {}),
							instanceId: { type: "string", minLength: 1, maxLength: 64 },
						},
					},
					handler: async ({ instanceId, ...rest }) => {
						const id = String(instanceId);
						if (this.configOf(id)?.pluginId !== pluginId)
							throw new CommandError(
								"unknown-instance",
								"No such plugin instance",
							);
						const reply = await this.command(id, commandId, rest);
						if (reply.error) {
							const code = reply.error.data?.code;
							throw new CommandError(
								["not connected", "connection lost", "timeout"].includes(
									reply.error.message,
								)
									? "unavailable"
									: typeof code === "string" && /^[a-z][a-z-]{0,39}$/.test(code)
										? code
										: "provider-error",
								"The plugin could not do that",
							);
						}
						return reply.result;
					},
				});
				this.pluginCommands.add(commandId);
			} catch (error) {
				this.log.warn("Could not register a plugin command", {
					pluginId,
					commandId,
					error: (error as Error).message,
				});
			}
		}
	}

	/** Route a command to one instance (ADR-023); the caller has checked exposure and args. */
	command(
		instanceId: string,
		commandId: string,
		args: unknown,
	): Promise<Reply> {
		const s = this.supervisors.get(instanceId);
		if (!s) return Promise.resolve({ error: { message: "unknown instance" } });
		if (!s.status.commands.includes(commandId))
			return Promise.resolve({ error: { message: "not supported" } });
		return s.command(commandId, args);
	}

	/** The media client of a running instance that serves media (ADR-019). */
	media(instanceId: string): MediaClient | null {
		return this.supervisors.get(instanceId)?.media() ?? null;
	}

	private readonly configs = new Map<string, PluginInstanceConfig>();

	private configOf(instanceId: string): PluginInstanceConfig | undefined {
		return this.configs.get(instanceId);
	}

	publish(): void {
		const instances = Object.fromEntries(
			[...this.supervisors].map(([id, s]) => [id, s.status]),
		);
		this.state.set("plugins.instances", instances);
		for (const s of this.supervisors.values()) {
			const { instanceId, status, reason, messages, visibility } = s.status;
			const refused = this.capabilities.refusedCapabilities(instanceId);
			if (status === "ok" && refused.length) {
				// A working instance whose data is refused is degraded, on the panel too: consumers
				// see its last accepted data, marked stale (design 9, ADR-041).
				this.health.report(
					`plugin:${instanceId}`,
					"plugin",
					"degraded",
					[
						message("problems.plugin.refusedData", {
							capabilities: list(refused),
						}),
					],
					"display",
				);
				continue;
			}
			this.health.report(
				`plugin:${instanceId}`,
				"plugin",
				status === "starting" ? "degraded" : status,
				messages ??
					reason ??
					(status === "starting"
						? [message("problems.plugin.starting")]
						: undefined),
				visibility ?? "display",
			);
		}
	}
}
