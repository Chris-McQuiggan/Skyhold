import { describe, expect, it } from "vitest";
import { type ManifestPairing, readPairingCode } from "../src/pairing";

const PAIRING: ManifestPairing = {
	prefix: "service:",
	settings: ["url", "fingerprint"],
	key: "token",
};
const code = (fields: unknown, prefix = "service:") =>
	prefix + Buffer.from(JSON.stringify(fields)).toString("base64url");
const whole = { url: "wss://a.lan:1", fingerprint: "AB:CD", token: "s3cret" };

describe("pairing codes", () => {
	it("gives the settings and the key a code holds, however it was pasted", () => {
		const read = {
			ok: true,
			settings: { url: "wss://a.lan:1", fingerprint: "AB:CD" },
			key: "s3cret",
		};
		const text = code({ ...whole, more: 1 });
		expect(readPairingCode(PAIRING, text)).toEqual(read);
		expect(
			readPairingCode(
				PAIRING,
				`  ${text.slice(0, 20)}\n ${text.slice(20, 40)}\t${text.slice(40)}\r\n`,
			),
		).toEqual(read);
		// Names in any script, and both of base64url's own characters.
		const odd = { ...whole, url: "wss://küche.lan/?>~ÿ" };
		expect(code(odd)).toMatch(/[-_]/);
		expect(readPairingCode(PAIRING, code(odd))).toMatchObject({
			settings: { url: odd.url },
		});
	});

	it("tells a code of something else from one with a part missing", () => {
		const other = { ok: false, problem: "other" };
		const incomplete = { ok: false, problem: "incomplete" };
		for (const text of [
			"",
			"hello",
			code(whole, "another:"),
			`service:${"A".repeat(9_000)}`,
		])
			expect(readPairingCode(PAIRING, text), text.slice(0, 20)).toEqual(other);
		for (const text of [
			"service:",
			"service:???",
			code(whole).slice(0, -9),
			code("text"),
			code([1]),
			code({ ...whole, token: "" }),
			code({ ...whole, token: 5 }),
			code({ url: whole.url, token: whole.token }),
		])
			expect(readPairingCode(PAIRING, text), text).toEqual(incomplete);
	});
});
