import { afterEach, describe, expect, it, vi } from "vitest";
import {
	CommandError,
	CommandRegistry,
	type CommandDef,
} from "../src/commands/registry";
import { LogBuffer } from "../src/log";
import { makeCore, mqtt, ui } from "./helpers";

afterEach(() => vi.useRealTimers());

const log = new LogBuffer(100).logger("test");

function registry() {
	const r = new CommandRegistry(log, {
		isGranted: (i, c) => i === "ha-1" && c === "test.echo",
	});
	const def: CommandDef<{ text: string }, string> = {
		commandId: "test.echo",
		exposure: ["ui", "plugin"],
		args: {
			type: "object",
			required: ["text"],
			properties: { text: { type: "string" } },
			additionalProperties: false,
		},
		handler: ({ text }) => text,
	};
	r.register(def);
	return r;
}

describe("CommandRegistry", () => {
	it("runs an exposed command with valid arguments", async () => {
		expect(await registry().invoke("test.echo", { text: "hi" }, ui)).toEqual({
			status: "ok",
			value: "hi",
		});
	});

	it("rejects channels outside the exposure", async () => {
		const result = await registry().invoke("test.echo", { text: "hi" }, mqtt);
		expect(result).toMatchObject({ status: "rejected", reason: "not-exposed" });
	});

	it("validates arguments at the edge", async () => {
		const result = await registry().invoke("test.echo", { text: 3 }, ui);
		expect(result).toMatchObject({
			status: "rejected",
			reason: "invalid-args",
		});
	});

	it("requires a host grant for plugin requests", async () => {
		const r = registry();
		expect(
			await r.invoke(
				"test.echo",
				{ text: "x" },
				{
					channel: "plugin",
					source: "plugin:other",
					pluginInstanceId: "other",
				},
			),
		).toMatchObject({
			reason: "not-granted",
		});
		expect(
			await r.invoke(
				"test.echo",
				{ text: "x" },
				{ channel: "plugin", source: "plugin:ha-1", pluginInstanceId: "ha-1" },
			),
		).toEqual({
			status: "ok",
			value: "x",
		});
	});

	it("requires one for a request by voice too, and one that names no plugin has none", async () => {
		const r = registry();
		r.register({
			commandId: "test.say",
			exposure: ["voice"],
			args: {},
			handler: () => "said",
		});
		const granted = new CommandRegistry(log, {
			isGranted: (i, c) => i === "ha-1" && c === "test.say",
		});
		granted.register({
			commandId: "test.say",
			exposure: ["voice"],
			args: {},
			handler: () => "said",
		});
		const voice = (pluginInstanceId?: string) => ({
			channel: "voice" as const,
			source: "voice:x",
			...(pluginInstanceId ? { pluginInstanceId } : {}),
		});
		expect(await r.invoke("test.say", {}, voice("ha-1"))).toMatchObject({
			reason: "not-granted",
		});
		expect(await granted.invoke("test.say", {}, voice())).toMatchObject({
			reason: "not-granted",
		});
		expect(await granted.invoke("test.say", {}, voice("ha-1"))).toEqual({
			status: "ok",
			value: "said",
		});
	});

	it("reports handler errors without throwing", async () => {
		const r = new CommandRegistry(log);
		r.register({
			commandId: "test.fail",
			exposure: ["ui"],
			args: {},
			handler: () => {
				throw new CommandError("zone-busy", "busy");
			},
		});
		r.register({
			commandId: "test.crash",
			exposure: ["ui"],
			args: {},
			handler: () => {
				throw new Error("secret detail");
			},
		});
		expect(await r.invoke("test.fail", {}, ui)).toEqual({
			status: "failed",
			code: "zone-busy",
			message: "busy",
		});
		expect(await r.invoke("test.crash", {}, ui)).toEqual({
			status: "failed",
			code: "internal",
			message: "The command failed",
		});
	});

	it("refuses duplicate, malformed and unexposed registrations", () => {
		const r = registry();
		expect(() =>
			r.register({
				commandId: "test.echo",
				exposure: ["ui"],
				args: {},
				handler: () => 0,
			}),
		).toThrow();
		expect(() =>
			r.register({
				commandId: "Bad",
				exposure: ["ui"],
				args: {},
				handler: () => 0,
			}),
		).toThrow();
		expect(() =>
			r.register({
				commandId: "test.none",
				exposure: [],
				args: {},
				handler: () => 0,
			}),
		).toThrow();
	});
});

