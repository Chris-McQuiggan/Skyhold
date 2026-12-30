/**
 * Home Assistant datasource plugin (docs/plugins/home-assistant.md). Runs in its own utility
 * process. It subscribes to state, weather forecasts, to-do items and timer lists over the
 * WebSocket API and reads calendars over the REST API. The actions it calls are those of the commands
 * that the core routes to it: for to-do items (ADR-023), entities, and timers (ADR-049).
 */
import {
	assertNetworkAllowed,
	checkedFetch,
	imageType,
	type PluginDefinition,
	type CapabilityId,
	type PluginContext,
	type WeatherForecastEntry,
	invalidSettings,
	keepAlive,
	probeHttp,
	type ProbeParams,
	type ProbeResult,
	healthReason,
	hubReasons,
} from "@skyhold/sdk";
import {
	callService,
	createConnection,
	createSocket,
	createLongLivedTokenAuth,
	ERR_INVALID_AUTH,
	subscribeEntities,
	type Connection,
	type HassEntities,
} from "home-assistant-js-websocket";
import {
	calendarEvents,
	forecastEntries,
	presence,
	travel,
	weatherCurrent,
	type HaCalendarEvent,
	type HaForecast,
	type HaState,
	calendarHealth,
	errorText,
} from "./mapping";
import { changedPublisher } from "./publish";
import { transitStatus, type UnrecognisedTransitState } from "./transit";
import { Registries, REGISTRY_KINDS } from "./registries";
import { parseSettings, type HaSettings } from "./settings";
import { actionFor, entityInfos } from "./entities";
import { Following } from "./following";
import type { EntityInfo } from "@skyhold/sdk";
import {
	cameraInfos,
	doorbellNotification,
	parseStillRef,
	RingWatch,
} from "./doorbell";
import {
	todoCommands,
	todoList,
	todoState,
	type HaTodoItem,
	type TodoListInput,
} from "./todo";
import { TimerLists, type HaTimerEvent } from "./timers";
import packageJson from "../package.json";

/** The plugin's version: its package.json `version` (ADR-035). */
export const VERSION = packageJson.version;

const CALENDAR_REFRESH_MS = 10 * 60_000;
const PROVIDES: CapabilityId[] = [
	"weather.current",
	"weather.forecast",
	"calendar.events",
	"presence",
	"travel.time",
	"transit.status",
	"lists",
	"camera.stream",
	"entities",
	"timers",
];

let connection: Connection | null = null;
let calendarTimer: ReturnType<typeof setInterval> | null = null;
let calendarRetry: ReturnType<typeof setTimeout> | null = null;
let calendarsFailing = false;
/** A calendar that could not be read is tried again this soon, not at the next refresh. */
const CALENDAR_RETRY_MS = 30_000;
/** The latest still per camera, fetched ahead on a doorbell ring (the fast path). */
const stills = new Map<string, { bytes: Uint8Array; at: number }>();
let haUrl = "";
let haToken = "";
/** A still younger than this is served again rather than fetched. */
const STILL_FRESH_MS = 800;
/** When a fetch fails, an older still is refused, so a frozen picture never passes as current. */
const STILL_FALLBACK_MS = 10_000;

async function fetchStill(
	entity: string,
	small = false,
): Promise<{ bytes: Uint8Array } | null> {
	const key = small ? `${entity}:small` : entity;
	const cached = stills.get(key);
	if (cached && Date.now() - cached.at < STILL_FRESH_MS) return cached;
	const res = await checkedFetch(
		`${haUrl}/api/camera_proxy/${entity}${small ? "?width=960&height=540" : ""}`,
		{
			headers: { Authorization: `Bearer ${haToken}` },
			signal: AbortSignal.timeout(10_000),
		},
	).catch(() => null);
	if (!res?.ok)
		return cached && Date.now() - cached.at < STILL_FALLBACK_MS ? cached : null;
	const still = {
		bytes: new Uint8Array(await res.arrayBuffer()),
		at: Date.now(),
	};
	stills.set(key, still);
	return still;
}

/** Entities as last published, for checking routed calls. */
let published = new Map<string, EntityInfo>();

/** To-do lists by entity id, as last pushed by Home Assistant. */
const todoLists = new Map<string, TodoListInput>();

let context: PluginContext | null = null;

function connected(): Connection {
	if (!connection) throw new Error("not connected");
	return connection;
}
const isConnected = () => connection?.connected === true;

