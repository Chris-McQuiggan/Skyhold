/**
 * UK Transit datasource plugin (docs/plugins/uk-transit.md): `transit.status` and
 * `transit.departures` from TfL and National Rail. Each thing it asks for is a job with its own
 * schedule and back-off, so one source failing leaves the others working. Built by a factory so
 * tests can run it in-process against a fake `fetch`.
 */
import {
	checkedFetch,
	invalidSettings,
	type DepartureBoard,
	type PluginContext,
	type PluginDefinition,
	type LookupParams,
	type LookupResult,
	type ProbeConnectionResult,
	type ProbeParams,
	type ProbeResult,
	type TransitLine,
	healthReason,
	type HealthReason,
	MAX_HEALTH_REASONS,
} from "@skyhold/sdk";
import { COMPANIES } from "./companies";
import { board, type StationDepartures } from "./departures";
import { RequestError, check, type FailureKind } from "./http";
import { lookup } from "./lookup";
import {
	companyStatus,
	feed,
	parseIncidents,
	parseIndicators,
	routeStatus,
	type Company,
	type Incident,
	type RailStatus,
} from "./knowledgebase";
import { RAIL_ATTRIBUTION, railApi } from "./rail";
import {
	parseSettings,
	type BoardSetting,
	type LineSetting,
	type UkTransitSettings,
} from "./settings";
import { LINE_COLOURS, TFL_ATTRIBUTION, tflApi, type LineStatus } from "./tfl";
import packageJson from "../package.json";

export const PLUGIN_ID = "uk-transit";
export const VERSION = packageJson.version;

const STATUS_MS = 120_000;
const TFL_BOARD_MS = 30_000;
const RAIL_BOARD_MS = 60_000;
const FEED_MS = 300_000;
const MAX_BACKOFF_MS = 300_000;
/** Status older than this is no longer shown as current, and falls back where it can. */
const OLD_MS = 10 * 60_000;

export interface UkTransitDeps {
	fetch?: typeof fetch;
	now?: () => number;
	setTimeout?: (fn: () => void, ms: number) => unknown;
	clearTimeout?: (handle: unknown) => void;
}

interface Job {
	source: "TfL" | "National Rail";
	what: string;
	everyMs: number;
	run(): Promise<void>;
	failures: number;
	problem?: FailureKind;
	/** When it last succeeded. */
	at?: number;
	timer?: unknown;
}

const companyOf = (id: string) => {
	const m = /^nr:([A-Z]{2})(?:\/(.+))?$/.exec(id);
	return m ? { code: m[1]!, route: m[2] } : null;
};

