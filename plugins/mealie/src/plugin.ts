/**
 * Mealie datasource plugin (docs/plugins/mealie.md). Provides `recipes` (state, queries and
 * images) and `lists` (Mealie shopping lists). The definition is built by a factory so tests can
 * run it in-process against a fake Mealie server; its parts share one `Connection`.
 */
import {
	RestError,
	invalidSettings,
	probeHttp,
	type CommandDecl,
	type PluginDefinition,
	type ProbeParams,
	type ProbeResult,
	type RecipeFilter,
	healthReason,
	hubReasons,
} from "@skyhold/sdk";
import { DiskCache } from "@skyhold/sdk/disk-cache";
import { mealieApi, supportedVersion } from "./api";
import { Connection, type MealieDeps } from "./connection";
import { LISTS_FAST_MS, Lists } from "./lists";
import { createMediaHandler } from "./media-path";
import { Recipes } from "./recipes";
import { parseSettings } from "./settings";
import packageJson from "../package.json";

export type { MealieDeps } from "./connection";

export const PLUGIN_ID = "mealie";
export const VERSION = packageJson.version;
export const ADD_RECIPE_COMMAND = "plugin.mealie.add-recipe-to-list";

const RETRY_MS = 60_000;

/** The web widget's key; its app is `web-<instanceId>-mealie`. */
const WEB_KEY = "mealie";

const commandDecls: CommandDecl[] = [
	{
		commandId: ADD_RECIPE_COMMAND,
		args: {
			type: "object",
			required: ["recipe", "list"],
			properties: {
				recipe: { type: "string", minLength: 1, maxLength: 300 },
				list: { type: "string", minLength: 1, maxLength: 300 },
				scale: { type: "number", minimum: 0.1, maximum: 50 },
				ingredients: {
					type: "array",
					maxItems: 200,
					items: { type: "string", minLength: 1, maxLength: 200 },
				},
			},
		},
	},
];

