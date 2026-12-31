import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProbeResult } from "@skyhold/shell/admin-contract";
import { i18n } from "../src/i18n";

const calls: Array<{ name: string; args: unknown }> = [];
let results: Record<string, unknown> = {};
vi.mock("../src/api", () => ({
	op: vi.fn(async (name: string, args?: unknown) => {
		calls.push({ name, args });
		return structuredClone(results[name] ?? {});
	}),
	auth: { reauth: null, username: "", signedOut: false },
	logout: vi.fn(async () => {}),
	reauth: vi.fn(async () => null),
	events: vi.fn(() => () => {}),
	download: vi.fn(async () => {}),
	ApiError: class ApiError extends Error {},
}));

const { default: AppOrderPage } = await import("../src/pages/AppOrderPage.vue");
const { default: AppsPage } = await import("../src/pages/AppsPage.vue");
const { default: CredentialsPage } =
	await import("../src/pages/CredentialsPage.vue");
const { default: ConfigPage } = await import("../src/pages/ConfigPage.vue");
const { default: WifiPage } = await import("../src/pages/WifiPage.vue");
const { default: LayoutPage } = await import("../src/pages/LayoutPage.vue");
const { default: UpdateSource } = await import("../src/pages/UpdateSource.vue");
const { default: LogsPage } = await import("../src/pages/LogsPage.vue");

beforeEach(() => {
	calls.length = 0;
	results = {};
});
const sent = (name: string) =>
	calls.filter((c) => c.name === name).at(-1)?.args;

