import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { JsonSchema } from "@skyhold/sdk/schema";
import { mount, type VueWrapper } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { i18n } from "../src/i18n";
import { messagesFor, pluginText } from "../src/pluginText";

vi.mock("../src/api", () => ({
	op: vi.fn(async () => ({ ok: true, items: [] })),
}));
const { default: SettingsForm } = await import("../src/pages/SettingsForm.vue");

const schemaOf = (plugin: string): JsonSchema =>
	(
		JSON.parse(
			readFileSync(
				join(__dirname, "../../../plugins", plugin, "package.json"),
				"utf8",
			),
		) as { skyhold: { settings: JsonSchema } }
	).skyhold.settings;

/** The form with its model kept, as `v-model` on the Config page does. */
function form(
	schema: JsonSchema,
	settings: Record<string, unknown>,
	more: Record<string, unknown> = {},
) {
	const w: VueWrapper = mount(SettingsForm, {
		props: {
			schema,
			instanceId: "x",
			saved: true,
			hidden: ["url"],
			modelValue: JSON.stringify(settings),
			"onUpdate:modelValue": (v: string) => w.setProps({ modelValue: v }),
			...more,
		},
		global: { plugins: [i18n] },
	});
	const model = () => (w.props() as { modelValue: string }).modelValue;
	const value = () => JSON.parse(model()) as Record<string, unknown>;
	const field = (path: string) => w.get(`[data-setting="${path}"]`);
	return { w, model, value, field };
}

describe("settings form (ADR-035)", () => {
	it("draws each setting, leaves the URL to the Credentials page and folds advanced ones", () => {
		const { w, field } = form(schemaOf("mealie"), { url: "http://m.test" });
		expect(w.find('[data-setting="/url"]').exists()).toBe(false);
		expect(field("/recipesFrom").find("select").exists()).toBe(true);
		expect(field("/textDurations").get("input").attributes("type")).toBe(
			"checkbox",
		);
		const advanced = w.get("details");
		expect(advanced.get("summary").text()).toBe("Advanced");
		expect(advanced.find('[data-setting="/imageCacheMb"]').exists()).toBe(true);
		// Unset numbers show their default and stay unset.
		expect(
			field("/refreshMinutes").get("input").attributes("placeholder"),
		).toBe("15");
	});

	it("writes what is changed into the settings, and leaves out what is cleared", async () => {
		const { value, field } = form(schemaOf("mealie"), {
			url: "http://m.test",
			refreshMinutes: 20,
		});
		await field("/recipesFrom").get("select").setValue("household");
		await field("/textDurations").get("input").setValue(false);
		await field("/refreshMinutes").get("input").setValue("");
		expect(value()).toEqual({
			url: "http://m.test",
			recipesFrom: "household",
			textDurations: false,
		});
	});

	it("shows a problem beside its setting, opening Advanced when it is there", () => {
		const { w, field } = form(schemaOf("mealie"), { refreshMinutes: 0 });
		expect(field("/refreshMinutes").text()).toContain("must be at least 1");
		const advanced = w.get("details");
		expect(advanced.attributes("open")).toBeDefined();
		expect(advanced.get("summary").text()).toContain("needs attention");
	});

	it("edits lists of objects, such as Home Assistant's doorbells", async () => {
		const { value, field } = form(schemaOf("home-assistant"), {});
		const doorbells = field("/doorbells");
		await doorbells
			.findAll("button")
			.find((b) => b.text() === "Add")!
			.trigger("click");
		await field("/doorbells/0/entity").get("input").setValue("event.door");
		await field("/doorbells/0/cameras")
			.findAll("button")
			.find((b) => b.text() === "Add")!
			.trigger("click");
		await field("/doorbells/0/cameras/0").get("input").setValue("camera.door");
		expect(value()).toEqual({
			doorbells: [{ entity: "event.door", cameras: ["camera.door"] }],
		});
		// The doorbell's own Remove comes after those of its cameras.
		await field("/doorbells")
			.findAll("button")
			.filter((b) => b.text() === "Remove")
			.at(-1)!
			.trigger("click");
		expect(value()).toEqual({ doorbells: [] });
	});

	it("keeps an entry's id when it gains details, such as a calendar's name", async () => {
		const { value, field } = form(schemaOf("home-assistant"), {
			calendars: ["calendar.family"],
		});
		const shape = field("/calendars/0").get("select");
		expect(shape.element.value).toBe("0");
		await shape.setValue("1");
		expect(value()).toEqual({
			calendars: [{ entity: "calendar.family" }],
		});
		await field("/calendars/0/name").get("input").setValue("Family");
		expect(value()).toEqual({
			calendars: [{ entity: "calendar.family", name: "Family" }],
		});
	});

	it("edits a map, such as a line's own wording", async () => {
		const { value, field } = form(schemaOf("home-assistant"), {
			transit: [{ entity: "sensor.bus_29", states: {} }],
		});
		const states = field("/transit/0/states");
		await states.get("input").setValue("Late");
		await states
			.findAll("button")
			.find((b) => b.text() === "Add")!
			.trigger("click");
		await field("/transit/0/states/Late")
			.get("select")
			.setValue("minor-delays");
		expect(value()).toEqual({
			transit: [{ entity: "sensor.bus_29", states: { Late: "minor-delays" } }],
		});
	});

	it("shows a setting no longer used only while it is set, and removes it", async () => {
		const schema: JsonSchema = {
			type: "object",
			additionalProperties: false,
			properties: {
				port: { type: "integer", title: "Port" },
				oldLimit: { deprecated: true, description: "Ignored." },
			},
		};
		const { w, value, field } = form(schema, { oldLimit: 80 });
		expect(field("/oldLimit").text()).toContain("no longer used");
		await field("/oldLimit").get("button").trigger("click");
		expect(value()).toEqual({});
		expect(w.find('[data-setting="/oldLimit"]').exists()).toBe(false);
	});

	it("says when the JSON cannot be read, rather than losing it", () => {
		const { w, model } = form(schemaOf("mealie"), {});
		void w.setProps({ modelValue: "{ not json" });
		return w.vm.$nextTick().then(() => {
			expect(w.text()).toContain("not valid JSON");
			expect(model()).toBe("{ not json");
		});
	});

	it("labels settings with the plugin's own text in the viewer's language", () => {
		const { field } = form(
			schemaOf("mealie"),
			{},
			{
				messages: {
					settings: { recipesFrom: { title: "Rezepte aus" } },
				},
			},
		);
		expect(field("/recipesFrom").text()).toContain("Rezepte aus");
	});
});

