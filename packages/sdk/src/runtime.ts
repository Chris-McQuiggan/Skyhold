/**
 * Plugin-side runtime: runs inside the plugin's utility process and speaks JSON-RPC over
 * `process.parentPort` (ADR-012). A plugin calls `runPlugin` with its handlers; the runtime
 * answers heartbeats and shutdown, and gives the plugin functions to publish data and health.
 */
import type { CapabilityId } from "./capabilities";
import { toHealthReasons, type HealthReason, type HealthWhy } from "./health";
import { MediaServer, type MediaChannel, type MediaHandler } from "./media";
import { installNetworkPolicy, type NetworkPolicy } from "./net";
import type {
	CastAuthorise,
	CastAuthoriseAnswer,
	CastLoad,
	CastStatus,
	CastTransport,
	CastVolume,
} from "./cast";
import {
	JSON_RPC_ERRORS,
	parseJsonRpc,
	SDK_API_VERSION,
	type WebPage,
	type HealthParams,
	type HelloParams,
	type CapabilityQueryParams,
	type CommandDecl,
	type HelloClaims,
	type HelloResult,
	type WidgetTemplate,
	type JsonRpcMessage,
	type LogParams,
	type LookupParams,
	type LookupResult,
	type PluginHealth,
	type PluginKind,
	type MediaProgressParams,
	type ProbeParams,
	type ProbeResult,
	type SignInParams,
	type SignInResult,
	type TimersSuggestParams,
	type WebWidgetDecl,
} from "./protocol";
import type { VoiceResult, VoiceState, VoiceWords } from "./voice";

export interface PluginTransport {
	send(message: JsonRpcMessage): void;
	onMessage(listener: (message: unknown) => void): void;
	/** Called once the host hands over the media port (ADR-019). */
	onMediaChannel?(listener: (channel: MediaChannel) => void): void;
}

/** Answers one capability query (ADR-020). Parameters arrive already checked by the core. */
export type QueryHandler = (
	params: unknown,
	ctx: PluginContext,
) => Promise<unknown> | unknown;

/**
 * Runs one command the core routes to this plugin: a provider-neutral command such as
 * `lists.add` with the provider's own ids (ADR-023), or one of the plugin's own commands
 * (ADR-011). Arguments arrive already checked by the core.
 */
export type CommandHandler = (
	args: unknown,
	ctx: PluginContext,
) => Promise<unknown> | unknown;

/**
 * Throw from a handler for an explainable failure; `code` reaches the caller's result. With
 * `health`, passing the error to `ctx.health` shows that reason in the reader's language.
 */
export class PluginError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly health?: HealthReason,
	) {
		super(message);
		this.name = "PluginError";
	}
}

export interface PluginContext {
	instanceId: string;
	/**
	 * The hub's own id: `instanceId` in config.jsonc, else its host name. No other hub in the
	 * house should have the same, so a service can tell several apart by it.
	 */
	hubId: string;
	settings: Record<string, unknown>;
	credentials: Record<string, string>;
	dataDir: string;
	/**
	 * What it has for a capability; null when it has nothing any more, as if it had never published:
	 * nobody is to see what it had.
	 */
	publish(capability: string, data: unknown): void;
	/**
	 * Its health, with why (ADR-043): a {@link HealthReason} (`hubReasons`, `healthReason`), a
	 * raised error, whose message is shown where nothing better is known, or English text.
	 */
	health(
		status: PluginHealth,
		reason?: HealthWhy,
		visibility?: HealthParams["visibility"],
		stale?: CapabilityId[],
	): void;
	log(level: LogParams["level"], message: string, data?: unknown): void;
	/** Offer a timer (design 4.5): the UI shows it; only a person's tap starts it. */
	suggestTimer(params: TimersSuggestParams): void;
	/** Request a core command; needs a host grant for this instance. */
	invoke(commandId: string, args?: unknown): Promise<unknown>;
	/** For `cast-target` plugins: feed the hub's media session (design 4.6). */
	cast: {
		load(load: CastLoad): void;
		transport(transport: CastTransport): void;
		volume(volume: CastVolume): void;
		/** Whether the sender queued an item to follow the one it plays. */
		queued(next: boolean): void;
		/** The hub asks to go on to the item queued next: load it and play it. */
		onSkip(listener: () => void): void;
		/** Ask on the hub whether a new sender may play (DLNA D1). */
		authorise(request: CastAuthorise): Promise<CastAuthoriseAnswer>;
		/** The session as the hub plays it. */
		onStatus(listener: (status: CastStatus) => void): void;
	};
	/** For `voice` plugins (ADR-047): act for a person who spoke. */
	voice: {
		/**
		 * Ask for a core command, which must be open to voice and granted to this instance. A
		 * refusal or a failure is an answer; it rejects only when the hub cannot take the request.
		 */
		invoke(commandId: string, args?: unknown): Promise<VoiceResult>;
		/** What can be offered: as it is now, once the hub has said so, and at each change. */
		onState(listener: (state: VoiceState) => void): void;
		/**
		 * What was heard and what is said, for the hub to show, each time with all of it. Null when
		 * nothing of it is to be shown any longer. See `VoiceState.words`.
		 */
		words(words: VoiceWords | null): void;
		/**
		 * The hub's own satellite is about to listen again, in case there is more: how long to give
		 * someone to begin to speak. Not for a question, which gets longer. See `VoiceState.endsWait`.
		 */
		wait(ms: number): void;
	};
}