/** What an entity pushes. `Following` subscribes again itself: after a restart it may not be there yet. */
const subscribe = <E>(
	on: (event: E) => void,
	entity: string,
	type: string,
	more: Record<string, unknown> = {},
) =>
	connected().subscribeMessage<E>(
		on,
		{ type, entity_id: entity, ...more },
		{ resubscribe: false },
	);

/** A to-do list or a forecast that is followed. */
interface Followed {
	entity: string;
	what: string;
	/** The entity can give it when its `supported_features` have one of these, or when this is 0. */
	features: number;
	following: Pick<Following<never>, "is" | "follow" | "leave">;
	state?: HaState;
	/** The log says once why there is nothing to follow. */
	told?: true;
}
const followed: Followed[] = [];

/** `WeatherEntityFeature` flags (homeassistant/components/weather/const.py). */
const FORECAST_FEATURES = { daily: 1, hourly: 2, twice_daily: 4 } as const;
/** What the hours and the days come from: the first that the entity has. */
const FORECASTS = {
	hourly: ["hourly"],
	daily: ["daily", "twice_daily"],
} as const satisfies Record<string, HaForecast["type"][]>;

/** Publish what there is, once Home Assistant has told every state. */
let publishAgain: (() => void) | null = null;

const registries = new Registries({
	list: <T>(kind: string) =>
		connected().sendMessagePromise<T[]>({
			type: `config/${kind}_registry/list`,
		}),
	onRead: (entries, devices) => {
		timerLists.know(entries, devices);
		publishAgain?.();
	},
	log: (message, fields) => context?.log("warn", message, fields),
});
const timerLists = new TimerLists({
	connected: isConnected,
	subscribe: (entity, on) =>
		subscribe<HaTimerEvent>(on, entity, "timer_list/item/subscribe"),
	call: (domain, service, data, entity, answers) =>
		callService(
			connected(),
			domain,
			service,
			data,
			{ entity_id: entity },
			answers,
		),
	publish: (state) => context?.publish("timers", state),
	log: (message, fields) => context?.log("warn", message, fields),
});