export function createUkTransitPlugin(
	deps: UkTransitDeps = {},
): PluginDefinition {
	const now = deps.now ?? Date.now;
	const fetchImpl: typeof fetch = deps.fetch ?? checkedFetch;
	const later = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
	const cancel =
		deps.clearTimeout ??
		((h) => clearTimeout(h as ReturnType<typeof setTimeout>));

	let ctx: PluginContext | null = null;
	let settings: UkTransitSettings | null = null;
	let stopped = false;
	let jobs: Job[] = [];
	let lines: LineSetting[] = [];
	let statusJob: Job | undefined;
	let indicatorJob: Job | undefined;
	const boardJobs = new Map<string, Job>();
	const stations = new Map<string, StationDepartures>();
	const names = new Map<string, string>();
	const unconfigured = new Map<string, "not-authorised">();
	const tflLines = new Map<string, LineStatus>();
	let unknownLines: string[] = [];
	let companies = new Map<string, Company>();
	let incidents = new Map<string, Incident>();

	const boardKey = (b: BoardSetting) =>
		b.source === "nr"
			? `nr:${b.station}:${b.callingAt ?? ""}`
			: b.station.startsWith("910G")
				? `tfl:${b.station}:${[...b.lines].sort().join(",")}`
				: `tfl:${b.station}`;
	const fresh = (job: Job | undefined) =>
		job?.at !== undefined && now() - job.at < OLD_MS;
	const iso = (ms: number) => new Date(ms).toISOString();

	function line(l: LineSetting): TransitLine {
		const c = companyOf(l.id);
		const tfl = tflLines.get(c ? (COMPANIES[c.code]?.tfl ?? "") : l.id);
		const company = c ? companies.get(c.code) : undefined;
		const name =
			l.name ??
			(c
				? (c.route ?? COMPANIES[c.code]?.name ?? company?.name ?? c.code)
				: (tfl?.name ?? l.id));
		const colour = l.colour ?? LINE_COLOURS[l.id];
		let found: RailStatus = { status: "unknown" };
		let at = now();
		let scope: "operator" | undefined;
		if (c && company && fresh(indicatorJob)) {
			found = c.route
				? routeStatus(company, c.route, incidents, now())
				: companyStatus(company);
			at = indicatorJob!.at!;
		} else if (tfl && fresh(statusJob)) {
			found = {
				status: tfl.status,
				...(tfl.detail ? { detail: tfl.detail } : {}),
			};
			at = statusJob!.at!;
			// TfL knows only companies.
			if (c?.route) scope = "operator";
		}
		return {
			id: l.id,
			name: name.slice(0, 60),
			status: found.status,
			...(colour ? { colour } : {}),
			...(found.detail ? { detail: found.detail } : {}),
			...(scope ? { scope } : {}),
			updatedAt: iso(at),
		};
	}

	function departures(b: BoardSetting): DepartureBoard {
		const key = boardKey(b);
		const job = boardJobs.get(key);
		const problem: DepartureBoard["problem"] =
			unconfigured.get(b.id) ??
			(job?.problem === undefined
				? undefined
				: job.problem === "auth"
					? "not-authorised"
					: job.problem === "not-found"
						? "unknown-station"
						: "unavailable");
		return board(b, stations.get(key), now(), {
			...(problem ? { problem } : {}),
			...(job?.at !== undefined ? { updatedAt: iso(job.at) } : {}),
		});
	}

	function publish(): void {
		if (!ctx || !settings || stopped) return;
		const rail = !!(
			companies.size || jobs.some((j) => j.source === "National Rail")
		);
		const tfl = jobs.some((j) => j.source === "TfL");
		const credits = [
			...(tfl ? TFL_ATTRIBUTION : []),
			...(rail ? [RAIL_ATTRIBUTION] : []),
		];
		const attribution = credits.length ? { attribution: credits } : {};
		ctx.publish("transit.status", { lines: lines.map(line), ...attribution });
		ctx.publish("transit.departures", {
			boards: settings.boards.map(departures),
			...attribution,
		});
		health();
	}

	const REASONS: Record<FailureKind, string> = {
		auth: "refused the key",
		"rate-limit": "is limiting requests",
		"not-found": "does not know a station",
		unavailable: "cannot be reached",
	};

	function health(): void {
		if (!ctx) return;
		const bad = jobs.filter((j) => j.problem);
		const reasons: HealthReason[] = bad.map((j) =>
			j.problem === "not-found"
				? healthReason("notKnown", `${j.source} does not know ${j.what}`, {
						source: j.source,
						what: j.what,
					})
				: healthReason(
						`failure.${j.problem === "rate-limit" ? "rateLimit" : j.problem!}`,
						`${j.source} ${REASONS[j.problem!]}`,
						{ source: j.source },
					),
		);
		if (unconfigured.size)
			reasons.push(
				healthReason(
					"railNotConfigured",
					"National Rail boards need railKey and railBoardUrl (see the plugin's document)",
				),
			);
		if (unknownLines.length)
			reasons.push(
				healthReason(
					"unknownLines",
					`TfL does not know: ${unknownLines.join(", ")}`,
					{ lines: unknownLines.join(", ") },
				),
			);
		// Each reason once, as many as a report keeps.
		const reason = [...new Map(reasons.map((r) => [r.text, r])).values()].slice(
			0,
			MAX_HEALTH_REASONS,
		);
		if (!reason.length) return ctx.health("ok");
		const nothingWorks =
			(jobs.length > 0 && bad.length === jobs.length) ||
			(jobs.length === 0 && unconfigured.size > 0);
		ctx.health(nothingWorks ? "down" : "degraded", reason);
	}

	async function tick(job: Job): Promise<void> {
		if (stopped) return;
		let wait = job.everyMs;
		try {
			await job.run();
			if (stopped) return;
			job.at = now();
			job.failures = 0;
			delete job.problem;
		} catch (error) {
			if (stopped) return;
			const e =
				error instanceof RequestError ? error : new RequestError("unavailable");
			job.failures++;
			if (job.problem !== e.kind)
				ctx?.log("warn", `${job.source} request failed`, {
					kind: e.kind,
					status: e.status,
				});
			job.problem = e.kind;
			wait = Math.max(
				Math.min(job.everyMs * 2 ** job.failures, MAX_BACKOFF_MS),
				job.everyMs,
				Math.min(e.retryAfterMs ?? 0, 60 * 60_000),
			);
		}
		publish();
		// A refused key is not tried again until the configuration changes.
		if (job.problem !== "auth") job.timer = later(() => void tick(job), wait);
	}

	function add(job: Omit<Job, "failures">): Job {
		const j: Job = { ...job, failures: 0 };
		jobs.push(j);
		return j;
	}

	function plan(c: PluginContext, s: UkTransitSettings): void {
		const { tflKey, railKey, serviceIndicatorKey, incidentsKey } =
			c.credentials;
		const tfl = tflApi(tflKey, fetchImpl);
		const listed = new Set(s.lines.map((l) => l.id));
		lines = [
			...s.lines,
			...(s.allCompanies
				? Object.keys(COMPANIES)
						.map((code) => ({ id: `nr:${code}` }))
						.filter((l) => !listed.has(l.id))
				: []),
		];
		const ids = [
			...new Set(
				lines.flatMap((l) => {
					const company = companyOf(l.id);
					return company ? (COMPANIES[company.code]?.tfl ?? []) : l.id;
				}),
			),
		];
		if (ids.length)
			statusJob = add({
				source: "TfL",
				what: "the lines",
				everyMs: STATUS_MS,
				async run() {
					const r = await tfl.status(ids, now);
					unknownLines = r.unknown;
					tflLines.clear();
					for (const l of r.lines) tflLines.set(l.id, l);
				},
			});
		const national = lines.some((l) => companyOf(l.id));
		if (national && serviceIndicatorKey && s.serviceIndicatorUrl) {
			const url = s.serviceIndicatorUrl;
			indicatorJob = add({
				source: "National Rail",
				what: "the service indicator",
				everyMs: FEED_MS,
				async run() {
					companies = parseIndicators(
						await feed(url, serviceIndicatorKey, fetchImpl),
					);
				},
			});
			if (incidentsKey && s.incidentsUrl) {
				const at = s.incidentsUrl;
				add({
					source: "National Rail",
					what: "the incidents feed",
					everyMs: FEED_MS,
					async run() {
						incidents = parseIncidents(await feed(at, incidentsKey, fetchImpl));
					},
				});
			}
		}
		const rail =
			railKey && s.railBoardUrl
				? railApi(s.railBoardUrl, railKey, fetchImpl)
				: null;
		for (const b of s.boards) {
			const key = boardKey(b);
			if (boardJobs.has(key)) continue;
			if (b.source === "nr" && !rail) {
				unconfigured.set(b.id, "not-authorised");
				continue;
			}
			boardJobs.set(
				key,
				add({
					source: b.source === "nr" ? "National Rail" : "TfL",
					what: b.station,
					everyMs: b.source === "nr" ? RAIL_BOARD_MS : TFL_BOARD_MS,
					async run() {
						const found =
							b.source === "nr"
								? await rail!.departures(b.station, b.callingAt, now)
								: await tfl.departures(b.station, b.lines);
						found.name ??= names.get(b.station);
						// No trains to take the name from: ask once, and do without if that fails.
						if (!found.name && b.source === "tfl" && !b.name) {
							found.name = await tfl.name(b.station).catch(() => undefined);
						}
						if (found.name) names.set(b.station, found.name);
						stations.set(key, found);
					},
				}),
			);
		}
	}

	return {
		pluginId: PLUGIN_ID,
		version: VERSION,
		provides: ["transit.status", "transit.departures"],
		start(c) {
			ctx = c;
			try {
				settings = parseSettings(c.settings);
			} catch (error) {
				c.health("down", error as Error);
				return;
			}
			plan(c, settings);
			// Offered as a source at once; the answers follow.
			publish();
			for (const j of jobs) void tick(j);
		},
		stop() {
			stopped = true;
			for (const j of jobs) cancel(j.timer);
			jobs = [];
		},
		/**
		 * Test connection: each connection in the manifest that has its key (TfL always, as it
		 * needs none), with a result for each (ADR-031). A key without its URL is
		 * reported on its connection, and nothing is sent for it.
		 */
		async probe(params: ProbeParams): Promise<ProbeResult> {
			let s: UkTransitSettings;
			try {
				s = parseSettings(params.settings);
			} catch (error) {
				return invalidSettings((error as Error).message);
			}
			const {
				tflKey,
				railKey,
				serviceIndicatorKey,
				incidentsKey,
				stationsKey,
			} = params.credentials;
			type Check = {
				id: string;
				name: string;
				run?: () => Promise<unknown>;
				setting?: string;
			};
			const product = (
				id: string,
				name: string,
				key: string | undefined,
				url: string | undefined,
				setting: string,
				run: (url: string, key: string) => Promise<unknown>,
			): Check[] =>
				!key
					? []
					: url
						? [{ id, name, run: () => run(url, key) }]
						: [{ id, name, setting }];
			const checks: Check[] = [
				...product(
					"rail-board",
					"Live Departure Board",
					railKey,
					s.railBoardUrl,
					"railBoardUrl",
					(u, k) => railApi(u, k, fetchImpl).check(),
				),
				...product(
					"service-indicator",
					"National Service Indicator",
					serviceIndicatorKey,
					s.serviceIndicatorUrl,
					"serviceIndicatorUrl",
					(u, k) => feed(u, k, fetchImpl),
				),
				...product(
					"incidents",
					"Incidents",
					incidentsKey,
					s.incidentsUrl,
					"incidentsUrl",
					(u, k) => feed(u, k, fetchImpl),
				),
				// The full station list is large: only whether it is served is checked.
				...product(
					"stations",
					"Stations",
					stationsKey,
					s.stationsUrl,
					"stationsUrl",
					(u, k) => check(u, { "x-apikey": k }, { fetch: fetchImpl }),
				),
				{
					id: "tfl",
					name: "TfL",
					run: () => tflApi(tflKey, fetchImpl).check(),
				},
			];
			const words = {
				auth: ["auth", "refused the key, or it is for another product"],
				"rate-limit": ["error", "is limiting requests; try again later"],
				"not-found": ["invalid", "did not recognise the address"],
				unavailable: ["unreachable", "could not be reached"],
			} as const;
			const connections = await Promise.all(
				checks.map(
					async ({
						id,
						name,
						run,
						setting,
					}): Promise<ProbeConnectionResult> => {
						if (!run)
							return {
								id,
								ok: false,
								code: "invalid",
								message: `${name}: its key needs settings.${setting}`,
							};
						try {
							await run();
							return { id, ok: true };
						} catch (error) {
							const kind =
								error instanceof RequestError ? error.kind : "unavailable";
							const [code, text] = words[kind];
							return { id, ok: false, code, message: `${name} ${text}` };
						}
					},
				),
			);
			const failed = connections.find((c) => !c.ok);
			return failed
				? {
						ok: false,
						...(failed.code ? { code: failed.code } : {}),
						...(failed.message ? { message: failed.message } : {}),
						connections,
					}
				: { ok: true, connections };
		},
		/** Choices for the admin remote's settings form (ADR-031). */
		lookup(params: LookupParams): Promise<LookupResult> {
			return lookup(params, { fetch: fetchImpl, now });
		},
	};
}