export function createMealiePlugin(deps: MealieDeps = {}): PluginDefinition {
	const every = deps.setInterval ?? ((fn, ms) => setInterval(fn, ms));
	const stopEvery =
		deps.clearInterval ??
		((h) => clearInterval(h as ReturnType<typeof setInterval>));
	const conn = new Connection(deps);
	const recipes = new Recipes(conn);
	const lists = new Lists(conn, recipes);
	let images: DiskCache | null = null;
	const media = createMediaHandler(conn, () => images);
	let timers: unknown[] = [];
	conn.onTokenRejected = stopTimers;

	function stopTimers(): void {
		for (const t of timers) stopEvery(t);
		timers = [];
	}

	async function connect(): Promise<boolean> {
		const api = conn.api!;
		const ctx = conn.ctx!;
		try {
			const about = await api.get<{ version: string }>("/api/app/about");
			const supported = supportedVersion(about.version);
			if (supported === "no") {
				conn.down = true;
				ctx.health(
					"down",
					hubReasons.unsupportedVersion(
						"Mealie",
						about.version.slice(0, 20),
						"3.31.0",
					),
				);
				return false;
			}
			conn.warning =
				supported === "development"
					? healthReason(
							"developmentBuild",
							"Mealie is a development build; some things may not work",
						)
					: undefined;
			const self = await api.get<{ householdId?: string; groupSlug?: string }>(
				"/api/users/self",
			);
			conn.householdId = self.householdId ?? "";
			conn.groupSlug = self.groupSlug ?? "";
			ctx.log("info", "Connected to Mealie", {
				version: about.version.slice(0, 20),
			});
			return true;
		} catch (error) {
			if (error instanceof RestError && error.kind === "auth") {
				conn.down = true;
				ctx.health("down", hubReasons.rejected("Mealie", "apiToken"));
			} else ctx.health("degraded", hubReasons.unavailable("Mealie"));
			return false;
		}
	}

	/** What is due: the recipes state when the day changes, the lists on their interval. */
	async function poll(force = false): Promise<void> {
		if (conn.down) return;
		try {
			if (force || recipes.due()) await recipes.refresh();
			if (force || lists.due()) await lists.refresh();
			conn.ok();
		} catch (error) {
			try {
				conn.failed(error, "Polling");
			} catch {
				// reported through health
			}
		}
	}

	/** Test connection (ADR-031): GET /api/users/self with the token. */
	const probe = async ({
		settings: raw,
		credentials,
	}: ProbeParams): Promise<ProbeResult> => {
		let url: string;
		try {
			url = parseSettings(raw).url;
		} catch (error) {
			return invalidSettings((error as Error).message);
		}
		if (!credentials.token) return invalidSettings("No API token is set");
		return probeHttp(
			`${url}/api/users/self`,
			{
				Authorization: `Bearer ${credentials.token}`,
				Accept: "application/json",
			},
			deps.fetch ? { fetch: deps.fetch } : {},
		);
	};

	return {
		pluginId: PLUGIN_ID,
		probe,
		version: VERSION,
		provides: ["recipes", "lists"],
		// Mealie's own web app (D1), where a person signs in as themselves.
		webWidgets: (raw) => {
			const s = parseSettings(raw);
			return [
				{
					key: WEB_KEY,
					name: "Mealie",
					icon: "book",
					startUrl: `${s.url}/`,
					scope: { kind: "domain", host: new URL(s.url).hostname },
					media: true,
					resumeWindowMs: 30 * 60_000,
				},
			];
		},
		webPage: async (id) => {
			const raw = await recipes.raw(id);
			const { settings, groupSlug } = conn;
			if (!settings || !groupSlug || !raw.slug) return null;
			return {
				key: WEB_KEY,
				url: `${settings.url}/g/${encodeURIComponent(groupSlug)}/r/${encodeURIComponent(raw.slug)}`,
			};
		},
		media,
		queries: {
			"recipes.search": (p) => recipes.search(p as RecipeFilter),
			"recipes.get": (p) => recipes.get((p as { recipe: string }).recipe),
			"recipes.plan": async (p) => {
				const { start, end } = p as { start: string; end: string };
				return {
					entries: (
						await conn.call("Reading the meal plan", () =>
							recipes.plan(start, end),
						)
					).slice(0, 200),
				};
			},
			"recipes.recent": () => recipes.latest(),
			"recipes.showing": (p) =>
				recipes.showing(p as { recipe: string; step: string }),
		},
		commands: {
			"lists.add": (args) => lists.add(args),
			"lists.check": (args) => lists.setChecked(args, true),
			"lists.uncheck": (args) => lists.setChecked(args, false),
			"lists.remove": (args) => lists.remove(args),
			[ADD_RECIPE_COMMAND]: (args) => lists.addRecipe(args),
		},
		commandDecls,
		async start(context) {
			conn.ctx = context;
			try {
				conn.settings = parseSettings(context.settings);
			} catch (error) {
				context.health("down", hubReasons.settings((error as Error).message));
				return;
			}
			const settings = conn.s;
			const token = context.credentials.token;
			if (!token) {
				context.health("down", hubReasons.missing("apiToken"));
				return;
			}
			conn.api = mealieApi(settings.url, token, deps.fetch);
			if (deps.cache !== false && context.dataDir) {
				recipes.cache = new DiskCache(
					`${context.dataDir}/recipes`,
					50 * 1024 * 1024,
				);
				images = new DiskCache(
					`${context.dataDir}/images`,
					settings.imageCacheMb * 1024 * 1024,
				);
			}
			const begin = async () => {
				if (!(await connect())) return false;
				await poll(true);
				timers.push(every(() => void poll(), LISTS_FAST_MS));
				timers.push(
					every(() => {
						recipes.expire();
						void poll();
					}, settings.refreshMinutes * 60_000),
				);
				return true;
			};
			if (!(await begin()) && !conn.down) {
				// Unreachable at start: try again until it answers.
				const retry = every(async () => {
					if (conn.down || (await begin())) {
						stopEvery(retry);
						timers = timers.filter((t) => t !== retry);
					}
				}, RETRY_MS);
				timers.push(retry);
			}
		},
		stop() {
			stopTimers();
		},
	};
}
