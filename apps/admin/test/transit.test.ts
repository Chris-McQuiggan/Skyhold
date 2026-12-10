import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../src/i18n";

const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
let answer: (args: Record<string, unknown>) => unknown = () => ({});
let status: unknown = {};
vi.mock("../src/api", () => ({
	op: vi.fn(async (name: string, args: Record<string, unknown>) => {
		calls.push({ name, args });
		if (name === "credentials.status") return structuredClone(status);
		return structuredClone(answer(args));
	}),
	auth: { reauth: null, username: "", signedOut: false },
	ApiError: class ApiError extends Error {},
}));
const { default: TransitSettings } =
	await import("../src/pages/TransitSettings.vue");

const LOOKUPS: Record<string, unknown> = {
	stations: {
		ok: true,
		items: [
			{
				id: "tfl:940GZZCRWCR",
				name: "West Croydon",
				detail: "TfL · Tram",
			},
			{ id: "nr:ECR", name: "East Croydon", detail: "National Rail · ECR" },
		],
	},
	"rail-stations": {
		ok: true,
		items: [{ id: "nr:BFR", name: "London Blackfriars" }],
	},
	lines: {
		ok: true,
		items: [
			{ id: "jubilee", name: "Jubilee", detail: "TfL" },
			{
				id: "nr:TL",
				name: "Thameslink",
				detail: "National Rail · whole company",
			},
			{ id: "nr:TL/Sutton Loop", name: "Sutton Loop", detail: "route" },
		],
		notice: "National Rail names a route only while it is disrupted.",
	},
	platforms: {
		ok: true,
		items: [
			{ id: "1", name: "Platform 1" },
			{ id: "2", name: "Platform 2" },
		],
	},
};

const RAIL = "https://api1.raildata.org.uk";
const CONNECTIONS = [
	{
		id: "rail-board",
		name: "Live Departure Board",
		key: "railKey",
		url: "railBoardUrl",
		purpose: "National Rail departure boards",
		help: { url: "https://raildata.org.uk/ldb", text: "Subscribe to it." },
	},
	{ id: "stations", name: "Stations", key: "stationsKey", url: "stationsUrl" },
	{ id: "tfl", name: "TfL", key: "tflKey" },
];
const statusWith = (...keys: string[]) => ({
	credentials: keys.map((name) => ({
		scope: "plugin:uk-transit",
		name,
		source: "store",
	})),
	connections: { "uk-transit": CONNECTIONS },
});

beforeEach(() => {
	status = {};
	calls.length = 0;
	answer = (args) => LOOKUPS[args.kind as string] ?? { ok: true, items: [] };
});

const pause = () => new Promise((r) => setTimeout(r, 400));
function setup(settings: object, saved = true) {
	const model = { text: JSON.stringify(settings) };
	const w = mount(TransitSettings, {
		props: {
			instanceId: "uk-transit",
			saved,
			modelValue: model.text,
			"onUpdate:modelValue": (v: string) => {
				model.text = v;
				void w.setProps({ modelValue: v });
			},
		},
		global: { plugins: [i18n] },
	});
	return { w, now: () => JSON.parse(model.text) as Record<string, unknown> };
}

