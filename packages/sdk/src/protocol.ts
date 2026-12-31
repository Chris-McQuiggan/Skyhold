/**
 * SDK boundary protocol: JSON-RPC 2.0 (design 5.4, ADR-012). Envelope types, the API version,
 * the method list and each method's parameters.
 */

import type { HealthReason } from "./health";
import type { NetworkPolicy } from "./net";
import type { PlayingKind } from "./voice";

export const SDK_API_VERSION = 1;
/**
 * Additions within API version 1 that a plugin may or may not support. Minor 1: `probe`
 * (ADR-031), a read-only connection test with unsaved settings. Minor 2: `signIn` (ADR-031) and
 * web widget declarations in `hello` (ADR-033). Minor 4: a result for each connection in `probe`.
 * Minor 5: `lookup`, choices for a settings form (ADR-031). Minor 6: `network`, the instance's
 * resolved network declaration, with `hello`, `probe`, `lookup` and `signIn` (ADR-035). Minor 7:
 * what a cast's sender queued next (`cast.queued`, `cast.skip`), and a web widget's `nextKey`
 * (ADR-050). Minor 8: voice assistants (ADR-047), with the kind `voice`, `voice.invoke`,
 * `voice.state` and `voice.words`; a manifest's `pairing`; and `hubId`, with `hello` and `probe`.
 * Minor 9: a web widget's `search` (ADR-050) and other `names`. Minor 10: `stale` in `health`.
 * Minor 11: no data in `state.update`, for a capability that it has nothing of any more. Minor 12:
 * `voice.wait`, and `endsWait` in `voice.state` (ADR-048).
 */
export const SDK_API_MINOR = 12;

export type JsonRpcId = string | number;

export interface JsonRpcRequest<P = unknown> {
	jsonrpc: "2.0";
	id: JsonRpcId;
	method: string;
	params?: P;
}

export interface JsonRpcNotification<P = unknown> {
	jsonrpc: "2.0";
	method: string;
	params?: P;
}

export interface JsonRpcSuccess<R = unknown> {
	jsonrpc: "2.0";
	id: JsonRpcId;
	result: R;
}

export interface JsonRpcFailure {
	jsonrpc: "2.0";
	id: JsonRpcId | null;
	error: { code: number; message: string; data?: unknown };
}

export type JsonRpcMessage =
	JsonRpcRequest | JsonRpcNotification | JsonRpcSuccess | JsonRpcFailure;

export const SDK_METHODS = [
	"hello",
	"capabilities",
	"subscribe",
	"state.update",
	"capability.query",
	"command.invoke",
	"timers.suggest",
	"health",
	"log",
	"heartbeat",
	"shutdown",
	"probe",
	"signIn",
	"lookup",
] as const;

export type SdkMethod = (typeof SDK_METHODS)[number];

export type PluginHealth = "ok" | "degraded" | "down";

/**
 * Plugin kinds the core acts on (design 5): a cast target feeds the hub's media session
 * (`cast.ts`), and a voice assistant asks for commands for people who spoke (`voice.ts`).
 */
export const PLUGIN_KINDS = ["cast-target", "voice"] as const;
export type PluginKind = (typeof PLUGIN_KINDS)[number];

/** Parse one message from the boundary. Returns null for anything that is not JSON-RPC 2.0. */
export function parseJsonRpc(value: unknown): JsonRpcMessage | null {
	if (!value || typeof value !== "object") return null;
	const m = value as Record<string, unknown>;
	if (m.jsonrpc !== "2.0") return null;
	const idOk = typeof m.id === "string" || typeof m.id === "number";
	if (typeof m.method === "string") return m as unknown as JsonRpcMessage;
	if ((idOk || m.id === null) && ("result" in m || "error" in m))
		return m as unknown as JsonRpcMessage;
	return null;
}

// ---- Method parameters (API version 1) ---------------------------------------------------

/** Host -> plugin request, once per start. Credentials travel only here (ADR-012, ADR-014). */
export interface HelloParams {
	apiVersion: number;
	instanceId: string;
	/** Non-secret per-instance settings, validated by the host against the manifest. */
	settings: Record<string, unknown>;
	/** Secret values by name. Never logged, never echoed back. */
	credentials: Record<string, string>;
	/** Directory the plugin may write to. */
	dataDir: string;
	/** The hosts it may contact (minor 6, ADR-035); absent: not held to any. */
	network?: NetworkPolicy;
	/** The hub's own id (minor 8): see `PluginContext.hubId`. */
	hubId?: string;
}

