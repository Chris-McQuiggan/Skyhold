import { describe, expect, it } from "vitest";
import {
	classifyProbeError,
	probeHttp,
	runPlugin,
	type PluginDefinition,
} from "../src";

const fakeFetch =
	(status: number | Error): typeof fetch =>
	async () => {
		if (status instanceof Error) throw status;
		return new Response(null, { status });
	};
const failed = (code: string) =>
	Object.assign(new TypeError("fetch failed"), { cause: { code } });

describe("probeHttp", () => {
	it("classifies statuses and failures", async () => {
		const run = (s: number | Error) =>
			probeHttp("https://svc.example/api", {}, { fetch: fakeFetch(s) });
		expect(await run(200)).toEqual({ ok: true });
		expect(await run(401)).toMatchObject({ ok: false, code: "auth" });
		expect(await run(403)).toMatchObject({ code: "auth" });
		expect(await run(404)).toMatchObject({ code: "invalid" });
		expect(await run(500)).toMatchObject({ code: "error" });
		expect(await run(failed("ECONNREFUSED"))).toMatchObject({
			code: "unreachable",
		});
		expect(await run(failed("DEPTH_ZERO_SELF_SIGNED_CERT"))).toMatchObject({
			code: "certificate",
		});
		expect(
			await run(Object.assign(new Error("t"), { name: "TimeoutError" })),
		).toMatchObject({ code: "timeout" });
		expect(await probeHttp("ftp://x", {})).toMatchObject({ code: "invalid" });
		expect(classifyProbeError(new Error("x"))).toMatchObject({
			code: "unreachable",
		});
	});

	it("never puts headers in its messages", async () => {
		const r = await probeHttp(
			"https://svc.example/api",
			{ Authorization: "Bearer secret-token" },
			{ fetch: fakeFetch(401) },
		);
		expect(JSON.stringify(r)).not.toContain("secret-token");
	});
});

describe("probe in the runtime", () => {
	function connect(definition: PluginDefinition) {
		const toPlugin: Array<(m: unknown) => void> = [];
		const replies: unknown[] = [];
		let started = false;
		runPlugin(
			{ ...definition, start: () => void (started = true) },
			{
				send: (m) => void replies.push(m),
				onMessage: (l) => void toPlugin.push(l),
			},
		);
		return {
			send: (m: unknown) => toPlugin.forEach((l) => l(m)),
			replies,
			started: () => started,
		};
	}
	const base = { pluginId: "p", version: "1", provides: [], start() {} };

	it("answers probe without hello, and never starts the plugin", async () => {
		const c = connect({
			...base,
			probe: async ({ settings, credentials }) => ({
				ok: settings.url === "u" && credentials.token === "t",
			}),
		});
		c.send({
			jsonrpc: "2.0",
			id: "probe",
			method: "probe",
			params: { settings: { url: "u" }, credentials: { token: "t" } },
		});
		await new Promise((r) => setTimeout(r, 0));
		expect(c.replies).toEqual([
			{ jsonrpc: "2.0", id: "probe", result: { ok: true } },
		]);
		expect(c.started()).toBe(false);
	});

	it("answers method-not-found when the plugin has no probe", async () => {
		const c = connect(base);
		c.send({ jsonrpc: "2.0", id: "probe", method: "probe", params: {} });
		await new Promise((r) => setTimeout(r, 0));
		expect(c.replies).toEqual([
			expect.objectContaining({
				error: expect.objectContaining({ code: -32601 }),
			}),
		]);
	});
});