describe("settings form accessibility", () => {
	it("labels every control, and ties its description and problem to it", () => {
		const { w } = form(schemaOf("mealie"), { refreshMinutes: 0 });
		for (const control of w.findAll("input, select, textarea")) {
			const id = control.attributes("id");
			expect(id, control.html()).toBeTruthy();
			expect(w.find(`label[for="${id}"]`).exists(), control.html()).toBe(true);
		}
		const refresh = w.get('[data-setting="/refreshMinutes"] input');
		expect(refresh.attributes("aria-invalid")).toBe("true");
		const described = refresh.attributes("aria-describedby")!.split(" ");
		expect(
			described.map((d) => w.get(`[id="${d}"]`).text()).join(" "),
		).toContain("must be at least 1");
	});

	it("folds lists with a count, opens one holding a problem, and names what Remove removes", () => {
		const { w, field } = form(schemaOf("home-assistant"), {
			calendars: ["calendar.family"],
			doorbells: [{ entity: "light.not_a_doorbell" }],
		});
		const calendars = field("/calendars").get("details");
		expect(calendars.get("summary").text()).toContain("Calendars");
		expect(calendars.get("summary").text()).toContain("1 entry");
		expect(calendars.attributes("open")).toBeUndefined();
		const doorbells = field("/doorbells").get("details");
		expect(doorbells.attributes("open")).toBeDefined();
		expect(doorbells.get("summary").text()).toContain("needs attention");
		expect(
			calendars
				.findAll("button")
				.map((b) => b.attributes("aria-label"))
				.filter(Boolean),
		).toEqual(["Remove Calendar 1: calendar.family", "Add Calendar"]);
		expect(
			w
				.find('[data-setting="/doorbells/0/entity"] [aria-invalid="true"]')
				.exists(),
		).toBe(true);
	});

	it("chooses an icon from the picker, and goes back to the default", async () => {
		const { value, field } = form(schemaOf("youtube"), {});
		const icon = field("/icon");
		await icon.get('[data-icon-choice="star"]').trigger("click");
		expect(value()).toEqual({ icon: "star" });
		await icon
			.findAll("button")
			.find((b) => b.text() === "Use the default")!
			.trigger("click");
		expect(value()).toEqual({});
	});
});

describe("a plugin's own text (ADR-035)", () => {
	it("chooses the exact language, then the language alone, else none", () => {
		const all = { "de-DE": { purpose: "A" }, fr: { purpose: "B" } };
		expect(messagesFor(all, "de-DE")).toEqual({ purpose: "A" });
		expect(messagesFor(all, "fr-CA")).toEqual({ purpose: "B" });
		expect(messagesFor(all, "en-GB")).toEqual({});
		expect(messagesFor(undefined, "de-DE")).toEqual({});
	});

	it("falls back to the manifest's own text", () => {
		const m = { help: { text: "Hilfe" } };
		expect(pluginText(m, "help.text", "Help")).toBe("Hilfe");
		expect(pluginText(m, "purpose", "Purpose")).toBe("Purpose");
		expect(pluginText({}, "help.text")).toBeUndefined();
	});
});