export interface HelloResult {
	pluginId: string;
	version: string;
	provides: string[];
	/** Capability queries this plugin answers (ADR-020), for example `photos.list`. */
	queries?: string[];
	/** True when the plugin serves media on the media port (ADR-019). */
	media?: boolean;
	/** Commands the core may route to this plugin (ADR-023, ADR-011). */
	commands?: string[];
	/** The plugin's own commands, `plugin.<pluginId>.<name>` (ADR-011). */
	commandDecls?: CommandDecl[];
	/** Which of `PLUGIN_KINDS` it is. */
	kinds?: string[];
	/** A cast target's own device id (for DLNA, its UDN), for recognising this hub among players. */
	castDeviceId?: string;
	/** Wants `media.progress` notifications for its items the hub player plays (ADR-030). */
	progress?: boolean;
	/** Configured widget templates (ADR-029): apps the core adds when an instance is created. */
	widgets?: WidgetTemplate[];
	/** T3 web widgets this instance offers (design 4.2, ADR-010, ADR-033). */
	webWidgets?: WebWidgetDecl[];
	/** Answers `web.page`: the page of its own web widget that shows one of its items. */
	webPages?: boolean;
}

/**
 * What a plugin claims in `hello` whatever its settings (ADR-035): the host refuses an instance
 * whose claims are not within its manifest.
 */
export type HelloClaims = Pick<
	HelloResult,
	| "provides"
	| "queries"
	| "media"
	| "commands"
	| "commandDecls"
	| "kinds"
	| "progress"
>;

/** Answer to `web.page`: a page in one of the instance's declared web widgets. */
export interface WebPage {
	/** The declaration's key. */
	key: string;
	/** Inside that declaration's scope; the core checks it. */
	url: string;
}

/** The pages of a site that differ in one parameter: what each is about. */
export interface WebAddress {
	/** Without the parameter, such as `/watch`. */
	path: string;
	param: string;
}

/**
 * A T3 web widget a plugin instance offers (design 4.2, ADR-033): a page in its own view and
 * session partition, locked to a navigation scope (ADR-010). The plugin works the start URL and
 * scope out from its settings; it never runs code in the view, and cannot widen the scope later.
 */
export interface WebWidgetDecl {
	/** Stable within the plugin, `[a-z0-9-]`. */
	key: string;
	/** The app's name. */
	name: string;
	/**
	 * What else people may call it by voice, up to 8. An instance with a name of its own keeps the
	 * declaration's here.
	 */
	names?: string[];
	/** Icon name from the ui-kit icon set. */
	icon?: string;
	/** An absolute `https:` or `http:` URL inside the scope. */
	startUrl: string;
	/**
	 * `domain`: one host (and with `subdomains` its subdomains). `locked`: these origins only. An
	 * `open` scope is never declared by a plugin (ADR-010).
	 */
	scope:
		| { kind: "domain"; host: string; subdomains?: boolean }
		| { kind: "locked"; origins: string[] };
	/** The shell's media bridge may pause and read media in the page (ADR-022). */
	media?: boolean;
	/** Holds the view while open, not only while playing (design 4.2, Hold). */
	holdWhileOpen?: boolean;
	/** How long a closed or replaced one is kept for resuming; default 30 minutes, at most 24 hours. */
	resumeWindowMs?: number;
	/**
	 * The page has a mobile (touch) site that an instance may choose (ADR-033). Only
	 * declare it for a site that works when told it is a phone: YouTube does, YouTube Kids does not.
	 */
	mobileSite?: boolean;
	/** This instance uses the mobile site; kept only with `mobileSite`. */
	mobile?: boolean;
	/** The page's zoom relative to the canvas scale (0.25 to 3); default 1. */
	zoom?: number;
	/**
	 * The narrowest the page's layout goes, in CSS px (320 to 4000). In a narrower frame the shell
	 * zooms the page out to fit, so it never scrolls sideways (YouTube Kids needs about 1,002).
	 */
	minWidth?: number;
	/**
	 * Keep the playback position in the resume snapshot (needs `media`): the page URL gets
	 * `param` set to the whole seconds played, on the listed paths only (all paths when omitted).
	 * For example YouTube's `t` on `/watch`.
	 */
	position?: { param: string; paths?: string[] };
	/**
	 * The page's own keyboard shortcut for "play the next one" (needs `media`): a letter, with
	 * `Shift+` where it takes one. The hub presses it when someone asks for the next one while the
	 * page is what plays (ADR-050), and can then go back to the item before too, which it knows by
	 * `position`. Without it the page cannot be skipped from the hub. Not used on a mobile site.
	 */
	nextKey?: string;
	/**
	 * The hub can open the page on a search, read what is found and play one of those (ADR-050, needs
	 * `media`). Both addresses are at the start page's origin. Not used on a mobile site.
	 */
	search?: {
		/** The page that lists what is found; its parameter holds the words. */
		results: WebAddress;
		/**
		 * One of the things found; its parameter tells it from the others. The hub lists those that the
		 * page has a heading with a link to, in the order that a screen reader goes through them.
		 */
		item: WebAddress;
		/**
		 * Other pages of such things, up to 4: the beginnings of their paths, such as `/shorts/`, which
		 * what is `item`'s parameter comes after. They are listed too, and are opened as an `item`.
		 * What is played unseen is one of these only when nothing else is found.
		 */
		itemPaths?: string[];
		/** What those are. */
		finds: PlayingKind;
	};
	/**
	 * The highest video resolution the page is offered, as the short edge in pixels (144 to
	 * 4320). The shell's fixed preload declines larger formats when the page asks what it can
	 * decode (ADR-010). Without it the page decides.
	 */
	maxVideoHeight?: number;
}