export interface PluginDefinition {
	pluginId: string;
	version: string;
	provides: string[];
	/** Capability queries this plugin answers, by query name (for example `photos.list`). */
	queries?: Record<string, QueryHandler>;
	/** Commands the core routes to this plugin, by command id. */
	commands?: Record<string, CommandHandler>;
	/** Declarations of the plugin's own commands among `commands` (ADR-011). */
	commandDecls?: CommandDecl[];
	/** A cast target's own device id (for DLNA, its UDN), known before it starts. */
	castDeviceId?: (dataDir: string) => string;
	/** The hub's own cast targets, by device id: sent at start and when they change. */
	onHubDevices?: (ids: string[], ctx: PluginContext) => void;
	/** The page of its web widget that shows one of its items, by the plugin's own id. */
	webPage?: (
		id: string,
		ctx: PluginContext,
	) => Promise<WebPage | null> | WebPage | null;
	/** Serves media refs this plugin issued (ADR-019). */
	media?: MediaHandler;
	/** Which of `PLUGIN_KINDS` it is (design 5). */
	kinds?: PluginKind[];
	/**
	 * Configured widget templates (ADR-029): apps added for each new instance. A function works
	 * them out from the instance's settings when `hello` arrives (a person's name, for example).
	 */
	widgets?:
		| WidgetTemplate[]
		| ((settings: Record<string, unknown>) => WidgetTemplate[]);
	/**
	 * T3 web widgets (ADR-033), worked out from the instance's settings when `hello` arrives,
	 * before `start`. Throwing or returning nothing offers none.
	 */
	webWidgets?(settings: Record<string, unknown>): WebWidgetDecl[];
	/** The hub player's progress with this plugin's items (ADR-030); declares `progress`. */
	onProgress?(progress: MediaProgressParams, ctx: PluginContext): void;
	start(ctx: PluginContext): Promise<void> | void;
	stop?(): Promise<void> | void;
	/**
	 * Test connection (ADR-031): one read-only request with these unsaved values. Runs in a
	 * process that never receives `hello`, so it must not depend on `start`.
	 */
	probe?(params: ProbeParams): Promise<ProbeResult>;
	/** Sign-in from the admin remote (ADR-031): one step, in a short-lived process. */
	signIn?(params: SignInParams): Promise<SignInResult>;
	/**
	 * Choices for the admin remote's settings form (ADR-031), in a short-lived
	 * process like `probe`.
	 */
	lookup?(params: LookupParams): Promise<LookupResult>;
}

/** The transport of a utility process: Electron's `process.parentPort`. */
export function parentPortTransport(): PluginTransport {
	interface PortMain {
		postMessage(m: unknown): void;
		on(
			e: "message",
			l: (e: { data: unknown; ports?: PortMain[] }) => void,
		): void;
		start?(): void;
	}
	const port = (process as unknown as { parentPort?: PortMain }).parentPort;
	if (!port) throw new Error("Not running in a utility process");
	const messageListeners: Array<(m: unknown) => void> = [];
	const mediaListeners: Array<(c: MediaChannel) => void> = [];
	port.on("message", (e) => {
		const media = e.ports?.[0];
		if (media && (e.data as { skyMediaPort?: boolean })?.skyMediaPort) {
			const channel: MediaChannel = {
				post: (frame) => media.postMessage(frame),
				onFrame: (l) => {
					media.on("message", (ev) => l(ev.data));
					media.start?.();
				},
			};
			mediaListeners.forEach((l) => l(channel));
			return;
		}
		messageListeners.forEach((l) => l(e.data));
	});
	return {
		send: (m) => port.postMessage(m),
		onMessage: (l) => messageListeners.push(l),
		onMediaChannel: (l) => mediaListeners.push(l),
	};
}