describe("UK Transit settings form (ADR-031)", () => {
	it("adds a departure board from a station search, keeping the URLs", async () => {
		const { w, now } = setup({
			lines: [],
			boards: [],
			railBoardUrl: "https://x",
		});
		const add = w.findAll('[data-lookup="stations"]').at(-1)!;
		await add.get("input").setValue("croy");
		await add.get("input").trigger("input");
		await pause();
		await flushPromises();
		expect(calls.at(-1)).toEqual({
			name: "plugins.lookup",
			args: { instanceId: "uk-transit", kind: "stations", query: "croy" },
		});
		expect(add.text()).toContain("National Rail · ECR");
		await add.get('[data-choice="nr:ECR"]').trigger("click");
		await flushPromises();
		expect(now()).toEqual({
			lines: [],
			boards: [{ id: "east-croydon", name: "East Croydon", station: "nr:ECR" }],
			railBoardUrl: "https://x",
		});
		// A second board at the same station gets its own id.
		await add.get("input").setValue("croy");
		await add.get("input").trigger("input");
		await pause();
		await flushPromises();
		await add.get('[data-choice="nr:ECR"]').trigger("click");
		expect((now().boards as Array<{ id: string }>).map((b) => b.id)).toEqual([
			"east-croydon",
			"east-croydon-2",
		]);
	});

	it("adds lines from the list, in order, and says routes are listed only while disrupted", async () => {
		const { w, now } = setup({ lines: ["jubilee"], boards: [] });
		const add = w.get('[data-lookup="lines"]');
		await add.get("input").trigger("focus");
		await flushPromises();
		// Already chosen lines are not offered again.
		expect(add.find('[data-choice="jubilee"]').exists()).toBe(false);
		expect(add.get("[data-notice]").text()).toContain(
			"only while it is disrupted",
		);
		await add.get("input").setValue("sutton");
		expect(add.findAll("[data-choice]").map((b) => b.text())).toEqual([
			"Sutton Loop",
		]);
		await add.get('[data-choice="nr:TL/Sutton Loop"]').trigger("click");
		await flushPromises();
		expect(now().lines).toEqual(["jubilee", "nr:TL/Sutton Loop"]);
		expect(w.get('[data-line="nr:TL/Sutton Loop"]').text()).toContain(
			"Sutton Loop",
		);
		// Moved up.
		await w
			.get('[data-line="nr:TL/Sutton Loop"]')
			.findAll("button")[0]!
			.trigger("click");
		expect(now().lines).toEqual(["nr:TL/Sutton Loop", "jubilee"]);
	});

	it("lists every choice, however many", async () => {
		const many = Array.from({ length: 45 }, (_, i) => ({
			id: `l${i}`,
			name: `Line ${i}`,
		}));
		answer = () => ({ ok: true, items: many });
		const { w } = setup({ lines: [] });
		const add = w.get('[data-lookup="lines"]');
		await add.get("input").trigger("focus");
		await flushPromises();
		expect(add.findAll("[data-choice]")).toHaveLength(45);
	});

	it("chooses platforms in use, or typed, and a station trains must call at", async () => {
		const { w, now } = setup({
			boards: [{ id: "home", station: "nr:ECR" }],
		});
		const board = w.get('[data-board="home"]');
		const platforms = board.get('[data-lookup="platforms"]');
		await platforms.get("input").trigger("focus");
		await flushPromises();
		expect(calls.at(-1)!.args).toEqual({
			instanceId: "uk-transit",
			kind: "platforms",
			query: "nr:ECR",
		});
		await platforms.get('[data-choice="1"]').trigger("click");
		await flushPromises();
		const typed = board.get("form.inline");
		await typed.get("input").setValue("2a");
		await typed.trigger("submit");
		await flushPromises();
		expect(now().boards).toEqual([
			{ id: "home", station: "nr:ECR", platforms: ["1", "2a"] },
		]);
		const calling = board.get('[data-lookup="rail-stations"]');
		await calling.get("input").setValue("black");
		await calling.get("input").trigger("input");
		await pause();
		await flushPromises();
		await calling.get('[data-choice="nr:BFR"]').trigger("click");
		await flushPromises();
		expect(now().boards).toEqual([
			{
				id: "home",
				station: "nr:ECR",
				platforms: ["1", "2a"],
				callingAt: "BFR",
			},
		]);
		// Removing the last platform drops the field, so every platform shows.
		await w.get('[data-platform="1"]').get("button").trigger("click");
		await w.get('[data-platform="2a"]').get("button").trigger("click");
		expect(now().boards).toEqual([
			{ id: "home", station: "nr:ECR", callingAt: "BFR" },
		]);
	});

	it("hides what needs a connection that is not set up, and says where to get it", async () => {
		status = statusWith("tflKey");
		const { w } = setup({ boards: [{ id: "home", station: "nr:ECR" }] });
		await flushPromises();
		const panel = w.get("[data-setup]");
		expect(
			panel.findAll("[data-missing]").map((x) => x.attributes("data-missing")),
		).toEqual(["rail-board", "stations"]);
		expect(panel.text()).toContain("National Rail departure boards");
		expect(
			panel.get('a[href="https://raildata.org.uk/ldb"]').attributes("target"),
		).toBe("_blank");
		const open = panel
			.findAll("button")
			.find((b) => b.text() === "Open Connection and keys")!;
		await open.trigger("click");
		expect(w.emitted("connection")).toHaveLength(1);
		// The National Rail board says why it shows nothing, and offers no National Rail lookups.
		const board = w.get('[data-board="home"]');
		expect(board.find("[data-needs]").exists()).toBe(true);
		expect(board.find('[data-lookup="platforms"]').exists()).toBe(false);
		expect(board.find('[data-lookup="rail-stations"]').exists()).toBe(false);
		// The board search is TfL's only, without a choice.
		expect(w.find("[data-where]").exists()).toBe(false);
		const add = w.findAll('[data-lookup="tfl-stations"]').at(-1)!;
		await add.get("input").setValue("wim");
		await add.get("input").trigger("input");
		await pause();
		await flushPromises();
		expect(calls.at(-1)!.args).toMatchObject({
			kind: "tfl-stations",
			query: "wim",
		});
	});

	it("offers TfL only, National Rail only or both once both are set up", async () => {
		status = statusWith("railKey", "stationsKey", "tflKey");
		const { w } = setup({
			boards: [],
			railBoardUrl: `${RAIL}/ldb`,
			stationsUrl: `${RAIL}/stations`,
		});
		await flushPromises();
		expect(w.find("[data-setup]").exists()).toBe(false);
		const radios = w.get("[data-where]").findAll('input[type="radio"]');
		expect(radios).toHaveLength(3);
		await radios[1]!.setValue(true);
		expect(w.find('[data-lookup="tfl-stations"]').exists()).toBe(true);
		await radios[2]!.setValue(true);
		expect(w.find('[data-lookup="rail-stations"]').exists()).toBe(true);
	});

	it("counts a URL from an environment variable as set", async () => {
		status = statusWith("railKey", "stationsKey", "tflKey");
		const model = JSON.stringify({
			boards: [],
			stationsUrl: `${RAIL}/stations`,
		});
		const w = mount(TransitSettings, {
			props: {
				instanceId: "uk-transit",
				saved: true,
				fromEnv: ["railBoardUrl"],
				modelValue: model,
			},
			global: { plugins: [i18n] },
		});
		await flushPromises();
		expect(w.find("[data-setup]").exists()).toBe(false);
	});

	it("offers no search until the instance is saved, and leaves settings it cannot read alone", () => {
		const unsaved = setup({ boards: [] }, false);
		expect(unsaved.w.text()).toContain("Save this instance");
		expect(unsaved.w.find("[data-lookup]").exists()).toBe(false);
		const w = mount(TransitSettings, {
			props: { instanceId: "x", saved: true, modelValue: "{ not json" },
			global: { plugins: [i18n] },
		});
		expect(w.text()).toContain("not valid JSON");
	});
});