/**
 * Host -> plugin request (ADR-031, minor version 2): one step of signing an instance
 * in to its service from the admin remote. Like `probe`, it is the only request a short-lived
 * process receives, without `hello`. The host keeps `state` and any credentials returned; the
 * administrator's browser sees only the code to approve and the outcome.
 */
export type SignInParams = {
	settings: Record<string, unknown>;
	/** The hosts it may contact (minor 6, ADR-035). */
	network?: NetworkPolicy;
	/** The instance's data directory, for a device id the service ties the sign-in to. */
	dataDir: string;
} & (
	| { action: "quick-connect" }
	| { action: "poll"; state: string }
	| { action: "password"; username: string; password: string }
	/** Sign out at the service (best effort) with the stored credentials. */
	| { action: "sign-out"; credentials: Record<string, string> }
);

export type SignInResult =
	/** Show `code` to the administrator to approve on a device already signed in. */
	| { status: "code"; code: string; state: string; expiresInSec?: number }
	| { status: "pending" }
	/** Signed in: the credentials to store, and things the administrator should check. */
	| {
			status: "done";
			credentials: Record<string, string>;
			account?: string;
			warnings?: string[];
	  }
	| { status: "signed-out" }
	| {
			status: "failed";
			code: ProbeCode | "refused" | "expired";
			message: string;
	  };

/**
 * A configured widget template (ADR-029). When an instance of the plugin first starts, the core
 * adds a configured widget (an app in the dock and Apps) from each template that applies to it,
 * with the listed capabilities mapped to that instance. The owner may rename, remap or remove it;
 * a removed one does not come back while the instance exists.
 */
export interface WidgetTemplate {
	/** Stable within the plugin, `[a-z0-9-]`. */
	key: string;
	/** A launchable widget type, for example `music`. */
	type: string;
	/** The app's name until the owner renames it. */
	name: string;
	/** Icon name from the ui-kit icon set; the type's icon when absent. */
	icon?: string;
	/** Capabilities of the type that map to the new instance; the rest stay on the core default. */
	capabilities: string[];
	/** Applies only to restricted (true) or unrestricted (false) instances. Absent: both. */
	restricted?: boolean;
}

/** Core to plugin (ADR-030): the hub player's progress with one of the plugin's items. */
export interface MediaProgressParams {
	/** The plugin's own item id. */
	id: string;
	state: "playing" | "paused" | "stopped" | "ended";
	positionSec: number;
	durationSec?: number;
}

/**
 * A plugin's own command (ADR-011). The core registers it UI-only, adds a required `instanceId`
 * argument, and validates arguments against `args` before they cross the boundary.
 */
export interface CommandDecl {
	/** Full id, `plugin.<pluginId>.<name>`. */
	commandId: string;
	/** JSON Schema of an object, in the core's supported subset. */
	args: Record<string, unknown>;
	/** A plugin may make its commands stricter, never looser. */
	requiresLocalConfirmation?: boolean;
}

/**
 * Host -> plugin request (ADR-031, minor version 1): Test connection. Sent to a short-lived
 * process as its only request, without `hello`, so the plugin never starts or joins the hub. The
 * plugin makes one read-only request with these unsaved values and reports the outcome. Nothing
 * is saved, and values are never logged or echoed back.
 */