export function runPlugin(
	definition: PluginDefinition,
	transport: PluginTransport = parentPortTransport(),
): void {
	let nextId = 1;
	const pending = new Map<
		number,
		{ resolve: (v: unknown) => void; reject: (e: Error) => void }
	>();
	const notify = (method: string, params: unknown) =>
		transport.send({ jsonrpc: "2.0", method, params });
	const ask = (method: string, params: unknown) =>
		new Promise<unknown>((resolve, reject) => {
			const id = nextId++;
			pending.set(id, { resolve, reject });
			transport.send({ jsonrpc: "2.0", id, method, params });
		});
	let context: PluginContext | null = null;
	const castListeners: Array<(status: CastStatus) => void> = [];
	const skipListeners: Array<() => void> = [];
	const voiceListeners: Array<(state: VoiceState) => void> = [];
	let voiceState: VoiceState | null = null;
	const { media } = definition;
	if (media)
		transport.onMediaChannel?.((channel) => new MediaServer(channel, media));

	/** Holds the checked network helpers to what the host sent (ADR-035), and logs refusals. */
	const holdTo = (policy: NetworkPolicy | undefined) =>
		installNetworkPolicy(policy ?? null, (host) =>
			notify("log", {
				level: "warn",
				message: "Network request refused: not in the plugin's manifest",
				data: { host },
			}),
		);

	transport.onMessage(async (raw) => {
		const m = parseJsonRpc(raw);
		if (!m) return;
		if (!("method" in m)) {
			if (typeof m.id !== "number") return;
			const p = pending.get(m.id);
			if (!p) return;
			pending.delete(m.id);
			if ("error" in m) p.reject(new Error(m.error.message));
			else p.resolve(m.result);
			return;
		}
		const id = "id" in m ? m.id : undefined;
		const reply = (result: unknown) =>
			id !== undefined && transport.send({ jsonrpc: "2.0", id, result });
		const fail = (code: number, message: string) =>
			id !== undefined &&
			transport.send({ jsonrpc: "2.0", id, error: { code, message } });
		try {
			switch (m.method) {
				case "hello": {
					const params = m.params as HelloParams;
					holdTo(params.network);
					if (params.apiVersion !== SDK_API_VERSION)
						return fail(
							JSON_RPC_ERRORS.invalidParams,
							"Unsupported API version",
						);
					const ctx: PluginContext = {
						instanceId: params.instanceId,
						hubId: params.hubId ?? "skyhold",
						settings: params.settings,
						credentials: params.credentials,
						dataDir: params.dataDir,
						publish: (capability, data) =>
							notify("state.update", { capability, data }),
						health: (status, reason, visibility, stale) => {
							const r = reason ? toHealthReasons(reason) : undefined;
							notify("health", {
								status,
								...(r?.text ? { reason: r.text } : {}),
								...(r?.reasons.length ? { messages: r.reasons } : {}),
								...(visibility ? { visibility } : {}),
								...(stale ? { stale } : {}),
							} satisfies HealthParams);
						},
						log: (level, message, data) =>
							notify("log", {
								level,
								message,
								...(data === undefined ? {} : { data }),
							}),
						suggestTimer: (suggestion) => notify("timers.suggest", suggestion),
						cast: {
							load: (load) => notify("cast.load", load),
							transport: (command) => notify("cast.transport", command),
							volume: (volume) => notify("cast.volume", volume),
							queued: (next) => notify("cast.queued", { next }),
							onSkip: (listener) => void skipListeners.push(listener),
							authorise: (request) =>
								ask("cast.authorise", request).then(
									(answer) => answer as CastAuthoriseAnswer,
									// An older host does not know the request: nobody answered.
									() => "none",
								),
							onStatus: (listener) => void castListeners.push(listener),
						},
						voice: {
							invoke: (commandId, args) =>
								ask("voice.invoke", {
									commandId,
									args,
								}) as Promise<VoiceResult>,
							onState: (listener) => {
								voiceListeners.push(listener);
								if (voiceState) listener(voiceState);
							},
							words: (words) => notify("voice.words", words ?? {}),
							wait: (ms) => notify("voice.wait", { ms }),
						},
						invoke: (commandId, args) =>
							ask("command.invoke", { commandId, args }),
					};
					context = ctx;
					const result: HelloResult = {
						pluginId: definition.pluginId,
						version: definition.version,
						...helloClaims(definition),
						...castDeviceOf(definition, params.dataDir),
						...(definition.webPage ? { webPages: true } : {}),
						...widgetsOf(definition, params.settings),
						...webWidgetsOf(definition, params.settings),
					};
					reply(result);
					await definition.start(ctx);
					return;
				}
				case "heartbeat":
					return reply("ok");
				case "hub.devices":
					if (context)
						definition.onHubDevices?.(
							(m.params as { ids: string[] }).ids,
							context,
						);
					return;
				case "media.progress":
					if (context)
						definition.onProgress?.(m.params as MediaProgressParams, context);
					return;
				case "cast.status":
					for (const l of castListeners) l(m.params as CastStatus);
					return;
				case "cast.skip":
					for (const l of skipListeners) l();
					return;
				case "voice.state":
					voiceState = m.params as VoiceState;
					for (const l of voiceListeners) l(voiceState);
					return;
				case "capability.query": {
					const { capability, query, params } =
						m.params as CapabilityQueryParams;
					const handler = definition.queries?.[query];
					if (!context || !handler || !definition.provides.includes(capability))
						return fail(
							JSON_RPC_ERRORS.methodNotFound,
							`Unknown query ${query}`,
						);
					return reply(await handler(params, context));
				}
				case "command.invoke": {
					const { commandId, args } = m.params as {
						commandId: string;
						args?: unknown;
					};
					const handler = definition.commands?.[commandId];
					if (!context || !handler)
						return fail(
							JSON_RPC_ERRORS.methodNotFound,
							`Unknown command ${commandId}`,
						);
					const result = await handler(args ?? {}, context);
					return reply(result === undefined ? null : result);
				}
				case "web.page": {
					const { id: item } = m.params as { id: string };
					if (!context || !definition.webPage)
						return fail(JSON_RPC_ERRORS.methodNotFound, "No pages");
					return reply((await definition.webPage(item, context)) ?? null);
				}
				case "probe": {
					if (!definition.probe)
						return fail(
							JSON_RPC_ERRORS.methodNotFound,
							"probe is not supported",
						);
					const params = (m.params ?? {}) as Partial<ProbeParams>;
					holdTo(params.network);
					return reply(
						await definition.probe({
							settings: params.settings ?? {},
							credentials: params.credentials ?? {},
							...(params.hubId ? { hubId: params.hubId } : {}),
						}),
					);
				}
				case "signIn": {
					if (!definition.signIn)
						return fail(
							JSON_RPC_ERRORS.methodNotFound,
							"signIn is not supported",
						);
					holdTo((m.params as SignInParams | undefined)?.network);
					return reply(await definition.signIn(m.params as SignInParams));
				}
				case "lookup": {
					if (!definition.lookup)
						return fail(
							JSON_RPC_ERRORS.methodNotFound,
							"lookup is not supported",
						);
					holdTo((m.params as LookupParams | undefined)?.network);
					return reply(await definition.lookup(m.params as LookupParams));
				}
				case "shutdown":
					await definition.stop?.();
					reply("ok");
					return;
				default:
					return fail(
						JSON_RPC_ERRORS.methodNotFound,
						`Unknown method ${String(m.method)}`,
					);
			}
		} catch (error) {
			if (error instanceof PluginError && id !== undefined)
				transport.send({
					jsonrpc: "2.0",
					id,
					error: {
						code: JSON_RPC_ERRORS.internal,
						message: error.message,
						data: { code: error.code },
					},
				});
			else fail(JSON_RPC_ERRORS.internal, (error as Error).message);
		}
	});
}