describe("Apps page (ADR-029)", () => {
	beforeEach(() => {
		results["widgets.read"] = {
			configured: [
				{ id: "lists", type: "lists", isDefault: true },
				{ id: "photos", type: "photos", isDefault: true },
			],
			types: [
				{ type: "lists", icon: "list", requires: ["lists"] },
				{ type: "photos", icon: "image", requires: ["photos"] },
			],
			available: ["lists", "photos"],
			stored: [],
			pinned: ["photos"],
			instances: [
				{
					instanceId: "family",
					pluginId: "mealie",
					status: "ok",
					provides: ["lists"],
				},
				{
					instanceId: "kids",
					pluginId: "mealie",
					status: "ok",
					provides: ["lists"],
					restricted: true,
				},
			],
			stopped: [],
			merged: ["lists"],
		};
		results["widgets.update"] = { changed: [] };
	});

	it("names the instance when two apps share a name, such as two people's YouTube", async () => {
		const view = results["widgets.read"] as Record<string, unknown[]>;
		view.types!.push(
			{
				type: "web-youtube-youtube",
				icon: "video",
				requires: [],
				name: "YouTube",
				instanceId: "youtube",
			},
			{
				type: "web-youtube-sam-youtube",
				icon: "video",
				requires: [],
				name: "YouTube",
				instanceId: "youtube-sam",
			},
			{
				type: "web-kids-tv-youtube-kids",
				icon: "kidsTv",
				requires: [],
				name: "Kids TV",
				instanceId: "kids-tv",
			},
		);
		const w = mount(AppsPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const options = w.findAll("option").map((o) => o.text());
		expect(options).toContain("YouTube (youtube)");
		expect(options).toContain("YouTube (youtube-sam)");
		expect(options).toContain("Kids TV");
		expect(options).not.toContain("YouTube");
	});

	it("offers media, food, and playful app icons and saves the chosen icon", async () => {
		const w = mount(AppsPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const card = w.get('[data-app-config="lists"]');
		const picker = card.get("[data-icon-picker]");
		await picker.get("summary").trigger("click");
		expect((picker.element as HTMLDetailsElement).open).toBe(true);
		const offered = picker
			.findAll("[data-icon-choice]")
			.map((choice) => choice.attributes("data-icon-choice"));
		expect(offered).toEqual(
			expect.arrayContaining([
				"recipe",
				"food",
				"groceries",
				"chefHat",
				"apple",
				"bookAudio",
				"headphones",
				"clapperboard",
				"record",
				"microphone",
				"alien",
				"cat",
				"dinosaur",
				"pizza",
				"graduationCap",
				"rocket",
				"duck",
				"trophy",
				"monster",
			]),
		);
		expect(
			picker.get('[data-icon-choice="bookAudio"] svg').element.tagName,
		).toBe("svg");
		expect(picker.get('[data-icon-choice="bookAudio"]').text()).toContain(
			"Book Audio",
		);

		const dinosaur = picker.get('[data-icon-choice="dinosaur"]');
		await dinosaur.trigger("click");
		expect(dinosaur.attributes("aria-pressed")).toBe("true");
		expect(picker.get("summary").text()).toContain("Dinosaur");
		expect((picker.element as HTMLDetailsElement).open).toBe(false);
		await picker.get("summary").trigger("click");
		await dinosaur.trigger("keydown", { key: "Escape" });
		expect((picker.element as HTMLDetailsElement).open).toBe(false);
		await w.get("button.primary").trigger("click");
		await flushPromises();
		expect(sent("widgets.update")).toEqual({
			widgets: [{ id: "lists", type: "lists", icon: "dinosaur" }],
		});
	});

	it("says why an app has no source, naming an instance that is turned off", async () => {
		const view = results["widgets.read"] as Record<string, unknown[]>;
		view.configured!.push({ id: "watch", type: "watch", isDefault: true });
		view.types!.push({
			type: "watch",
			icon: "tv",
			requires: ["video.library"],
			optional: ["tv.live"],
		});
		view.stopped = [
			{ instanceId: "jellyfin", pluginId: "jellyfin", enabled: false },
		];
		const w = mount(AppsPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const watch = w.get('[data-app-config="watch"]');
		const required = watch.get('[data-source-problem="video.library"]').text();
		expect(required).toContain("not set up");
		expect(required).toContain("jellyfin (jellyfin, turned off)");
		expect(watch.get('[data-source-problem="tv.live"]').text()).toContain(
			"works without it",
		);
		// Lists has a working unrestricted source: no problem shown.
		expect(
			w.get('[data-app-config="lists"]').find("[data-source-problem]").exists(),
		).toBe(false);
	});

	it("folds every app, marks changed ones, and names them in a bar with Save and Discard", async () => {
		const w = mount(AppsPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const lists = () => w.get('[data-app-config="lists"]');
		const bar = () => w.find("[data-apps-unsaved]");
		expect(
			w.findAll("[data-app-config]").map((d) => d.attributes("open")),
		).toEqual([undefined, undefined]);
		expect(bar().exists()).toBe(false);
		expect(w.find("button.primary").exists()).toBe(false);

		// The bar comes up while typing, not only on leaving the field.
		await lists().get("input").setValue("Shop");
		expect(lists().get("summary").text()).toContain("Not saved");
		expect(bar().text()).toContain("Unsaved changes: Shop");
		await w
			.findAll("[data-apps-unsaved] button")
			.find((b) => b.text() === "Discard changes")!
			.trigger("click");
		expect(bar().exists()).toBe(false);
		expect(lists().get("h2").text()).toBe("Lists");
		expect(sent("widgets.update")).toBeUndefined();

		// Changed and put back is not a change.
		await lists().get('[data-sources="lists"] select').setValue("every");
		expect(bar().exists()).toBe(true);
		await lists().get('[data-sources="lists"] select').setValue("default");
		expect(bar().exists()).toBe(false);

		// A removed app leaves the page, so the bar says it; a new one is unfolded.
		await w.get('[data-app-config="photos"] button.danger').trigger("click");
		expect(bar().text()).toContain("Photos (removed)");
		await w
			.findAll("button")
			.find((b) => b.text() === "Add" && !b.element.closest("details"))!
			.trigger("click");
		const added = w.findAll("[data-app-config]").at(-1)!;
		expect(added.attributes("open")).toBeDefined();
		expect(added.get("summary").text()).toContain("New, not saved");

		results["widgets.update"] = { changed: ["photos", "app-x"] };
		await w.get("button.primary").trigger("click");
		(results["widgets.read"] as { stored: unknown }).stored = [];
		await flushPromises();
		expect(w.get('.saved [role="status"]').text()).toContain("2 apps");
	});

	it("marks an app whose sources stopped working, not one that was never set up", async () => {
		const view = results["widgets.read"] as {
			instances: Array<{ status: string }>;
			available: string[];
		};
		for (const i of view.instances) i.status = "down";
		view.available = ["lists"];
		const w = mount(AppsPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const row = (id: string) =>
			w.get(`[data-app-config="${id}"] summary`).text();
		expect(row("lists")).toContain("Needs attention");
		expect(row("photos")).toContain("Not set up");
		expect(row("photos")).not.toContain("Needs attention");
	});

	it("keeps the bar, with the reason in it, when a save is refused", async () => {
		const w = mount(AppsPage, { global: { plugins: [i18n] } });
		await flushPromises();
		await w.get('[data-app-config="lists"] input').setValue("Shop");
		delete results["widgets.update"];
		await w.get("button.primary").trigger("click");
		await flushPromises();
		const bar = w.get("[data-apps-unsaved]");
		expect(bar.find('[role="alert"]').exists()).toBe(true);
		expect(bar.text()).toContain("Shop");
	});

	it("sets up a glance-only app: sources, then items, and asks before dropping items", async () => {
		const view = results["widgets.read"] as Record<string, unknown>;
		(view.configured as unknown[]).push({
			id: "commute",
			type: "commute",
			isDefault: true,
		});
		(view.types as unknown[]).push({
			type: "commute",
			icon: "car",
			requires: [],
			optional: ["transit.status"],
			glanceOnly: true,
		});
		view.merged = ["lists", "transit.status"];
		const provider = (instanceId: string) => ({
			instanceId,
			pluginId: instanceId,
			status: "ok",
			provides: ["transit.status"],
		});
		(view.instances as unknown[]).push(provider("ha"), provider("uk"));
		view.items = {
			"transit.status": [
				{ instance: "ha", id: "sensor.central", name: "Central" },
				{ instance: "uk", id: "jubilee", name: "Jubilee" },
			],
		};
		const w = mount(AppsPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const card = () => w.get('[data-app-config="commute"]');
		expect(card().text()).toContain("Home screen only");
		// Its own app cannot be removed, and it is never "not set up".
		expect(card().find("button.danger").exists()).toBe(false);
		expect(card().text()).not.toContain("Not set up");
		await card().get('[data-items="transit.status"]').setValue("chosen");
		expect(
			card()
				.findAll("[data-item-list] [data-item]")
				.map((i) => i.attributes("data-item")),
		).toEqual(["ha/sensor.central", "uk/jubilee"]);
		// Choosing sources keeps the ones the items come from.
		const sources = card().get('[data-sources="transit.status"] select');
		await sources.setValue("chosen");
		const save = async () => {
			await w.get("button.primary").trigger("click");
			await flushPromises();
			return (sent("widgets.update") as { widgets: unknown[] }).widgets;
		};
		const stored = {
			id: "commute",
			type: "commute",
			items: {
				"transit.status": [
					{ instance: "ha", id: "sensor.central" },
					{ instance: "uk", id: "jubilee" },
				],
			},
			sources: { "transit.status": { mode: "all", instances: ["ha", "uk"] } },
		};
		const items = () =>
			card()
				.findAll("[data-item-list] [data-item]")
				.map((i) => i.attributes("data-item"));
		const removeHa = () =>
			card().get('[data-source-list] [data-item="ha"] [data-remove]');
		// Named in words, not by its id.
		expect(card().get("summary h3").text()).toBe("Line status");
		const down = () =>
			card().get(
				'[data-item-list] [data-item="ha/sensor.central"] [aria-label="Move Central down"]',
			);
		await down().trigger("click");
		expect(items()).toEqual(["uk/jubilee", "ha/sensor.central"]);
		expect(down().attributes("disabled")).toBeDefined();
		await card().get('[aria-label="Move Central up"]').trigger("click");
		expect(items()).toEqual(["ha/sensor.central", "uk/jubilee"]);
		await removeHa().trigger("click");
		expect(removeHa().text()).toBe("Remove, with its chosen items");
		expect(items()).toHaveLength(2);
		await removeHa().trigger("click");
		expect(await save()).toEqual([
			{
				...stored,
				items: { "transit.status": [{ instance: "uk", id: "jubilee" }] },
				sources: { "transit.status": { mode: "all", instances: ["uk"] } },
			},
		]);
	});

	it("says when only restricted services provide a capability", async () => {
		const view = results["widgets.read"] as {
			instances: Array<Record<string, unknown>>;
		};
		view.instances = view.instances.filter((i) => i.restricted);
		const w = mount(AppsPage, { global: { plugins: [i18n] } });
		await flushPromises();
		expect(
			w.get('[data-app-config="lists"] [data-source-problem="lists"]').text(),
		).toContain("Only restricted services");
	});

	it("adds a children's app that shows only its own source, and saves it", async () => {
		const w = mount(AppsPage, { global: { plugins: [i18n] } });
		await flushPromises();
		expect(w.text()).toContain("In the dock");

		await w.get("section:last-of-type select").setValue("lists");
		const add = w
			.findAll("button")
			.find((b) => b.text() === "Add" && !b.element.closest("fieldset"))!;
		await add.trigger("click");
		const card = w.findAll("[data-app-config]").at(-1)!;
		await card.get("input").setValue("Kids' lists");
		await card.get("input").trigger("change");
		await card.get('[data-sources="lists"] select').setValue("chosen");
		await card.get('[data-sources="lists"] select').trigger("change");
		expect(card.text()).toContain("family");
		// Swap the first chosen source for the children's one.
		await card
			.get('[data-sources="lists"] ol + .apps__add select')
			.setValue("kids");
		await card
			.findAll('[data-sources="lists"] button')
			.find((b) => b.text() === "Add")!
			.trigger("click");
		await card.get('[data-sources="lists"] li [data-remove]').trigger("click");
		await w.get("button.primary").trigger("click");
		await flushPromises();

		const { widgets } = sent("widgets.update") as {
			widgets: Array<Record<string, unknown>>;
		};
		expect(widgets).toEqual([
			{
				id: expect.stringMatching(/^app-/),
				type: "lists",
				name: "Kids' lists",
				sources: { lists: { mode: "all", instances: ["kids"] } },
			},
		]);
	});

	it("removes a type's own app, keeping it as hidden, and drops an unchanged one", async () => {
		const w = mount(AppsPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const photos = w.get('[data-app-config="photos"]');
		await photos.get("input").setValue("Pictures");
		await photos.get("input").trigger("change");
		await photos
			.findAll("button")
			.find((b) => b.text() === "Remove app")!
			.trigger("click");
		expect(w.find('[data-app-config="photos"]').exists()).toBe(false);
		expect(w.get("[data-removed-apps]").text()).toContain("Photos");
		await w.get("button.primary").trigger("click");
		await flushPromises();
		// Its changes go with it.
		expect(sent("widgets.update")).toEqual({
			widgets: [{ id: "photos", type: "photos", hidden: true }],
		});
	});

	it("adds a removed type's own app back, unchanged", async () => {
		const view = results["widgets.read"] as { stored: unknown[] };
		view.stored = [
			{ id: "photos", type: "photos", hidden: true },
			{ id: "lists", type: "lists", name: "Shopping" },
		];
		const w = mount(AppsPage, { global: { plugins: [i18n] } });
		await flushPromises();
		expect(w.find('[data-app-config="photos"]').exists()).toBe(false);
		expect(w.find("[data-apps-unsaved]").exists()).toBe(false);
		await w
			.get("[data-removed-apps]")
			.findAll("button")
			.find((b) => b.text() === "Add back")!
			.trigger("click");
		expect(w.find('[data-app-config="photos"]').exists()).toBe(true);
		expect(w.find("[data-removed-apps]").exists()).toBe(false);
		await w.get("button.primary").trigger("click");
		await flushPromises();
		expect(sent("widgets.update")).toEqual({
			widgets: [{ id: "lists", type: "lists", name: "Shopping" }],
		});
	});
});

describe("connection and keys on an instance's card (ADR-031, ADR-035)", () => {
	const RAIL = "https://api1.raildata.org.uk";
	beforeEach(() => {
		results["credentials.status"] = {
			storage: { mode: "encrypted", provider: "systemd", count: 2 },
			credentials: [
				{
					scope: "hub:updates",
					name: "token",
					source: "missing",
					updatedAt: null,
				},
				{
					scope: "plugin:media",
					name: "accessToken",
					variable: "JELLYFIN_TOKEN",
					source: "env",
					updatedAt: null,
				},
				{
					scope: "plugin:recipes",
					name: "token",
					source: "store",
					updatedAt: 1,
				},
				{
					scope: "plugin:transit",
					name: "serviceIndicatorKey",
					source: "store",
					updatedAt: 1,
				},
			],
			names: {
				jellyfin: ["accessToken"],
				mealie: ["token"],
				"uk-transit": ["railKey", "serviceIndicatorKey", "tflKey"],
			},
			connections: {
				"uk-transit": [
					{
						id: "rail-board",
						name: "Live Departure Board",
						key: "railKey",
						url: "railBoardUrl",
						origin: RAIL,
						optional: true,
					},
					{ id: "tfl", name: "TfL", key: "tflKey", optional: true },
				],
			},
			about: {
				jellyfin: {
					purpose: "Live TV and films",
					help: { text: "Use Sign in." },
				},
			},
		};
		results["config.read"] = {
			text: "{}",
			revision: "r1",
			config: {
				plugins: [
					{
						instanceId: "media",
						plugin: "jellyfin",
						settingsFromEnv: { url: "JELLYFIN_URL" },
						credentialsFromEnv: { accessToken: "JELLYFIN_TOKEN" },
						settings: { maxHeight: 1080 },
					},
					{
						instanceId: "recipes",
						plugin: "mealie",
						settings: { url: "http://mealie.lan" },
					},
					{
						instanceId: "transit",
						plugin: "uk-transit",
						settings: { railBoardUrl: `${RAIL}/ldb` },
					},
				],
			},
			problems: [],
			env: { JELLYFIN_URL: true },
			envUrls: { JELLYFIN_URL: "http://jellyfin.lan:8096" },
			plugins: ["jellyfin", "mealie", "uk-transit"],
			signIn: { jellyfin: ["quick-connect", "password"] },
		};
		results["config.history"] = [];
		results["settings.read"] = { theme: "auto" };
		results["config.update"] = {
			changed: ["plugins.media"],
			applied: [],
			restartRequired: [],
			keys: ["media/accessToken"],
		};
		results["signIn.status"] = {
			instances: [
				{
					instanceId: "media",
					plugin: "jellyfin",
					methods: ["quick-connect"],
					signedIn: false,
				},
				{
					instanceId: "other",
					plugin: "jellyfin",
					methods: ["quick-connect"],
					signedIn: true,
				},
			],
		};
		results["webData.status"] = {
			instances: [
				{ instanceId: "recipes", plugin: "mealie", apps: ["Mealie"] },
			],
		};
	});
	const mounted = async () => {
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		return w;
	};
	const saveBar = (w: VueWrapper) =>
		w
			.get("[data-save-bar]")
			.findAll("button")
			.find((b) => b.text() === "Save changes")!
			.trigger("click");

	it("says what the service adds, and where its URL comes from", async () => {
		const w = await mounted();
		const card = w.get('[data-connection="media"]');
		expect(card.get("[data-purpose]").text()).toBe("Live TV and films");
		expect(card.get("[data-help]").text()).toBe("Use Sign in.");
		expect(card.text()).toContain("JELLYFIN_URL");
		expect((card.get("[data-url]").element as HTMLInputElement).value).toBe(
			"http://jellyfin.lan:8096",
		);
		expect(card.text()).toContain("secrets.env (JELLYFIN_TOKEN)");
		// Only this instance signs in here.
		expect(card.get("[data-sign-in]").text()).toContain("media");
		expect(card.get("[data-sign-in]").text()).not.toContain("other (jellyfin)");
	});

	it("saves a typed URL and key with the page, the key only to the hub's store", async () => {
		const w = await mounted();
		const card = w.get('[data-connection="media"]');
		await card.get("[data-url]").setValue("https://jellyfin.example.lan");
		await card.get('[data-key="accessToken"] input').setValue("tok");
		expect(card.text()).toContain("Set when you save");
		expect(w.get('[data-instance="media"]').text()).toContain("keys not saved");
		await saveBar(w);
		await flushPromises();
		const sentUpdate = sent("config.update") as {
			config: { plugins: Array<Record<string, unknown>> };
			credentials: unknown;
		};
		expect(sentUpdate.credentials).toEqual({ media: { accessToken: "tok" } });
		expect(sentUpdate.config.plugins[0]).toMatchObject({
			instanceId: "media",
			settings: { maxHeight: 1080, url: "https://jellyfin.example.lan" },
		});
		expect(sentUpdate.config.plugins[0]).not.toHaveProperty("settingsFromEnv");
		expect(JSON.stringify(sentUpdate.config)).not.toContain("tok");
	});

	it("clears a stored key when the page is saved, and can keep it after all", async () => {
		const w = await mounted();
		const key = w.get('[data-connection="recipes"] [data-key="token"]');
		const clearButton = () =>
			key.findAll("button").find((b) => b.text() === "Clear");
		await clearButton()!.trigger("click");
		expect(key.text()).toContain("Cleared when you save");
		await key
			.findAll("button")
			.find((b) => b.text() === "Keep it")!
			.trigger("click");
		expect(clearButton()).toBeDefined();
		await clearButton()!.trigger("click");
		await saveBar(w);
		await flushPromises();
		expect(
			(sent("config.update") as { credentials: unknown }).credentials,
		).toEqual({ recipes: { token: null } });
	});

	it("tests the connection with the URL and keys as typed", async () => {
		results["config.testConnection"] = { ok: true };
		const w = await mounted();
		const card = w.get('[data-connection="recipes"]');
		await card.get("[data-url]").setValue("http://new.lan");
		await card.get('[data-key="token"] input').setValue("typed");
		await card.get("[data-test-connection]").trigger("click");
		await flushPromises();
		expect(sent("config.testConnection")).toEqual({
			instanceId: "recipes",
			settings: { url: "http://new.lan" },
			credentials: { token: "typed" },
		});
		// The outcome sits beside the button, with how long the check took.
		const result = card.get("[data-test-connection] + [data-test-result]");
		expect(result.get("[data-state]").attributes("data-state")).toBe("ok");
		expect(result.text()).toMatch(/^Connected · \d+ ms$/);
		// Clearing site data is offered for this saved web instance.
		expect(card.find("[data-web-data]").exists()).toBe(true);
	});

	it("shows the test running, then why it failed, beside the button", async () => {
		let answer!: (v: ProbeResult) => void;
		const api = await import("../src/api");
		const w = await mounted();
		const card = w.get('[data-connection="recipes"]');
		vi.mocked(api.op).mockImplementationOnce(async (name, args) => {
			calls.push({ name, args });
			return new Promise<ProbeResult>((r) => (answer = r));
		});
		await card.get("[data-test-connection]").trigger("click");
		const result = () => card.get("[data-test-result]");
		expect(result().get("[data-state]").attributes("data-state")).toBe(
			"testing",
		);
		expect(result().attributes("role")).toBe("status");
		expect(
			card.get("[data-test-connection]").attributes("disabled"),
		).toBeDefined();
		answer({ ok: false, code: "auth", message: "Mealie refused the token" });
		await flushPromises();
		expect(result().get("[data-state]").attributes("data-state")).toBe(
			"failed",
		);
		expect(result().text()).toBe("Mealie refused the token");
	});

	it("sets up a new instance's URL and key before its first save", async () => {
		results["config.testConnection"] = { ok: true };
		const w = await mounted();
		await w.get("[data-add-plugin]").setValue("mealie");
		await w
			.findAll("label")
			.find((l) => l.text().includes("Instance id "))!
			.get("input")
			.setValue("kitchen");
		await w.get("[data-add-instance]").trigger("click");
		const card = w.get('[data-connection="kitchen"]');
		await card.get("[data-url]").setValue("http://kitchen.lan");
		await card.get('[data-key="token"] input').setValue("new-key");
		await card.get("[data-test-connection]").trigger("click");
		await flushPromises();
		expect(sent("config.testConnection")).toEqual({
			instanceId: "kitchen",
			plugin: "mealie",
			settings: { url: "http://kitchen.lan" },
			credentials: { token: "new-key" },
		});
		await saveBar(w);
		await flushPromises();
		const update = sent("config.update") as {
			config: { plugins: Array<{ instanceId: string; settings?: unknown }> };
			credentials: unknown;
		};
		expect(update.credentials).toEqual({ kitchen: { token: "new-key" } });
		expect(
			update.config.plugins.find((p) => p.instanceId === "kitchen"),
		).toMatchObject({ settings: { url: "http://kitchen.lan" } });
	});

	describe("with a pairing code", () => {
		const parts = {
			url: "wss://seneschal.example:8765",
			fingerprint: Array(32).fill("A1").join(":"),
			token: "paired-token",
		};
		const codeOf = (fields: object) =>
			`seneschal:${btoa(JSON.stringify(fields)).replace(/=+$/, "").replaceAll("+", "-").replaceAll("/", "_")}`;
		/** A new instance of the voice assistant, before it is saved. */
		const added = async () => {
			const status = results["credentials.status"] as {
				names: object;
				about: object;
			};
			Object.assign(status.names, { seneschal: ["token"] });
			Object.assign(status.about, {
				seneschal: {
					purpose: "Voice",
					pairing: {
						prefix: "seneschal:",
						settings: ["url", "fingerprint"],
						key: "token",
					},
				},
			});
			const read = results["config.read"] as { plugins: string[] };
			read.plugins.push("seneschal");
			Object.assign(read, {
				requests: { seneschal: ["widget.open", "media.pause", "media.mute"] },
				voice: ["seneschal"],
			});
			const w = await mounted();
			await w.get("[data-add-plugin]").setValue("seneschal");
			await w
				.findAll("label")
				.find((l) => l.text().includes("Instance id "))!
				.get("input")
				.setValue("voice");
			await w.get("[data-add-instance]").trigger("click");
			return { w, card: w.get('[data-connection="voice"]') };
		};

		it("takes the code apart, tests with its parts and saves them, the key only to the hub's store", async () => {
			results["config.testConnection"] = {
				ok: true,
				message:
					"Connected to Seneschal 0.4.1. It has this panel in the kitchen.",
			};
			const { w, card } = await added();
			const field = card.get("[data-pairing] input");
			await field.setValue(` ${codeOf(parts)}
`);
			expect(card.get("[data-pairing] [data-result]").text()).toBe(
				"The code is complete. Save changes to use it.",
			);
			// It holds the key, so it does not stay on the page.
			await flushPromises();
			expect((field.element as HTMLInputElement).value).toBe("");
			expect((card.get("[data-url]").element as HTMLInputElement).value).toBe(
				parts.url,
			);
			expect(card.get('[data-key="token"]').text()).toContain(
				"Set when you save",
			);
			await card.get("[data-test-connection]").trigger("click");
			await flushPromises();
			const { token, ...settings } = parts;
			expect(sent("config.testConnection")).toEqual({
				instanceId: "voice",
				plugin: "seneschal",
				settings,
				credentials: { token },
			});
			// What the plugin has to say, instead of only that it connected.
			expect(card.get("[data-test-result]").text()).toMatch(
				/^Connected to Seneschal 0\.4\.1\. It has this panel in the kitchen\. · \d+ ms$/,
			);
			await saveBar(w);
			await flushPromises();
			const update = sent("config.update") as {
				config: { plugins: Array<{ instanceId: string }> };
				credentials: unknown;
			};
			expect(update.credentials).toEqual({ voice: { token } });
			expect(
				update.config.plugins.find((p) => p.instanceId === "voice"),
			).toMatchObject({ plugin: "seneschal", settings });
			expect(JSON.stringify(update.config)).not.toContain(token);
		});

		it("says when a code is another service's, or not whole, and changes nothing", async () => {
			const { card } = await added();
			const field = card.get("[data-pairing] input");
			const problem = () => card.find("[data-pairing] [data-result]");
			await field.setValue("https://seneschal.example");
			expect(problem().text()).toContain("not one of this service's");
			expect(field.attributes("aria-invalid")).toBe("true");
			await field.setValue(codeOf(parts).slice(0, -20));
			expect(problem().text()).toContain("Part of this code is missing");
			await field.setValue(codeOf({ ...parts, token: undefined }));
			expect(problem().text()).toContain("Part of this code is missing");
			await field.setValue("");
			expect(problem().exists()).toBe(false);
			expect((card.get("[data-url]").element as HTMLInputElement).value).toBe(
				"",
			);
			expect(card.get('[data-key="token"]').text()).toContain("Not set");
		});

		it("says what a voice assistant may be allowed in plain words, and whose voice counts", async () => {
			const { w } = await added();
			const access = w.get('[data-instance="voice"] [data-part="access"]');
			// Open, because it can do nothing so far.
			expect(access.attributes("open")).toBeDefined();
			expect(access.get("[data-voice]").text()).toContain("visitors");
			expect(access.text()).toContain("Nothing is ticked");
			expect(access.findAll(".grant label").map((l) => l.text())).toEqual([
				"Open an app, a recipe or a list",
				"Pause what is playing",
				"Mute what is playing, and turn its sound on again",
			]);
			expect(access.findAll("code").map((c) => c.text())).toEqual([
				"widget.open",
				"media.pause",
				"media.mute",
			]);
			await access.get("[data-allow-all]").trigger("click");
			expect(access.find("[data-allow-all]").exists()).toBe(false);
			expect(access.text()).not.toContain("Nothing is ticked");
			// It stays open while someone chooses.
			expect(access.attributes("open")).toBeDefined();
			await saveBar(w);
			await flushPromises();
			const { config } = sent("config.update") as {
				config: { plugins: Array<{ instanceId: string; grants?: string[] }> };
			};
			expect(
				config.plugins.find((p) => p.instanceId === "voice")!.grants,
			).toEqual(["widget.open", "media.pause", "media.mute"]);
			// Another plugin says nothing of voices.
			expect(w.find('[data-instance="recipes"] [data-voice]').exists()).toBe(
				false,
			);
		});
	});

	it("shows each connection's URL beside its key, and points out one without the other", async () => {
		results["config.testConnection"] = { ok: true };
		const w = await mounted();
		const rail = w.get(
			'[data-connection="transit"] [data-connection-row="rail-board"]',
		);
		expect(
			(rail.get('input[type="url"]').element as HTMLInputElement).value,
		).toBe(`${RAIL}/ldb`);
		expect(rail.get("[data-problem]").text()).toContain("needs its key");
		await rail
			.get('input[type="url"]')
			.setValue("https://elsewhere.example/ldb");
		expect(rail.get("[data-problem]").text()).toContain(
			`must start with ${RAIL}/`,
		);
		await rail.get('input[type="url"]').setValue(`${RAIL}/ldb2`);
		await rail.get('input[type="password"]').setValue("rail-key");
		expect(rail.find("[data-problem]").exists()).toBe(false);
		await rail.get("[data-test-connection]").trigger("click");
		await flushPromises();
		expect(sent("config.testConnection")).toEqual({
			instanceId: "transit",
			connection: "rail-board",
			settings: { railBoardUrl: `${RAIL}/ldb2` },
			credentials: { railKey: "rail-key" },
		});
	});
});

describe("Hub credentials page", () => {
	it("lists only the hub's own secrets and leftovers, and sets one", async () => {
		results["credentials.status"] = {
			storage: { mode: "encrypted", provider: "systemd", count: 1 },
			credentials: [
				{ scope: "hub:mqtt", name: "password", source: "store", updatedAt: 1 },
				{
					scope: "plugin:media",
					name: "accessToken",
					source: "store",
					updatedAt: 1,
				},
				{ scope: "plugin:gone", name: "token", source: "store", updatedAt: 1 },
			],
		};
		results["config.read"] = {
			config: { plugins: [{ instanceId: "media", plugin: "jellyfin" }] },
		};
		results["credentials.set"] = { applied: "MQTT reconnected" };
		const w = mount(CredentialsPage, { global: { plugins: [i18n] } });
		await flushPromises();
		expect(
			w.findAll("[data-row]").map((r) => r.attributes("data-row")),
		).toEqual(["hub:mqtt/password", "plugin:gone/token"]);
		const row = w.get('[data-row="hub:mqtt/password"]');
		await row.get("input").setValue("secret");
		await row.get("form").trigger("submit");
		await flushPromises();
		expect(sent("credentials.set")).toEqual({
			scope: "hub:mqtt",
			name: "password",
			value: "secret",
		});
		expect(w.text()).toContain("Saved: MQTT reconnected.");
	});
});

describe("Configuration page", () => {
	it("loads its forms from the hub's reply (a reactive copy, not structuredClone)", async () => {
		results["config.read"] = {
			text: "{}",
			revision: "r1",
			config: {
				plugins: [{ instanceId: "ha", plugin: "home-assistant", settings: {} }],
			},
			problems: [],
			env: {},
			envUrls: {},
			plugins: ["home-assistant", "jellyfin"],
		};
		results["config.history"] = [];
		results["settings.read"] = { theme: "auto" };
		const errors: unknown[] = [];
		const w = mount(ConfigPage, {
			global: {
				plugins: [i18n],
				config: { errorHandler: (e) => void errors.push(e) },
			},
		});
		await flushPromises();
		expect(errors).toEqual([]);
		expect(w.text()).toContain("home-assistant");
		expect(w.text()).toContain("Credentials page");
		expect(w.findAll("option").map((o) => o.text())).toContain("jellyfin");
	});

	it("starts a new instance from its plugin's defaults, and leaves existing ones alone", async () => {
		results["config.read"] = {
			text: "{}",
			revision: "r1",
			config: {
				plugins: [{ instanceId: "ha", plugin: "home-assistant", settings: {} }],
			},
			problems: [],
			env: {},
			envUrls: {},
			plugins: ["audiobookshelf", "home-assistant"],
			defaults: {
				audiobookshelf: { widgetName: "Audiobooks", defaultRate: 1 },
				"home-assistant": { calendarDays: 62 },
			},
		};
		results["config.history"] = [];
		results["settings.read"] = { theme: "auto" };
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const texts = () =>
			w
				.findAll("textarea")
				.map((t) => (t.element as HTMLTextAreaElement).value);
		expect(texts()[0]).toBe("{}");
		const pick = w
			.findAll("select")
			.find((s) =>
				s.findAll("option").some((o) => o.text() === "audiobookshelf"),
			)!;
		await pick.setValue("audiobookshelf");
		const id = w
			.findAll("label")
			.find((l) => l.text().includes("Instance id"))!
			.get("input");
		await id.setValue("books-sam");
		await w.get("[data-add-instance]").trigger("click");
		expect(texts()).toContain(
			JSON.stringify({ widgetName: "Audiobooks", defaultRate: 1 }, null, 2),
		);
		expect(texts()[0]).toBe("{}");
	});

	it("hides an experimental plugin's instances while experimental features are off, and keeps them", async () => {
		results["config.read"] = {
			text: "{}",
			revision: "r1",
			config: {
				plugins: [
					{ instanceId: "ha", plugin: "home-assistant", settings: {} },
					{
						instanceId: "media",
						plugin: "jellyfin",
						settings: { music: true },
					},
				],
			},
			problems: [],
			env: {},
			envUrls: {},
			plugins: ["home-assistant"],
			hidden: ["media"],
		};
		results["config.history"] = [];
		results["settings.read"] = { theme: "auto" };
		results["config.update"] = {
			changed: [],
			applied: [],
			restartRequired: [],
		};
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		expect(w.find('[data-instance="ha"]').exists()).toBe(true);
		expect(w.find('[data-instance="media"]').exists()).toBe(false);
		expect(w.findAll("option").map((o) => o.text())).not.toContain("jellyfin");
		await w.get("[data-experimental]").setValue(true);
		expect(w.text()).toContain("can fail or behave unexpectedly");
		await w
			.get("[data-save-bar]")
			.findAll("button")
			.find((b) => b.text() === "Save changes")!
			.trigger("click");
		await flushPromises();
		expect((sent("config.update") as { config: unknown }).config).toMatchObject(
			{
				experimental: true,
				plugins: [
					{ instanceId: "ha" },
					{ instanceId: "media", settings: { music: true } },
				],
			},
		);
	});

	it("offers the core commands a plugin requests as grants, and lets one it does not be removed (ADR-035)", async () => {
		results["config.read"] = {
			text: "{}",
			revision: "r1",
			config: {
				plugins: [
					{
						instanceId: "ha",
						plugin: "home-assistant",
						settings: {},
						grants: ["wipe.start"],
					},
					{ instanceId: "photos", plugin: "immich", settings: {} },
				],
			},
			problems: [],
			env: {},
			envUrls: {},
			plugins: ["home-assistant", "immich"],
			requests: { "home-assistant": ["notify.raise", "timers.start"] },
		};
		results["config.history"] = [];
		results["settings.read"] = { theme: "auto" };
		results["config.update"] = {
			changed: [],
			applied: [],
			restartRequired: [],
		};
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const grants = w.get('[data-instance="ha"] [data-grants]');
		const boxes = () => grants.findAll('input[type="checkbox"]');
		expect(grants.findAll("code").map((c) => c.text())).toEqual([
			"notify.raise",
			"timers.start",
			"wipe.start",
		]);
		expect(boxes().map((b) => (b.element as HTMLInputElement).checked)).toEqual(
			[false, false, true],
		);
		expect(grants.text()).toContain("The plugin does not ask for this");
		expect(w.get('[data-instance="photos"] [data-grants]').text()).toContain(
			"This plugin asks for none.",
		);
		await boxes()[0]!.setValue(true);
		await boxes()[2]!.setValue(false);
		await w
			.get("[data-save-bar]")
			.findAll("button")
			.find((b) => b.text() === "Save changes")!
			.trigger("click");
		await flushPromises();
		expect(
			(sent("config.update") as { config: { plugins: unknown[] } }).config
				.plugins[0],
		).toMatchObject({ instanceId: "ha", grants: ["notify.raise"] });
	});

	it("draws a plugin's settings as a form from its schema, with the JSON beneath (ADR-035)", async () => {
		results["config.read"] = {
			text: "{}",
			revision: "r1",
			config: {
				plugins: [
					{
						instanceId: "recipes",
						plugin: "mealie",
						settings: { url: "http://m.test", refreshMinutes: 20 },
					},
					{ instanceId: "photos", plugin: "immich", settings: {} },
				],
			},
			problems: [],
			env: {},
			envUrls: {},
			plugins: ["mealie", "immich"],
			settingsSchemas: {
				mealie: {
					type: "object",
					additionalProperties: false,
					properties: {
						url: { type: "string" },
						refreshMinutes: { type: "integer", title: "Refresh every" },
					},
				},
			},
			urlSettings: { mealie: ["url"], immich: ["url"] },
			network: {
				recipes: { hosts: ["m.test"] },
				photos: { hosts: [], lan: true, any: true },
			},
		};
		results["config.history"] = [];
		results["settings.read"] = { theme: "auto" };
		results["config.update"] = {
			changed: [],
			applied: [],
			restartRequired: [],
		};
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const recipes = w.get('[data-instance="recipes"]');
		expect(recipes.get("[data-network]").text()).toBe("May contact: m.test.");
		expect(w.get('[data-instance="photos"] [data-network]').text()).toBe(
			"May contact: devices on your home network, any address, on the internet too.",
		);
		expect(recipes.find("[data-settings-form]").exists()).toBe(true);
		expect(recipes.find('[data-setting="/url"]').exists()).toBe(false);
		expect(recipes.text()).toContain("Edit as JSON");
		await recipes.get('[data-setting="/refreshMinutes"] input').setValue("45");
		expect(
			(recipes.get("details textarea").element as HTMLTextAreaElement).value,
		).toContain('"refreshMinutes": 45');
		// Without a schema, the settings stay JSON.
		const photos = w.get('[data-instance="photos"]');
		expect(photos.find("[data-settings-form]").exists()).toBe(false);
		expect(photos.find("textarea").exists()).toBe(true);
		await w
			.get("[data-save-bar]")
			.findAll("button")
			.find((b) => b.text() === "Save changes")!
			.trigger("click");
		await flushPromises();
		expect(
			(sent("config.update") as { config: { plugins: unknown[] } }).config
				.plugins[0],
		).toMatchObject({
			settings: { url: "http://m.test", refreshMinutes: 45 },
		});
	});

	it("overrides an instance's memory figures, and sets the hub's warning share (ADR-035)", async () => {
		results["config.read"] = {
			text: "{}",
			revision: "r1",
			config: {
				plugins: [{ instanceId: "recipes", plugin: "mealie", settings: {} }],
			},
			problems: [],
			env: {},
			envUrls: {},
			plugins: ["mealie"],
			memory: { mealie: { limitMb: 512 } },
		};
		results["config.history"] = [];
		results["settings.read"] = { theme: "auto" };
		results["config.update"] = {
			changed: [],
			applied: [],
			restartRequired: [],
		};
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const field = (key: string) =>
			w.get(`[data-instance="recipes"] [data-memory-field="${key}"]`);
		expect(field("limitMb").attributes("placeholder")).toBe("512");
		expect(field("warnMb").attributes("placeholder")).toBe("410");
		await field("limitMb").setValue("1024");
		expect(field("warnMb").attributes("placeholder")).toBe("819");
		await w.get("[data-memory-percent]").setValue("50");
		expect(field("warnMb").attributes("placeholder")).toBe("512");
		await w
			.get("[data-save-bar]")
			.findAll("button")
			.find((b) => b.text() === "Save changes")!
			.trigger("click");
		await flushPromises();
		expect(sent("config.update")).toMatchObject({
			config: {
				pluginMemoryWarnPercent: 50,
				plugins: [{ instanceId: "recipes", memory: { limitMb: 1024 } }],
			},
		});
	});

	it("offers each declaration of a declarative plugin, such as Kids TV, as its own choice", async () => {
		results["config.read"] = {
			text: "{}",
			revision: "r1",
			config: { plugins: [] },
			problems: [],
			env: {},
			envUrls: {},
			plugins: ["home-assistant", "youtube"],
			defaults: { youtube: { declaration: "youtube" } },
			declarations: {
				youtube: [
					{ key: "youtube", name: "YouTube" },
					{ key: "youtube-kids", name: "Kids TV" },
				],
			},
		};
		results["config.history"] = [];
		results["settings.read"] = { theme: "auto" };
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const pick = w.get("[data-add-plugin]");
		expect(pick.findAll("option").map((o) => o.text())).toEqual([
			"home-assistant",
			"youtube (YouTube)",
			"youtube (Kids TV)",
		]);
		await pick.setValue("youtube#youtube-kids");
		await w
			.findAll("label")
			.find((l) => l.text().includes("Instance id"))!
			.get("input")
			.setValue("kids-tv");
		await w.get("[data-add-instance]").trigger("click");
		const texts = w
			.findAll("textarea")
			.map((t) => (t.element as HTMLTextAreaElement).value);
		expect(texts).toContain(
			JSON.stringify({ declaration: "youtube-kids" }, null, 2),
		);
		expect(w.text()).toContain("kids-tv");
	});
});

describe("a declaration with a mobile site (ADR-033)", () => {
	it("starts a new instance with the choice shown, off; one without it gets none", async () => {
		results["config.read"] = {
			text: "{}",
			revision: "r1",
			config: { plugins: [] },
			problems: [],
			env: {},
			envUrls: {},
			plugins: ["site"],
			defaults: {},
			declarations: {
				site: [
					{ key: "site", name: "Site", mobileSite: true },
					{ key: "kids", name: "Kids" },
				],
			},
		};
		results["config.history"] = [];
		results["settings.read"] = { theme: "auto" };
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const add = async (choice: string, id: string) => {
			await w.get("[data-add-plugin]").setValue(choice);
			await w
				.findAll("label")
				.find((l) => l.text().includes("Instance id"))!
				.get("input")
				.setValue(id);
			await w.get("[data-add-instance]").trigger("click");
		};
		await add("site#site", "site-a");
		await add("site#kids", "site-kids");
		const texts = w
			.findAll("textarea")
			.map((t) => (t.element as HTMLTextAreaElement).value);
		expect(texts).toContain(
			JSON.stringify({ declaration: "site", mobileSite: false }, null, 2),
		);
		expect(texts).toContain(JSON.stringify({ declaration: "kids" }, null, 2));
	});
});

describe("unsaved changes on the Configuration page", () => {
	beforeEach(() => {
		results["config.read"] = {
			text: "{}",
			revision: "r1",
			config: {
				instanceId: "kitchen",
				plugins: [{ instanceId: "ha", plugin: "home-assistant", settings: {} }],
			},
			problems: [],
			env: {},
			envUrls: {},
			plugins: ["home-assistant", "jellyfin"],
		};
		results["config.history"] = [];
		results["settings.read"] = {
			theme: "auto",
			locale: "en-GB",
			timeZone: "Europe/London",
			highContrast: false,
			reducedMotion: false,
		};
		results["config.update"] = {
			changed: ["plugins.ha.enabled"],
			applied: [],
			restartRequired: [],
		};
	});

	it("marks the changed section and instance, offers Save and Discard, and forgets a change undone", async () => {
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		expect(w.find("[data-save-bar]").exists()).toBe(false);
		expect(w.find(".changed").exists()).toBe(false);

		const ha = w.get('[data-instance="ha"]');
		const enabled = ha.get('input[type="checkbox"]');
		await enabled.setValue(false);
		expect(ha.classes()).toContain("changed");
		expect(ha.get("summary").text()).toContain("Not saved");
		expect(w.get("[data-save-bar]").text()).toContain("Plugin instances");
		// Ticked again: nothing to save.
		await enabled.setValue(true);
		expect(w.find("[data-save-bar]").exists()).toBe(false);

		await enabled.setValue(false);
		await w
			.get("[data-save-bar]")
			.findAll("button")
			.find((b) => b.text() === "Save changes")!
			.trigger("click");
		await flushPromises();
		const sentConfig = (sent("config.update") as { config: unknown }).config;
		expect(sentConfig).toMatchObject({
			plugins: [{ instanceId: "ha", enabled: false }],
		});
	});

	it("saves changed display settings from the same bar", async () => {
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		await w
			.findAll("select")
			.find((x) => x.find('option[value="dark"]').exists())!
			.setValue("dark");
		const bar = w.get("[data-save-bar]");
		expect(bar.text()).toContain("Display settings");
		await bar
			.findAll("button")
			.find((b) => b.text() === "Save changes")!
			.trigger("click");
		await flushPromises();
		expect(sent("settings.update")).toMatchObject({ theme: "dark" });
		expect(sent("config.update")).toBeUndefined();
		expect(w.find("[data-save-bar]").exists()).toBe(false);
	});
	it("switches off showing what was heard and said by voice", async () => {
		results["settings.read"] = {
			...(results["settings.read"] as object),
			assistantWords: true,
		};
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const words = w.get("[data-assistant-words]");
		expect(words.text()).toBe("Show what was heard and said by voice");
		const box = words.get("input");
		expect((box.element as HTMLInputElement).checked).toBe(true);
		await box.setValue(false);
		await w
			.get("[data-save-bar]")
			.findAll("button")
			.find((b) => b.text() === "Save changes")!
			.trigger("click");
		await flushPromises();
		expect(sent("settings.update")).toMatchObject({ assistantWords: false });
	});
	it("has music muted for the voice assistant", async () => {
		results["settings.read"] = {
			...(results["settings.read"] as object),
			assistantMedia: "lowered",
		};
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		await w.get("[data-assistant-media] select").setValue("muted");
		await w
			.get("[data-save-bar]")
			.findAll("button")
			.find((b) => b.text() === "Save changes")!
			.trigger("click");
		await flushPromises();
		expect(sent("settings.update")).toMatchObject({ assistantMedia: "muted" });
	});
	it("schedules a special theme, and turns it off", async () => {
		results["settings.read"] = {
			...(results["settings.read"] as object),
			specialTheme: null,
		};
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const box = w.get("[data-special-theme]");
		expect(box.find("[data-look-from]").exists()).toBe(false);
		await box.get("[data-look-id]").setValue("christmas");
		await box.get("[data-look-from]").setValue("2099-12-01");
		await box.get("[data-look-to]").setValue("2099-11-30");
		expect(box.get("[data-look-status]").text()).toContain(
			"before the first day",
		);
		await box.get("[data-look-to]").setValue("2100-01-01");
		expect(box.find("[data-look-status]").exists()).toBe(false);
		expect(box.get("[data-special-current]").text()).toBe("Current: none");
		// A cleared day leaves that end open.
		await box.get("[data-look-to]").setValue("");
		const decorations = box.get("[data-look-decorations]");
		expect((decorations.element as HTMLInputElement).checked).toBe(true);
		await decorations.setValue(false);
		const save = () =>
			w
				.get("[data-save-bar]")
				.findAll("button")
				.find((b) => b.text() === "Save changes")!
				.trigger("click");
		await save();
		await flushPromises();
		expect(
			(sent("settings.update") as { specialTheme: unknown }).specialTheme,
		).toEqual({ theme: "christmas", from: "2099-12-01", decorations: false });
		// Shown again: a change to save.
		await box.get("[data-look-decorations]").setValue(true);
		await save();
		await flushPromises();
		expect(
			(sent("settings.update") as { specialTheme: unknown }).specialTheme,
		).toEqual({ theme: "christmas", from: "2099-12-01", decorations: true });

		await box.get("[data-look-id]").setValue("");
		expect(box.find("[data-look-from]").exists()).toBe(false);
		await save();
		await flushPromises();
		expect(
			(sent("settings.update") as { specialTheme: unknown }).specialTheme,
		).toBeNull();
	});

	it("says which theme shows when a one-off and a yearly one are both on, and saves the override", async () => {
		const today = Temporal.Now.plainDateISO().toString().slice(5);
		results["settings.read"] = {
			...(results["settings.read"] as object),
			specialTheme: { theme: "space" },
			specialThemeYearly: [
				{ theme: "winter", on: today, before: 30, after: 30 },
				{ theme: "christmas", on: today, before: 1, after: 1 },
			],
		};
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const current = () => w.get("[data-special-current]").text();
		// The shorter yearly theme, over the one-off that does not override.
		expect(current()).toMatch(/^Current: Christmas \(every year, until .+\)$/);
		const override = w.get("[data-look-override]");
		expect((override.element as HTMLInputElement).checked).toBe(false);
		await override.setValue(true);
		expect(current()).toBe("Current: Space (one-off)");
		expect(w.findAll("[data-yearly-dates]")[1]!.text()).toMatch(/\d{4}/);
		await w
			.get("[data-save-bar]")
			.findAll("button")
			.find((b) => b.text() === "Save changes")!
			.trigger("click");
		await flushPromises();
		expect(
			(sent("settings.update") as { specialTheme: unknown }).specialTheme,
		).toEqual({ theme: "space", override: true });
	});

	it("sets special themes every year around Christmas, Easter or a date", async () => {
		results["settings.read"] = {
			...(results["settings.read"] as object),
			specialThemeYearly: [],
		};
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const box = w.get("[data-yearly-themes]");
		await box.get("[data-yearly-add]").trigger("click");
		await box.get("[data-yearly-add]").trigger("click");
		const rows = () => box.findAll("[data-yearly-theme]");
		expect(rows()).toHaveLength(2);
		// A new one starts at Christmas, from Advent to New Year's Eve.
		expect(rows()[0]!.get("[data-yearly-dates]").text()).toMatch(/1.+31 Dec/);
		const easter = rows()[1]!;
		await easter.get("[data-yearly-look]").setValue("easter");
		await easter.get("[data-yearly-occasion]").setValue("easter");
		expect(
			(easter.get("[data-yearly-before]").element as HTMLInputElement).value,
		).toBe("7");
		expect(easter.get("[data-yearly-dates]").text()).toMatch(/\d{4}/);
		await easter.get("[data-yearly-after]").setValue("400");
		expect(
			(easter.get("[data-yearly-after]").element as HTMLInputElement).value,
		).toBe("182");
		await easter.get("[data-yearly-after]").setValue("14");
		await rows()[0]!.get("[data-yearly-remove]").trigger("click");
		await box.get("[data-yearly-add]").trigger("click");
		const spring = rows()[1]!;
		await spring.get("[data-yearly-look]").setValue("spring");
		await spring.get("[data-yearly-occasion]").setValue("date");
		await spring.get("[data-yearly-month]").setValue("3");
		await spring.get("[data-yearly-day]").setValue("1");
		await spring.get("[data-yearly-after]").setValue("91");
		await spring.get("[data-yearly-decorations]").setValue(false);
		await w
			.get("[data-save-bar]")
			.findAll("button")
			.find((b) => b.text() === "Save changes")!
			.trigger("click");
		await flushPromises();
		expect(
			(sent("settings.update") as { specialThemeYearly: unknown })
				.specialThemeYearly,
		).toEqual([
			{
				theme: "easter",
				on: "easter",
				before: 7,
				after: 14,
				decorations: true,
			},
			{
				theme: "spring",
				on: "03-01",
				before: 0,
				after: 91,
				decorations: false,
			},
		]);
	});

	it("tunes the hub's media boost and limiter, and saves them with the display settings", async () => {
		results["settings.read"] = {
			...(results["settings.read"] as object),
			audioProcessing: {
				gainDb: 9,
				limiter: {
					enabled: true,
					thresholdDb: -3,
					kneeDb: 0,
					ratio: 20,
					attackMs: 3,
					releaseMs: 250,
				},
			},
		};
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const card = w.get("[data-sound]");
		expect(card.classes()).not.toContain("changed");
		await card.get('input[type="range"]').setValue("12");
		expect(card.classes()).toContain("changed");
		// After the maximum cast volume.
		const threshold = card.findAll('input[type="number"]')[1]!;
		await threshold.setValue("-6");
		await w
			.get("[data-save-bar]")
			.findAll("button")
			.find((b) => b.text() === "Save changes")!
			.trigger("click");
		await flushPromises();
		expect(sent("settings.update")).toMatchObject({
			audioProcessing: { gainDb: 12, limiter: { thresholdDb: -6 } },
		});
		expect(w.find("[data-save-bar]").exists()).toBe(false);
	});

	it("warns when the boost has no limiter, and restores the defaults", async () => {
		results["settings.read"] = {
			...(results["settings.read"] as object),
			audioProcessing: {
				gainDb: 6,
				limiter: {
					enabled: false,
					thresholdDb: -3,
					kneeDb: 0,
					ratio: 20,
					attackMs: 3,
					releaseMs: 250,
				},
			},
		};
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const card = w.get("[data-sound]");
		expect(card.text()).toContain("can distort");
		// Only the maximum cast volume: no limiter fields.
		expect(card.findAll('input[type="number"]')).toHaveLength(1);
		await card
			.findAll("button")
			.find((b) => b.text() === "Restore the defaults")!
			.trigger("click");
		expect(card.text()).not.toContain("can distort");
		expect(card.findAll('input[type="number"]')).toHaveLength(6);
	});

	it("sets the maximum cast volume with the rest of the sound settings", async () => {
		results["settings.read"] = {
			...(results["settings.read"] as object),
			audioProcessing: {
				castMaxVolume: 80,
				gainDb: 9,
				limiter: {
					enabled: true,
					thresholdDb: -3,
					kneeDb: 0,
					ratio: 20,
					attackMs: 3,
					releaseMs: 250,
				},
			},
		};
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		await w.get("[data-cast-max]").setValue("100");
		await w
			.get("[data-save-bar]")
			.findAll("button")
			.find((b) => b.text() === "Save changes")!
			.trigger("click");
		await flushPromises();
		expect(sent("settings.update")).toMatchObject({
			audioProcessing: { castMaxVolume: 100 },
		});
	});

	it("chooses the sound output, applied at once and not through the save bar", async () => {
		results["settings.read"] = {
			...(results["settings.read"] as object),
			audioProcessing: {
				castMaxVolume: 80,
				gainDb: 9,
				limiter: {
					enabled: true,
					thresholdDb: -3,
					kneeDb: 0,
					ratio: 20,
					attackMs: 3,
					releaseMs: 250,
				},
			},
		};
		const sinks = [
			{ id: "hdmi", name: "HDMI", isDefault: true },
			{ id: "jack", name: "Headphones", isDefault: false },
		];
		results["audio.read"] = {
			sinks,
			chosen: null,
			missing: false,
			failed: false,
		};
		results["audio.select"] = {
			sinks: sinks.map((x) => ({ ...x, isDefault: x.id === "jack" })),
			chosen: "jack",
			missing: false,
			failed: false,
		};
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const card = w.get("[data-sound]");
		expect(card.text()).toContain("Playing on HDMI.");
		await card.get("[data-audio-output]").setValue("jack");
		await flushPromises();
		expect(sent("audio.select")).toEqual({ id: "jack" });
		expect(card.text()).toContain("Playing on Headphones.");
		expect(card.text()).toContain("Sound output changed.");
		expect(w.find("[data-save-bar]").exists()).toBe(false);
		await card.get("[data-audio-output]").setValue("");
		await flushPromises();
		expect(sent("audio.select")).toEqual({ id: null });
	});

	it("leaves the sound card out for a hub without sound settings", async () => {
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		expect(w.find("[data-sound]").exists()).toBe(false);
	});
});

describe("display power on the Configuration page (design 4.7)", () => {
	beforeEach(() => {
		results["config.read"] = {
			text: "{}",
			revision: "r1",
			config: { displayPower: { offAfterMinutes: false } },
			problems: [],
			env: {},
			envUrls: {},
			plugins: [],
		};
		results["config.history"] = [];
		results["config.update"] = {
			changed: ["displayPower.offAfterMinutes"],
			applied: ["display power"],
			restartRequired: [],
		};
	});

	it("shows never, and saves minutes and presence only", async () => {
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const section = w.get("[data-display-power]");
		const [off] = section.findAll("select");
		expect((off!.element as HTMLSelectElement).value).toBe("never");
		expect(w.find("[data-save-bar]").exists()).toBe(false);

		await off!.setValue("after");
		await section.get('input[type="number"]').setValue("8");
		const [, touch] = section.findAll('input[type="checkbox"]');
		await touch!.setValue(false);
		expect(section.classes()).toContain("changed");
		const bar = w.get("[data-save-bar]");
		expect(bar.text()).toContain("Display power");
		await bar
			.findAll("button")
			.find((b) => b.text() === "Save changes")!
			.trigger("click");
		await flushPromises();
		expect((sent("config.update") as { config: unknown }).config).toEqual({
			displayPower: { offAfterMinutes: 8, activity: ["presence"] },
		});
	});

	it("refuses to save with neither presence nor touch", async () => {
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const section = w.get("[data-display-power]");
		for (const box of section.findAll('input[type="checkbox"]'))
			await box.setValue(false);
		await w
			.get("[data-save-bar]")
			.findAll("button")
			.find((b) => b.text() === "Save changes")!
			.trigger("click");
		await flushPromises();
		expect(sent("config.update")).toBeUndefined();
		expect(w.text()).toContain("Choose presence, touch or both");
	});
});

describe("notification timeouts on the Configuration page (ADR-038)", () => {
	beforeEach(() => {
		results["config.read"] = {
			text: "{}",
			revision: "r1",
			config: { notifications: { timeouts: { notice: "3m" } } },
			problems: [],
			env: {},
			envUrls: {},
			plugins: [],
		};
		results["config.history"] = [];
		results["config.update"] = {
			changed: ["notifications.timeouts.alarm"],
			applied: ["notifications and alarms"],
			restartRequired: [],
		};
	});
	const save = (w: ReturnType<typeof mount>) =>
		w
			.get("[data-save-bar]")
			.findAll("button")
			.find((b) => b.text() === "Save changes")!
			.trigger("click");

	it("shows the saved and default timeouts, and saves only what is set", async () => {
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const section = w.get("[data-notifications]");
		const row = (key: string) => section.get(`[data-timeout="${key}"]`);
		const value = (key: string, sel: string) =>
			(row(key).get(sel).element as HTMLInputElement).value;
		expect(value("notice", "select")).toBe("after");
		expect(value("notice", "[data-amount]")).toBe("3");
		expect(value("notice", "[data-unit]")).toBe("m");
		expect(value("alarm", "select")).toBe("default");
		expect(row("alarm").text()).toContain("Default: 10 minutes");
		expect(row("info").text()).toContain("Default: 5 seconds");
		expect(row("alarm").find("[data-amount]").exists()).toBe(false);
		await row("alarm").get("select").setValue("after");
		await row("alarm").get("[data-amount]").setValue("2");
		await row("alarm").get("[data-unit]").setValue("h");
		await row("notice").get("select").setValue("default");
		expect(w.get("[data-save-bar]").text()).toContain(
			"Notifications and alarms",
		);
		await save(w);
		await flushPromises();
		expect((sent("config.update") as { config: unknown }).config).toEqual({
			notifications: { timeouts: { alarm: "2h" } },
		});
	});

	it("sets each severity in its own unit, or never, in any order", async () => {
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const row = (key: string) => w.get(`[data-timeout="${key}"]`);
		await row("notice").get("select").setValue("never");
		await row("interrupt").get("select").setValue("after");
		await row("interrupt").get("[data-amount]").setValue("90");
		await row("interrupt").get("[data-unit]").setValue("s");
		await row("info").get("select").setValue("after");
		await row("info").get("[data-amount]").setValue("24");
		await row("info").get("[data-unit]").setValue("h");
		await save(w);
		await flushPromises();
		expect((sent("config.update") as { config: unknown }).config).toEqual({
			notifications: {
				timeouts: { notice: false, interrupt: "90s", info: "24h" },
			},
		});
	});

	it("sets how long alarms ring and when they ring again, and keeps doorbells out (ADR-044)", async () => {
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const row = (key: string) => w.find(`[data-alarm="${key}"]`);
		expect(row("ring-for").text()).toContain("Default: until dismissed");
		// It rings until dismissed, so there is nothing to repeat.
		expect(row("ring-again").exists()).toBe(false);
		await row("ring-for").get("select").setValue("after");
		await row("ring-for").get("[data-amount]").setValue("2");
		expect(row("ring-again").text()).toContain("Default: 5 minutes");
		await row("ring-again").get("select").setValue("never");
		await w.get("[data-keep-interrupts]").setValue(false);
		await save(w);
		await flushPromises();
		expect((sent("config.update") as { config: unknown }).config).toEqual({
			notifications: {
				timeouts: { notice: "3m" },
				alarms: { ringFor: "2m", ringAgainAfter: false },
				center: { interrupts: false },
			},
		});
	});

	it("refuses an alarm time over 24 hours", async () => {
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const row = w.get('[data-alarm="ring-for"]');
		await row.get("select").setValue("after");
		await row.get("[data-amount]").setValue("1441");
		await save(w);
		await flushPromises();
		expect(sent("config.update")).toBeUndefined();
		expect(w.text()).toContain("from 1 second to 24 hours");
	});

	it("refuses a timeout over 24 hours", async () => {
		const w = mount(ConfigPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const row = w.get('[data-timeout="alarm"]');
		await row.get("select").setValue("after");
		await row.get("[data-amount]").setValue("25");
		await row.get("[data-unit]").setValue("h");
		await save(w);
		await flushPromises();
		expect(sent("config.update")).toBeUndefined();
		expect(w.text()).toContain("from 1 second to 24 hours");
	});
});

describe("leaving a page with unsaved changes", () => {
	it("asks first, and stays or leaves as chosen", async () => {
		results["config.read"] = {
			text: "{}",
			revision: "r1",
			config: { instanceId: "kitchen" },
			problems: [],
			env: {},
			envUrls: {},
			plugins: [],
		};
		results["config.history"] = [];
		results["settings.read"] = { theme: "auto" };
		results["overview.read"] = {
			version: "0.0.0-test",
			startedAt: Date.now(),
			health: "ok",
			notes: [],
			attention: [],
			updates: null,
			remote: { state: "on", urls: [] },
		};
		history.replaceState(null, "", "/config");
		const { default: AppShell } = await import("../src/AppShell.vue");
		const w = mount(AppShell, {
			props: { username: "admin" },
			global: { plugins: [i18n] },
			attachTo: document.body,
		});
		await flushPromises();
		await w.get('input[pattern="[A-Za-z0-9_-]{1,64}"]').setValue("hall");
		const nav = (label: string) =>
			w
				.findAll("nav a")
				.find((a) => a.text() === label)!
				.trigger("click");

		await nav("Overview");
		expect(w.find("[data-leave-dialog]").exists()).toBe(true);
		await w
			.findAll("[data-leave-dialog] button")
			.find((b) => b.text() === "Stay on this page")!
			.trigger("click");
		expect(w.find("[data-leave-dialog]").exists()).toBe(false);
		expect(window.location.pathname).toBe("/config");

		await nav("Overview");
		await w
			.findAll("[data-leave-dialog] button")
			.find((b) => b.text() === "Leave and lose changes")!
			.trigger("click");
		await flushPromises();
		expect(window.location.pathname).toBe("/");
		// Nothing unsaved any more: the next move does not ask.
		await nav("Configuration");
		expect(w.find("[data-leave-dialog]").exists()).toBe(false);
		w.unmount();
	});
});

describe("Layout page", () => {
	const template = (slots: string[]) => ({
		id: "ambient",
		kind: "ambient",
		bands: [
			{
				id: "glance",
				zone: "stretch",
				weight: 1,
				slots: slots.map((element) => ({ id: element, weight: 1, element })),
			},
		],
	});
	const ambient = (over: Record<string, unknown> = {}) => ({
		layoutId: "ambient",
		kind: "ambient",
		custom: false,
		setAt: null,
		default: template(["clock", "weather"]),
		saved: template(["clock"]),
		savedIsDefault: false,
		defaultIsPackaged: true,
		...over,
	});
	const button = (w: ReturnType<typeof mount>, text: string) =>
		w.findAll("button").find((b) => b.text() === text)!;

	it("makes the panel's layout the default, and goes back to the packaged one", async () => {
		results["layouts.read"] = { layouts: [ambient()] };
		results["layouts.setDefault"] = ambient({
			custom: true,
			setAt: 1,
			default: template(["clock"]),
			savedIsDefault: true,
			defaultIsPackaged: false,
		});
		results["layouts.resetDefault"] = ambient();
		const w = mount(LayoutPage, { global: { plugins: [i18n] } });
		await flushPromises();
		expect(w.text()).toContain("The default is the packaged layout.");
		expect(w.findAll(".preview")[0]!.text()).toContain("Weather");
		expect(
			button(w, "Reset to the packaged layout").attributes(),
		).toHaveProperty("disabled");

		await button(w, "Use the current layout").trigger("click");
		await flushPromises();
		expect(sent("layouts.setDefault")).toEqual({ layoutId: "ambient" });
		expect(w.text()).toContain(
			"The panel's current layout is now the default.",
		);
		expect(w.findAll(".preview")[0]!.text()).not.toContain("Weather");
		expect(button(w, "Use the current layout").attributes()).toHaveProperty(
			"disabled",
		);

		await button(w, "Reset to the packaged layout").trigger("click");
		await flushPromises();
		expect(sent("layouts.resetDefault")).toEqual({ layoutId: "ambient" });
		expect(w.text()).toContain("The default is the packaged layout.");
	});
});

describe("App order page", () => {
	const app = (id: string, more = {}) => ({
		id,
		type: id,
		icon: "list",
		hidden: false,
		...more,
	});
	beforeEach(() => {
		results["widgets.read"] = {
			configured: [
				app("photos"),
				app("watch", { hidden: true }),
				app("lists"),
				app("draw", { name: "Sam's drawing" }),
			],
			types: [],
			available: ["photos", "draw"],
		};
		results["settings.read"] = { appOrder: ["lists", "gone"] };
	});
	const open = async () => {
		const w = mount(AppOrderPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const ids = () =>
			w.findAll("[data-apps-tile]").map((b) => b.attributes("data-app"));
		const press = (what: string) => w.get(`[data-order="${what}"]`);
		return { w, ids, press, save: () => w.get("button.primary") };
	};

	it("shows the saved order without removed apps, and saves a move", async () => {
		const { w, ids, press, save } = await open();
		expect(ids()).toEqual(["lists", "photos", "draw"]);
		expect(w.text()).toContain("Sam's drawing");
		expect(w.get('[data-app="lists"]').text()).toContain("Not set up");
		expect(save().attributes("disabled")).toBeDefined();
		await w.get('[data-app="draw"]').trigger("click");
		await press("earlier").trigger("click");
		expect(ids()).toEqual(["lists", "draw", "photos"]);
		expect(w.find("[data-order-unsaved]").exists()).toBe(true);
		expect(sent("settings.update")).toBeUndefined();
		await save().trigger("click");
		await flushPromises();
		// The removed app keeps its place, and one that is gone is dropped.
		expect(sent("settings.update")).toEqual({
			appOrder: ["lists", "draw", "watch", "photos"],
		});
		expect(w.find("[data-order-unsaved]").exists()).toBe(false);
		w.unmount();
	});

	it("goes back to the default order", async () => {
		const { w, ids, press, save } = await open();
		await press("default").trigger("click");
		expect(ids()).toEqual(["photos", "lists", "draw"]);
		await save().trigger("click");
		await flushPromises();
		expect(sent("settings.update")).toEqual({ appOrder: [] });
		w.unmount();
	});
});

describe("Wi-Fi page", () => {
	const wifi = { ssid: "Home Guest", security: "wpa" };
	const open = async (saved: boolean) => {
		results["config.read"] = {
			revision: "r1",
			config: { instanceId: "kitchen", ...(saved ? { wifi } : {}) },
		};
		results["credentials.status"] = {
			credentials: saved ? [{ ...credential, source: "store" }] : [],
		};
		const w = mount(WifiPage, { global: { plugins: [i18n] } });
		await flushPromises();
		return w;
	};
	const credential = { scope: "hub:wifi", name: "password" };
	const submit = async (w: Awaited<ReturnType<typeof open>>) => {
		await w.get("form").trigger("submit");
		await flushPromises();
	};

	it("saves the network to the configuration and the password as a credential", async () => {
		const w = await open(false);
		await w.get("form input").setValue("Home Guest");
		await w.get('input[type="password"]').setValue("correct horse");
		await submit(w);
		expect(sent("credentials.set")).toEqual({
			...credential,
			value: "correct horse",
		});
		expect(sent("config.update")).toEqual({
			revision: "r1",
			config: { instanceId: "kitchen", wifi },
		});
	});

	it("changes only the password when only it is typed", async () => {
		const w = await open(true);
		await w.get('input[type="password"]').setValue("battery staple");
		await submit(w);
		expect(sent("credentials.set")).toBeDefined();
		expect(sent("config.update")).toBeUndefined();
	});

	it("refuses a password WPA does not allow, and a name over 32 bytes", async () => {
		const w = await open(true);
		await w.get('input[type="password"]').setValue("short");
		await submit(w);
		expect(w.text()).toContain("8 to 63");
		await w.get("form input").setValue("ü".repeat(17));
		await submit(w);
		expect(w.text()).toContain("32 bytes");
		expect(sent("credentials.set")).toBeUndefined();
		expect(sent("config.update")).toBeUndefined();
	});

	it("removes the network and its password once confirmed", async () => {
		const w = await open(true);
		await w.get("[data-wifi-remove]").trigger("click");
		expect(sent("config.update")).toBeUndefined();
		await w.get("[data-wifi-remove-confirm]").trigger("click");
		await flushPromises();
		expect(sent("config.update")).toEqual({
			revision: "r1",
			config: { instanceId: "kitchen" },
		});
		expect(sent("credentials.clear")).toEqual(credential);
	});
});

describe("Updates page: where updates come from (ADR-026)", () => {
	const token = { scope: "hub:updates", name: "token" };
	const open = async (repository?: string, tokenSaved = false) => {
		results["config.read"] = {
			revision: "r1",
			config: {
				instanceId: "kitchen",
				...(repository ? { updates: { repository, check: true } } : {}),
			},
		};
		results["credentials.status"] = {
			credentials: tokenSaved ? [{ ...token, source: "store" }] : [],
		};
		const w = mount(UpdateSource, {
			props: { defaultRepository: "upstream/Skyhold" },
			global: { plugins: [i18n] },
		});
		await flushPromises();
		return w;
	};
	const submit = async (w: Awaited<ReturnType<typeof open>>) => {
		await w.get("form").trigger("submit");
		await flushPromises();
	};

	it("follows a fork with an optional token, kept as a credential", async () => {
		const w = await open();
		expect(w.text()).toContain("enough for a public repository");
		await w.get("[data-update-repository]").setValue("someone/Skyhold");
		await w.get('input[type="password"]').setValue("github_pat_not_real");
		await submit(w);
		expect(sent("credentials.set")).toEqual({
			...token,
			value: "github_pat_not_real",
		});
		expect(sent("config.update")).toEqual({
			revision: "r1",
			config: {
				instanceId: "kitchen",
				updates: { repository: "someone/Skyhold" },
			},
		});
	});

	it("goes back to the official repository, keeping other update settings", async () => {
		const w = await open("someone/Skyhold");
		await w.get("[data-update-official]").trigger("click");
		await flushPromises();
		expect(sent("config.update")).toEqual({
			revision: "r1",
			config: { instanceId: "kitchen", updates: { check: true } },
		});
	});

	it("refuses a repository that is not owner/name, and removes a saved token", async () => {
		const w = await open(undefined, true);
		await w.get("[data-update-repository]").setValue("not a repository");
		await submit(w);
		expect(w.text()).toContain("owner/name");
		expect(sent("config.update")).toBeUndefined();
		await w
			.findAll("button")
			.find((b) => b.text() === "Remove token")!
			.trigger("click");
		await w.get("[data-update-remove-token]").trigger("click");
		await flushPromises();
		expect(sent("credentials.clear")).toEqual(token);
	});
});

describe("Logs page: what the hub records (design 9)", () => {
	it("shows the level the hub records from, and saves a new one", async () => {
		results["settings.read"] = { logLevel: "warn" };
		results["logs.read"] = [];
		const page = mount(LogsPage, { global: { plugins: [i18n] } });
		await flushPromises();
		const select = page.get<HTMLSelectElement>("[data-log-keep]");
		expect(select.element.value).toBe("warn");
		await select.setValue("debug");
		await flushPromises();
		expect(sent("settings.update")).toEqual({ logLevel: "debug" });
		expect(page.text()).toContain("The hub now records from Debug.");
	});
});