async function start(ctx: PluginContext): Promise<void> {
	context = ctx;
	let settings: HaSettings;
	try {
		settings = parseSettings(ctx.settings);
	} catch (error) {
		ctx.health("down", hubReasons.settings((error as Error).message));
		return;
	}
	const token = ctx.credentials.token;
	if (!token) {
		ctx.health("down", hubReasons.missing("accessToken"));
		return;
	}

	haUrl = settings.url;
	haToken = token;
	try {
		connection = await createConnection({
			auth: createLongLivedTokenAuth(settings.url, token),
			// Each connection, reconnections included, only to a host the manifest allows (ADR-035).
			createSocket: (options) => {
				assertNetworkAllowed(settings.url);
				return createSocket(options);
			},
		});
	} catch (error) {
		// An authentication failure needs the user to fix the token: report down, do not retry.
		const auth = error === ERR_INVALID_AUTH;
		ctx.health(
			"down",
			auth
				? hubReasons.rejected("Home Assistant", "accessToken")
				: hubReasons.unavailable("Home Assistant"),
		);
		ctx.log(auth ? "error" : "warn", "Connection to Home Assistant failed", {
			code: String(error),
		});
		if (!auth) setTimeout(() => process.exit(1), 30_000); // let the host restart us with backoff
		return;
	}
	ctx.health("ok");
	ctx.log("info", "Connected to Home Assistant", {
		version: connection.haVersion,
	});
	connection.addEventListener("disconnected", () => {
		for (const { following } of followed) following.leave();
		timerLists.disconnected();
		ctx.health("degraded", hubReasons.reconnecting("Home Assistant"));
	});
	connection.addEventListener("ready", () => {
		ctx.health("ok");
		for (const { following } of followed) following.follow();
		timerLists.reconnected();
		registries.changed();
		void refreshCalendars(ctx, settings, token);
	});
	connection.addEventListener("reconnect-error", (_c, err) => {
		if (err === ERR_INVALID_AUTH)
			ctx.health("down", hubReasons.rejected("Home Assistant", "accessToken"));
	});
	// A hung Home Assistant keeps the socket open: ping, and reconnect when it stops answering.
	const live = connection;
	keepAlive({
		connected: () => live.connected,
		ping: () => live.ping(),
		onDead: () => {
			ctx.log("warn", "Home Assistant stopped answering; reconnecting");
			ctx.health("degraded", hubReasons.reconnecting("Home Assistant"));
			live.reconnect(true);
		},
	});

	// Only what changed, or has grown old, reaches the core (see publish.ts).
	const publishChanged = changedPublisher((capability, data) =>
		ctx.publish(capability, data),
	);

	let daily: WeatherForecastEntry[] = [];
	let hourly: WeatherForecastEntry[] = [];
	let latest: HassEntities = {};
	// Once per line and wording: entity updates republish every line many times a minute.
	const transitReported = new Map<string, string>();
	const reportUnrecognisedTransit = (u: UnrecognisedTransitState) => {
		if (transitReported.get(u.entity) === u.state) return;
		transitReported.set(u.entity, u.state);
		ctx.log(
			"warn",
			"Line status wording not recognised; add it to this line's states setting, or report it so the source's map can learn it",
			{
				entity: u.entity,
				state: u.state.slice(0, 200),
				unrecognised: u.unrecognised.map((w) => w.slice(0, 80)),
				source: u.source,
				shownAs: u.status,
			},
		);
	};
	const publishWeather = () => {
		if (!settings.weather) return;
		const state = latest[settings.weather] as unknown as HaState | undefined;
		const current = state
			? weatherCurrent(state, new Date().toISOString())
			: null;
		if (current) publishChanged("weather.current", current);
		if (hourly.length || daily.length)
			publishChanged("weather.forecast", {
				hourly,
				daily,
				updatedAt: new Date().toISOString(),
			});
	};

	const follow = <E>(
		what: string,
		entity: string,
		on: (hear: (event: E) => void) => Promise<() => unknown>,
		hear: (event: E) => void,
		features = 0,
	) =>
		followed.push({
			entity,
			what,
			features,
			following: new Following<E>({
				connected: isConnected,
				subscribe: on,
				hear,
				refused: (error) =>
					ctx.log("warn", `Cannot follow ${what}`, { entity, error }),
			}),
		});
	for (const { entity } of settings.todo)
		follow<{ items?: HaTodoItem[] }>(
			"a to-do list",
			entity,
			// Pushes the whole list on subscribe and on every change.
			(on) => subscribe(on, entity, "todo/item/subscribe"),
			({ items }) => {
				todoLists.set(entity, {
					entity,
					name: entity,
					features: 0,
					...todoLists.get(entity),
					items: Array.isArray(items) ? items : [],
				});
				updateTodoMeta(settings, latest);
				publishTodo(ctx);
			},
		);
	const { weather } = settings;
	if (weather)
		for (const kind of ["hourly", "daily"] as const) {
			const types: readonly HaForecast["type"][] = FORECASTS[kind];
			follow<HaForecast>(
				`the ${kind} forecast`,
				weather,
				(on) =>
					subscribe(on, weather, "weather/subscribe_forecast", {
						forecast_type: types.find(
							(type) => featuresOf(latest[weather]) & FORECAST_FEATURES[type],
						),
					}),
				(given) => {
					const entries = forecastEntries(
						given,
						latest[weather]?.attributes.temperature_unit,
					);
					if (kind === "hourly") hourly = entries;
					else daily = entries;
					publishWeather();
				},
				types.reduce((all, type) => all | FORECAST_FEATURES[type], 0),
			);
		}

	const cameraEntities = [
		...settings.cameras,
		...settings.doorbells.flatMap((d) => d.cameras),
	];
	let lastCameras = "";
	let lastEntities = "";
	const rings = new RingWatch();
	const publishAll = () => {
		const entities = latest;
		for (const f of followed) see(ctx, f, entities[f.entity]);
		for (const d of settings.doorbells) {
			const now = entities[d.entity] as unknown as HaState | undefined;
			if (rings.rang(d.entity, now)) void ring(ctx, d, now);
		}
		{
			const infos = entityInfos(
				entities,
				settings.entities,
				registries.entities,
				registries.areas,
			);
			const json = JSON.stringify(infos);
			if (json !== lastEntities) {
				lastEntities = json;
				published = new Map(infos.map((e) => [e.id, e]));
				ctx.publish("entities", {
					version: 1,
					entities: infos,
					updatedAt: new Date().toISOString(),
				});
			}
		}
		if (cameraEntities.length) {
			const cameras = cameraInfos(
				cameraEntities,
				entities,
				settings.doorbells.flatMap((d) => d.cameras.slice(0, 1)),
			);
			const json = JSON.stringify(cameras);
			if (json !== lastCameras) {
				lastCameras = json;
				ctx.publish("camera.stream", {
					version: 1,
					cameras,
					updatedAt: new Date().toISOString(),
				});
			}
		}
		if (updateTodoMeta(settings, entities)) publishTodo(ctx);
		timerLists.states(entities);
		publishWeather();
		if (settings.presence.length) {
			const p = presence(
				settings.presence.map(
					(id) => entities[id] as unknown as HaState | undefined,
				),
			);
			if (p) publishChanged("presence", p);
		}
		if (settings.travel.length) {
			publishChanged(
				"travel.time",
				travel(
					settings.travel.map((t) => ({
						name: t.name,
						state: entities[t.entity],
						usual: t.usualEntity
							? (entities[t.usualEntity] as unknown as HaState | undefined)
							: undefined,
					})),
				),
			);
		}
		if (settings.transit.length) {
			publishChanged(
				"transit.status",
				transitStatus(
					settings.transit.map((l) => ({
						...l,
						state: entities[l.entity],
					})),
					reportUnrecognisedTransit,
				),
			);
		}
	};

	for (const kind of REGISTRY_KINDS)
		void connection
			.subscribeEvents(() => registries.changed(), `${kind}_registry_updated`)
			.catch((error) =>
				ctx.log("warn", "Cannot follow what changes in a registry", {
					kind,
					error: errorText(error),
				}),
			);
	await registries.read();
	subscribeEntities(connection, (entities) => {
		latest = entities;
		publishAgain = publishAll;
		publishAll();
	});

	if (settings.calendars.length) {
		await refreshCalendars(ctx, settings, token);
		calendarTimer = setInterval(
			() => void refreshCalendars(ctx, settings, token),
			CALENDAR_REFRESH_MS,
		);
	}
}