/**
 * What a plugin claims in `hello` regardless of the instance: these must lie within its
 * manifest (ADR-035), and a plugin's tests compare them with it (`manifestMismatches`).
 */
export function helloClaims(definition: PluginDefinition): HelloClaims {
	return {
		provides: definition.provides,
		...(definition.queries ? { queries: Object.keys(definition.queries) } : {}),
		...(definition.media ? { media: true } : {}),
		...(definition.commands
			? { commands: Object.keys(definition.commands) }
			: {}),
		...(definition.commandDecls
			? { commandDecls: definition.commandDecls }
			: {}),
		...(definition.kinds ? { kinds: definition.kinds } : {}),
		...(definition.onProgress ? { progress: true } : {}),
	};
}

function castDeviceOf(
	definition: PluginDefinition,
	dataDir: string,
): { castDeviceId?: string } {
	try {
		const id = definition.castDeviceId?.(dataDir);
		return id ? { castDeviceId: id } : {};
	} catch {
		return {};
	}
}

function widgetsOf(
	definition: PluginDefinition,
	settings: Record<string, unknown>,
): { widgets?: WidgetTemplate[] } {
	try {
		const w = definition.widgets;
		const list = typeof w === "function" ? w(settings) : w;
		return list?.length ? { widgets: list } : {};
	} catch {
		return {};
	}
}

function webWidgetsOf(
	definition: PluginDefinition,
	settings: Record<string, unknown>,
): { webWidgets?: WebWidgetDecl[] } {
	try {
		const list = definition.webWidgets?.(settings);
		return list?.length ? { webWidgets: list } : {};
	} catch {
		return {};
	}
}