describe("v1 exposure table (design 4.1)", () => {
	// Mirrors the approved table. Changing an entry here needs the project owner's approval.
	const APPROVED: Record<string, string[]> = {
		"widget.open": ["ui", "mqtt", "voice"],
		"widget.close": ["ui", "mqtt", "voice"],
		"widget.focus": ["ui", "mqtt"],
		"widget.fullscreen": ["ui", "mqtt"],
		"widget.move": ["ui"],
		"widget.resize": ["ui"],
		"layout.apply": ["ui", "mqtt", "voice"],
		"layout.edit": ["ui"],
		"display.wake": ["ui", "mqtt"],
		"display.sleep": ["ui", "mqtt"],
		"display.brightness": ["ui", "mqtt"],
		"timer.start": ["ui", "mqtt"],
		"timer.pause": ["ui", "mqtt"],
		"timer.resume": ["ui", "mqtt"],
		"timer.cancel": ["ui", "mqtt"],
		"timer.dismiss": ["ui", "mqtt", "voice"],
		// ADR-047: starting an offered timer, and cooking from the recipe on the screen.
		"timer.suggestion.accept": ["ui", "voice"],
		"recipe.step": ["voice"],
		"recipe.read": ["voice"],
		"results.open": ["voice"],
		"notify.raise": ["ui", "mqtt", "plugin"],
		"notify.dismiss": ["ui", "mqtt"],
		"notify.silence": ["ui", "voice"],
		"entities.call": ["ui", "mqtt"],
		"media.play": ["ui", "mqtt", "voice"],
		"media.pause": ["ui", "mqtt", "voice"],
		"media.seek": ["ui", "mqtt"],
		// ADR-036: a speaker's own volume, UI only; the hub's Media volume is `audio.volume`.
		"media.volume": ["ui"],
		// ADR-036, ADR-047: MQTT and voice may set the Media category only, which the handler checks.
		"audio.volume": ["ui", "mqtt", "voice"],
		"media.stop": ["ui", "mqtt", "voice"],
		"media.next": ["ui", "voice"],
		"media.previous": ["ui", "voice"],
		"media.mute": ["ui", "voice"],
		"media.enqueue": ["ui"],
		"media.shuffle": ["ui"],
		"media.repeat": ["ui"],
		"photos.next": ["ui", "mqtt"],
		"photos.previous": ["ui", "mqtt"],
		"photos.pause": ["ui", "mqtt"],
		"photos.resume": ["ui", "mqtt"],
		"photos.show": ["ui", "mqtt"],
		"photos.restore": ["ui", "mqtt"],
		"lists.add": ["ui"],
		"lists.check": ["ui"],
		"lists.uncheck": ["ui"],
		"lists.remove": ["ui"],
		"reminders.add": ["ui"],
		"reminders.change": ["ui"],
		"reminders.cancel": ["ui"],
		"reminders.done": ["ui"],
		"reminders.again": ["ui"],
	};

	it("registers implemented commands with exactly the approved exposure, and nothing else beyond ui", () => {
		const core = makeCore();
		const table = core.commands.exposureTable();
		for (const [id, exposure] of Object.entries(APPROVED))
			expect(table[id], id).toEqual(exposure);
		for (const [id, exposure] of Object.entries(table)) {
			if (!(id in APPROVED))
				expect(
					exposure,
					`${id} is not in the v1 table, so it must be UI-only`,
				).toEqual(["ui"]);
		}
		core.stop();
	});
});