/**
 * A doorbell ring: fetch the first camera's still and raise the interrupt in parallel, so the
 * overlay's first image request is served from memory (the fast path). Timings are logged.
 */
async function ring(
	ctx: PluginContext,
	config: HaSettings["doorbells"][number],
	state: HaState | undefined,
): Promise<void> {
	const t0 = Date.now();
	const camera = config.cameras[0];
	const still = camera
		? fetchStill(camera).then((s) =>
				ctx.log("info", "Doorbell still ready", {
					ms: Date.now() - t0,
					ok: !!s,
				}),
			)
		: Promise.resolve();
	const raised = ctx
		.invoke(
			"notify.raise",
			doorbellNotification(
				config,
				ctx.instanceId,
				state?.attributes?.friendly_name as string | undefined,
			),
		)
		.then(
			(result) =>
				ctx.log("info", "Doorbell notification requested", {
					ms: Date.now() - t0,
					status: (result as { status?: string })?.status,
				}),
			(error) =>
				ctx.log("warn", "Doorbell notification failed", {
					error: String(error),
				}),
		);
	await Promise.all([still, raised]);
}

/** Name and features come from entity state; items from the subscription. */
function updateTodoMeta(settings: HaSettings, entities: HassEntities): boolean {
	let changed = false;
	for (const t of settings.todo) {
		const list = todoLists.get(t.entity);
		const attrs = entities[t.entity]?.attributes;
		if (!list || !attrs) continue;
		const name = t.name ?? String(attrs.friendly_name ?? t.entity).slice(0, 60);
		const features = Number(attrs.supported_features ?? 0) || 0;
		if (list.name !== name || list.features !== features) {
			todoLists.set(t.entity, { ...list, name, features });
			changed = true;
		}
	}
	return changed;
}

function publishTodo(ctx: PluginContext): void {
	if (todoLists.size === 0) return;
	ctx.publish(
		"lists",
		todoState([...todoLists.values()].map(todoList), new Date().toISOString()),
	);
}

const featuresOf = (state: Pick<HaState, "attributes"> | undefined): number =>
	Number(state?.attributes.supported_features ?? 0) || 0;

/** Follow a list or a forecast while Home Assistant has its entity, whose state is this now. */
function see(
	ctx: PluginContext,
	f: Followed,
	state: HaState | undefined,
): void {
	const isKnown = !!state && state.state !== "unavailable";
	const canGive =
		isKnown && (!f.features || (featuresOf(state) & f.features) !== 0);
	if (!canGive && (isKnown || !state) && !f.told) {
		f.told = true;
		ctx.log("warn", `Cannot follow ${f.what}`, {
			entity: f.entity,
			error: state
				? "Its entity has none"
				: "Home Assistant has no such entity",
		});
	}
	if (state === f.state) return;
	f.state = state;
	f.following.is(canGive);
}

