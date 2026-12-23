import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	findHelper,
	HelperCallError,
	helperClient,
} from "../src/system/helper-client";

let server: Server | null = null;
afterEach(() => {
	server?.close();
	server = null;
});

/** A helper on a socket in a temporary folder, answering each request line with `reply`. */
async function helper(reply: (request: unknown) => string | null) {
	const path = join(mkdtempSync(join(tmpdir(), "skyhold-helper-")), "h.sock");
	const requests: unknown[] = [];
	server = createServer((socket) => {
		socket.setEncoding("utf8");
		let buffer = "";
		socket.on("data", (chunk: string) => {
			buffer += chunk;
			const nl = buffer.indexOf("\n");
			if (nl < 0) return;
			const request = JSON.parse(buffer.slice(0, nl));
			requests.push(request);
			const answer = reply(request);
			// Split across writes, as a stream may deliver it.
			if (answer !== null) {
				socket.write(answer.slice(0, 3));
				setTimeout(() => socket.end(answer.slice(3)), 5);
			}
		});
	});
	await new Promise<void>((r) => server!.listen(path, r));
	return { path, requests };
}

describe("system helper client", () => {
	it("sends one JSON line and resolves with the helper's result", async () => {
		const h = await helper(
			() => `${JSON.stringify({ ok: true, result: ["a"] })}\n`,
		);
		const client = helperClient(h.path);
		expect(await client.call("logs.journal", { since: 5 })).toEqual(["a"]);
		expect(await client.call("system.reboot")).toEqual(["a"]);
		expect(h.requests).toEqual([
			{ op: "logs.journal", args: { since: 5 } },
			{ op: "system.reboot" },
		]);
	});

	it("rejects with the helper's own error code", async () => {
		const h = await helper(
			() => `${JSON.stringify({ ok: false, code: "denied", message: "No" })}\n`,
		);
		const error = await helperClient(h.path)
			.call("system.reboot")
			.catch((e) => e);
		expect(error).toBeInstanceOf(HelperCallError);
		expect(error).toMatchObject({ code: "denied", message: "No" });
		// A code the hub does not know keeps only the helper's English.
		expect((error as HelperCallError).says).toBeUndefined();
	});

	it("words the helper's known refusals for the reader (ADR-043)", () => {
		expect(new HelperCallError("no-previous", "x").says).toEqual({
			key: "api.helper.no-previous",
		});
		expect(
			new HelperCallError("install-failed", "apt-get failed: E: broken").says,
		).toEqual({
			key: "api.helper.install-failed",
			params: { detail: "E: broken" },
		});
		expect(
			new HelperCallError("not-newer", "Version 1.0.0 is not newer than 1.1.0")
				.says,
		).toEqual({
			key: "api.helper.not-newer",
			params: { version: "1.0.0", current: "1.1.0" },
		});
	});

	it("rejects a reply that is not JSON", async () => {
		const h = await helper(() => "nonsense\n");
		await expect(
			helperClient(h.path).call("system.reboot"),
		).rejects.toMatchObject({ code: "bad-reply" });
	});

	it("times out when the helper never answers", async () => {
		const h = await helper(() => null);
		await expect(
			helperClient(h.path).call("system.reboot", undefined, 50),
		).rejects.toMatchObject({ code: "timeout" });
	});

	it("says the helper is not running when nothing listens", async () => {
		const path = join(
			mkdtempSync(join(tmpdir(), "skyhold-helper-")),
			"none.sock",
		);
		await expect(
			helperClient(path).call("system.reboot"),
		).rejects.toMatchObject({
			code: "unavailable",
		});
		expect(findHelper(path)).toBeNull();
	});

	it("finds the helper when its socket exists", async () => {
		const h = await helper(() => null);
		expect(findHelper(h.path)?.path).toBe(h.path);
	});
});