export interface ProbeParams {
	settings: Record<string, unknown>;
	credentials: Record<string, string>;
	/** The hosts it may contact (minor 6, ADR-035). */
	network?: NetworkPolicy;
	/** The hub's own id (minor 8): see `PluginContext.hubId`. */
	hubId?: string;
}

export type ProbeCode =
	| "auth"
	| "certificate"
	| "unreachable"
	| "timeout"
	| "invalid"
	| "not-supported"
	| "error";

export interface ProbeResult {
	ok: boolean;
	/** Why it failed. */
	code?: ProbeCode;
	/** A short explanation safe to show the administrator; never a credential. */
	message?: string;
	/**
	 * Minor version 4 (ADR-031): for a plugin that declares connections in its
	 * manifest, the result of each one it tested, by connection id. `ok` is then whether every
	 * tested connection succeeded. A connection left out was not tested (no key given).
	 */
	connections?: ProbeConnectionResult[];
}

export interface ProbeConnectionResult {
	/** The connection's `id` in the plugin's manifest. */
	id: string;
	ok: boolean;
	code?: ProbeCode;
	message?: string;
}

/**
 * Host -> plugin request (ADR-031, minor version 5): choices for the admin remote's
 * settings form, such as stations matching a name. Like `probe`, it is the only request a
 * short-lived process receives, without `hello`, with the instance's saved settings and keys.
 * `kind` is the plugin's own; an unknown kind is answered `invalid`. Read-only: nothing is saved
 * but the plugin's own cache in `dataDir`.
 */
export interface LookupParams {
	kind: string;
	/** What the administrator typed, or the id a lookup is about (such as a station). */
	query?: string;
	settings: Record<string, unknown>;
	credentials: Record<string, string>;
	/** The instance's data directory, for a cache of reference data. */
	dataDir: string;
	/** The hosts it may contact (minor 6, ADR-035). */
	network?: NetworkPolicy;
}

export interface LookupItem {
	/** The value the form stores. */
	id: string;
	name: string;
	/** A few words shown with the name, such as the source and a code. */
	detail?: string;
}

export type LookupResult =
	| {
			ok: true;
			items: LookupItem[];
			/** Something the administrator should know, such as a source left out for want of a key. */
			notice?: string;
	  }
	| { ok: false; code: ProbeCode; message: string };

/** At most this many items reach the admin remote. */
export const MAX_LOOKUP_ITEMS = 200;

/** Host -> plugin request (ADR-020). The result is the query's result type. */
export interface CapabilityQueryParams {
	capability: string;
	query: string;
	params: unknown;
}

/** Plugin -> host notification: new data for one capability it provides. */
export interface StateUpdateParams {
	capability: string;
	data: unknown;
}

/** Plugin -> host notification. */
export interface HealthParams {
	status: PluginHealth;
	/** English, all of it: shown by a host that does not read `messages` (ADR-043). */
	reason?: string;
	/** The same as keyed reasons, each with its own English text, for the reader's language. */
	messages?: HealthReason[];
	/**
	 * Administrative detail is retained for admin views but omitted from the panel. Honoured only
	 * with `ok`: the host shows a degraded or down instance on the panel whatever this says.
	 */
	visibility?: "display" | "admin";
	/**
	 * With `degraded` (minor 10), the capabilities whose data is now only the last known: some, when a part of the
	 * service fails, or none, for a warning about one that still works. All of them when this is left out.
	 */
	stale?: string[];
}

/** Plugin -> host notification. Data is redacted again by the host before it is stored. */
export interface LogParams {
	level: "debug" | "info" | "warn" | "error";
	message: string;
	data?: unknown;
}

/**
 * Plugin -> host notification (design 4.5): offer a timer. It starts nothing; the UI shows the
 * offer and only a person's action starts a timer. `origin` carries the provider's own ids.
 */
export interface TimersSuggestParams {
	/** 1 s to 24 h. */
	durationMs: number;
	/** Shown on the offer and used as the timer's label; at most 40 characters. */
	label: string;
	origin: { recipe?: string; step?: string };
}

/** Plugin -> host request, evaluated as the `plugin` channel under the instance's grants. */
export interface CommandInvokeParams {
	commandId: string;
	args?: unknown;
}

export const JSON_RPC_ERRORS = {
	parse: -32700,
	invalidRequest: -32600,
	methodNotFound: -32601,
	invalidParams: -32602,
	internal: -32603,
} as const;
