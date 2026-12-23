import {
	hubReasons,
	healthReason,
	runPlugin,
	SDK_API_VERSION,
} from "@skyhold/sdk";
import { describe, expect, it } from "vitest";
import { pluginHealthMessages } from "../src/plugins/health-message";
import { logTemplate, logText } from "../src/services/health-text";

describe("a plugin's health reasons (ADR-043)", () => {
	it("keeps the hub's shared reasons as the hub's keys, with the plugin's text beside", () => {
		expect(
			pluginHealthMessages("immich", [hubReasons.rejected("Immich", "apiKey")]),
		).toEqual([
			{
				key: "problems.service.rejected.apiKey",
				params: { service: "Immich" },
				text: "Immich rejected the API key",
			},
		]);
	});

	it("puts the plugin's own keys under its id, with its translations", () => {
		const [m] = pluginHealthMessages(
			"dlna",
			[healthReason("portInUse", "Port 8200 is in use", { port: 8200 })],
			{ "de-DE": { health: { portInUse: "Port {port} ist belegt" } } },
		)!;
		expect(m).toEqual({
			key: "plugins.dlna.health.portInUse",
			params: { port: 8200 },
			text: "Port 8200 is in use",
			translations: { "de-DE": "Port {port} ist belegt" },
		});
	});

	it("uses only the English text for anything it cannot check", () => {
		for (const bad of [
			"not a list",
			[{ key: "Bad Key", text: "x" }],
			[{ key: "hub.noSuchReason", text: "x" }],
			[{ key: "ok" }],
			[{ key: "ok", text: "   " }],
			[hubReasons.unavailable("A"), { key: "x y", text: "b" }],
		])
			expect(
				pluginHealthMessages("p", bad),
				JSON.stringify(bad),
			).toBeUndefined();
	});

	it("drops odd params and cuts long ones", () => {
		const [m] = pluginHealthMessages("p", [
			{
				key: "thing",
				text: "t",
				params: {
					ok: "x".repeat(500),
					n: 3,
					"bad name": "y",
					inf: Infinity,
					obj: {},
				},
			},
		])!;
		expect(Object.keys(m!.params!)).toEqual(["ok", "n"]);
		expect((m!.params!.ok as string).length).toBeLessThanOrEqual(200);
	});

	it("has a hub text for every shared reason the SDK offers", () => {
		const all = [
			hubReasons.unavailable("S"),
			hubReasons.reconnecting("S"),
			hubReasons.unsupportedVersion("S", "1", "2"),
			hubReasons.settings("d"),
			...(["apiKey", "apiToken", "accessToken"] as const).flatMap((c) => [
				hubReasons.rejected("S", c),
				hubReasons.missing(c),
			]),
		];
		for (const r of all) {
			const key = `problems.service.${r.key.slice(4)}`;
			// The hub's English for the log matches what the SDK sends.
			expect(
				logTemplate(
					key,
					Object.fromEntries(
						Object.entries(r.params ?? {}).map(([k, v]) => [k, String(v)]),
					),
				),
				r.key,
			).toBe(r.text);
		}
	});

	it("travel from the plugin with its English as the reason", async () => {
		const sent: unknown[] = [];
		runPlugin(
			{
				pluginId: "p",
				version: "1.0.0",
				provides: [],
				start(ctx) {
					ctx.health("down", hubReasons.missing("apiKey"));
					ctx.health("degraded", new Error("socket closed"));
					ctx.health("degraded", [
						healthReason("a", "First"),
						healthReason("b", "Second"),
					]);
				},
			},
			{
				send: (m) => sent.push(m),
				onMessage: (l) =>
					queueMicrotask(() =>
						l({
							jsonrpc: "2.0",
							id: 1,
							method: "hello",
							params: {
								apiVersion: SDK_API_VERSION,
								instanceId: "p",
								settings: {},
								credentials: {},
								dataDir: "/tmp/p",
							},
						}),
					),
			},
		);
		await new Promise((r) => setTimeout(r, 0));
		const health = sent
			.map((m) => m as { method?: string; params?: unknown })
			.filter((m) => m.method === "health")
			.map((m) => m.params);
		expect(health).toEqual([
			{
				status: "down",
				reason: "No API key configured",
				messages: [
					{ key: "hub.missing.apiKey", text: "No API key configured" },
				],
			},
			{ status: "degraded", reason: "socket closed" },
			{
				status: "degraded",
				reason: "First; Second",
				messages: [
					{ key: "a", text: "First" },
					{ key: "b", text: "Second" },
				],
			},
		]);
		expect(
			logText(
				pluginHealthMessages(
					"p",
					(health[2] as { messages: unknown }).messages,
				)!,
			),
		).toBe("First; Second");
	});
});