/** Calendar events over the REST API: GET /api/calendars/<entity>?start&end (read-only). */
async function refreshCalendars(
	ctx: PluginContext,
	settings: HaSettings,
	token: string,
): Promise<void> {
	if (!settings.calendars.length) return;
	const today = new Date();
	today.setHours(0, 0, 0, 0);
	const DAY = 24 * 60 * 60_000;
	const from = new Date(today.getTime() - settings.calendarPastDays * DAY);
	const until = new Date(today.getTime() + (settings.calendarDays + 1) * DAY);
	const range = `start=${encodeURIComponent(from.toISOString())}&end=${encodeURIComponent(until.toISOString())}`;
	const states = connection ? ((await connectionStates()) ?? {}) : {};
	const calendars = [];
	const events = [];
	let failed = 0;
	for (const c of settings.calendars) {
		try {
			const res = await checkedFetch(
				`${settings.url}/api/calendars/${c.entity}?${range}`,
				{
					headers: { Authorization: `Bearer ${token}` },
					signal: AbortSignal.timeout(15_000),
				},
			);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const raw = (await res.json()) as HaCalendarEvent[];
			const name =
				c.name ??
				(states[c.entity]?.attributes.friendly_name as string | undefined) ??
				c.entity;
			calendars.push({ id: c.entity, name: String(name).slice(0, 40) });
			events.push(...calendarEvents(c.entity, raw));
		} catch (error) {
			failed++;
			ctx.log("warn", "Calendar fetch failed", {
				calendar: c.entity,
				error: errorText(error),
			});
		}
	}
	if (calendars.length) {
		events.sort((a, b) => a.start.localeCompare(b.start));
		ctx.publish("calendar.events", {
			calendars,
			events: events.slice(0, 2000),
			rangeStart: from.toISOString(),
			rangeEnd: until.toISOString(),
			updatedAt: new Date().toISOString(),
		});
	}
	const health = calendarHealth(
		failed,
		calendarsFailing,
		connection?.connected === true,
	);
	calendarsFailing = failed > 0;
	if (health === "degraded")
		ctx.health(
			"degraded",
			healthReason("calendars", `${failed} calendar(s) could not be read`, {
				count: failed,
			}),
			"display",
			["calendar.events"],
		);
	else if (health === "ok") ctx.health("ok");
	if (failed && !calendarRetry)
		calendarRetry = setTimeout(() => {
			calendarRetry = null;
			void refreshCalendars(ctx, settings, token);
		}, CALENDAR_RETRY_MS);
}

async function connectionStates(): Promise<Record<
	string,
	{ attributes: Record<string, unknown> }
> | null> {
	if (!connection) return null;
	const states = await connection.sendMessagePromise<
		Array<{ entity_id: string; attributes: Record<string, unknown> }>
	>({ type: "get_states" });
	return Object.fromEntries(states.map((s) => [s.entity_id, s]));
}

/** Test connection (ADR-031): GET /api/ with the long-lived token, which answers "API running". */
async function probe({
	settings,
	credentials,
}: ProbeParams): Promise<ProbeResult> {
	let url: string;
	try {
		url = parseSettings(settings).url;
	} catch (error) {
		return invalidSettings((error as Error).message);
	}
	if (!credentials.token) return invalidSettings("No access token is set");
	return probeHttp(`${url}/api/`, {
		Authorization: `Bearer ${credentials.token}`,
	});
}

/** The plugin's definition; `main.ts` runs it in the utility process. */
export function createHomeAssistantPlugin(): PluginDefinition {
	return {
		pluginId: "home-assistant",
		probe,
		version: VERSION,
		provides: PROVIDES,
		media: async ({ ref }) => {
			const wanted = parseStillRef(ref);
			if (!wanted || !haUrl) return null;
			const still = await fetchStill(wanted.entity, wanted.small);
			if (!still) return null;
			return {
				contentType: imageType(still.bytes) ?? "image/jpeg",
				body: still.bytes,
				maxAge: 0,
			};
		},
		commands: {
			...todoCommands(
				() => todoLists,
				async (service, data, entityId) => {
					if (!connection) throw new Error("not connected");
					await callService(connection, "todo", service, data, {
						entity_id: entityId,
					});
				},
			),
			...timerLists.commands,
			// Routed by the core after its policy checks; checked again against what was published.
			"entities.call": async (args) => {
				const { domain, service, entity, data } = actionFor(args, published);
				if (!connection) throw new Error("not connected");
				await callService(connection, domain, service, data, {
					entity_id: entity,
				});
			},
		},
		start,
		stop() {
			if (calendarTimer) clearInterval(calendarTimer);
			if (calendarRetry) clearTimeout(calendarRetry);
			registries.stop();
			for (const { following } of followed) following.leave();
			timerLists.stop();
			connection?.close();
		},
	};
}
