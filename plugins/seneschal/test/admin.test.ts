import type { LookupParams } from "@skyhold/sdk";
import { SecureSocketError } from "@skyhold/sdk/secure-socket";
import { afterEach, describe, expect, it, vi } from "vitest";
import { problemOf } from "../src/connection";
import { createSeneschalPlugin } from "../src/plugin";
import { parseSettings } from "../src/settings";
import { SurfaceError } from "../src/surface";
import { fakeSeneschal, TOKEN, type FakeSeneschal } from "./fake-seneschal";

let seneschal: FakeSeneschal | undefined;
afterEach(async () => {
	await seneschal?.close();
	expect(seneschal?.problems ?? []).toEqual([]);
	seneschal = undefined;
});

const probe = (
	settings: Record<string, unknown> = seneschal!.settings,
	credentials: Record<string, string> = { token: TOKEN },
) =>
	createSeneschalPlugin().probe!({
		settings,
		credentials,
		hubId: "kitchen-hub",
	});

describe("Seneschal connection test", () => {
	it("connects as this hub, and leaves without a word of what it can do", async () => {
		seneschal = await fakeSeneschal();
		expect(await probe()).toMatchObject({ ok: true });
		expect(seneschal.hellos).toMatchObject([{ instance: "kitchen-hub" }]);
		expect(seneschal.received).toHaveLength(1);
		await vi.waitFor(() => expect(seneschal!.connections()).toBe(0));
	});

	it.each([
		[
			{ area: { id: "k", name: "Kitchen" }, satellite: null },
			"This panel's room: Kitchen.",
		],
		[
			{
				area: { id: "k", name: "Kitchen" },
				satellite: { id: "s", name: "Worktop" },
			},
			"This panel's room: Kitchen. Its satellite: Worktop.",
		],
		[
			{ area: null, satellite: { id: "s", name: "Worktop" } },
			"Its satellite: Worktop.",
		],
		[
			{ area: null, satellite: null },
			"It has not been told where this panel is: say so on its Display clients page.",
		],
	])(
		"says its version and where it has the panel: %j",
		async (place, where) => {
			seneschal = await fakeSeneschal();
			seneschal.place = place;
			expect(await probe()).toEqual({
				ok: true,
				message: `Connected to Seneschal 0.4.1. ${where}`,
			});
		},
	);

	it("is content when the panel itself is connected at the time", async () => {
		seneschal = await fakeSeneschal();
		seneschal.refuse = { code: -32002, message: "Connected already" };
		expect(await probe()).toEqual({
			ok: true,
			message: "This pairing is in use already, usually by this panel itself.",
		});
	});

	it("checks the pairing before it connects", async () => {
		seneschal = await fakeSeneschal();
		const { url, fingerprint } = seneschal.settings;
		const notPaired = {
			ok: false,
			code: "invalid",
			message: expect.stringMatching(/^Not paired: /),
		};
		expect(await probe({})).toEqual(notPaired);
		expect(await probe({ url, fingerprint }, {})).toEqual(notPaired);
		for (const settings of [
			{ url, fingerprint: "" },
			{ url, fingerprint: fingerprint.slice(3) },
			{ url: url.replace("wss", "ws"), fingerprint },
			{ url: `${url}/api`, fingerprint },
			{ url: url.replace("//", "//someone@"), fingerprint },
		])
			expect(await probe(settings), JSON.stringify(settings)).toMatchObject({
				ok: false,
				code: "invalid",
				message: expect.stringMatching(/as in the pairing code$/),
			});
		expect(seneschal.connections()).toBe(0);
		expect(seneschal.asked).toEqual([]);
		// The slash at the end that a person adds does no harm.
		expect(await probe({ url: `${url}/`, fingerprint })).toMatchObject({
			ok: true,
		});
	});

	it("names a revoked pairing, another certificate and a version that does not fit", async () => {
		seneschal = await fakeSeneschal();
		expect(await probe(seneschal.settings, { token: "another" })).toEqual({
			ok: false,
			code: "auth",
			message: expect.stringContaining("no longer accepts this pairing"),
		});
		expect(
			await probe({
				url: seneschal.settings.url,
				fingerprint: Array(32).fill("AB").join(":"),
			}),
		).toEqual({
			ok: false,
			code: "certificate",
			message: expect.stringContaining("has another certificate"),
		});
		seneschal.refuse = {
			code: -32001,
			message: "No version in common",
			data: { protocols: ["0.9"] },
		};
		expect(await probe()).toEqual({
			ok: false,
			code: "invalid",
			message: expect.stringMatching(/0\.9.*0\.2.*: update Skyhold$/),
		});
		expect(seneschal.asked).toEqual(["Bearer another", `Bearer ${TOKEN}`]);
	});

	it("says when something else answered, or nothing did", async () => {
		seneschal = await fakeSeneschal();
		seneschal.status = "502 Bad Gateway";
		expect(await probe()).toEqual({
			ok: false,
			code: "error",
			message: "Seneschal answered something unexpected: HTTP 502",
		});
		await seneschal.close();
		expect(await probe()).toEqual({
			ok: false,
			code: "unreachable",
			message: "Seneschal could not be reached",
		});
	});
});

describe("the people to choose from", () => {
	const lookup = (more: Partial<LookupParams> = {}) =>
		createSeneschalPlugin().lookup!({
			kind: "people",
			settings: seneschal!.settings,
			credentials: { token: TOKEN },
			dataDir: "",
			...more,
		});

	it("are those whom Seneschal knows, while the panel itself is connected", async () => {
		seneschal = await fakeSeneschal();
		seneschal.people = [
			{ id: "p1", name: "Alex" },
			{ id: "p2", name: "Sam" },
		];
		// It does not connect: Seneschal would refuse a second one with this pairing.
		seneschal.refuse = { code: -32002, message: "Connected already" };
		expect(await lookup()).toEqual({ ok: true, items: seneschal.people });
		expect(seneschal.fetched).toEqual(["/api/surface/people"]);
		expect(seneschal.asked).toEqual([]);
	});

	it("are none until Seneschal may tell this panel, or while it knows nobody", async () => {
		seneschal = await fakeSeneschal();
		const none = async () => {
			const answer = await lookup();
			expect(answer).toMatchObject({ ok: true, items: [] });
			return "notice" in answer && answer.notice;
		};
		expect(await none()).toMatch(/turn on “Tell this display who asked”/);
		seneschal.people = [];
		expect(await none()).toMatch(/^Seneschal knows nobody so far/);
	});

	it("says why it cannot be asked", async () => {
		seneschal = await fakeSeneschal();
		seneschal.people = [];
		const { url } = seneschal.settings;
		const why = async (more?: Partial<LookupParams>) => {
			const answer = await lookup(more);
			return answer.ok ? [] : [answer.code, answer.message];
		};
		const fingerprint = Array(32).fill("AB").join(":");
		for (const [more, code, message] of [
			[{ kind: "places" }, "invalid", "No choices of kind places"],
			[{ settings: {} }, "invalid", /^Not paired: /],
			[{ credentials: {} }, "invalid", /^Not paired: /],
			[{ settings: { url } }, "invalid", /as in the pairing code$/],
			[{ settings: { url, fingerprint } }, "certificate", /has another/],
			[{ credentials: { token: "old" } }, "auth", /no longer accepts/],
		] as const)
			expect(await why(more)).toEqual([code, expect.stringMatching(message)]);
		const unexpected = "Seneschal answered something unexpected: ";
		seneschal.status = "502 Bad Gateway";
		expect(await why()).toEqual(["error", `${unexpected}HTTP 502`]);
		// Something that is no Seneschal, such as a proxy's own page.
		seneschal.status = "200 OK";
		expect(await why()).toEqual(["error", `${unexpected}no list of people`]);
		await seneschal.close();
		expect(await why()).toEqual([
			"unreachable",
			"Seneschal could not be reached",
		]);
	});
});

describe("whose apps they are", () => {
	const { url, fingerprint } = {
		url: "wss://seneschal.example:8765",
		fingerprint: Array(32).fill("AB").join(":"),
	};
	const people = (given: unknown) =>
		parseSettings({ url, fingerprint, people: given }).people;

	it("is said by an app and a person each, or not at all", () => {
		const sams = { app: "sams", person: "p1" };
		expect(people([sams, { ...sams, note: "x" }])).toEqual([sams, sams]);
		expect(people(undefined)).toEqual([]);
		for (const wrong of [{ app: "sams" }, { person: "p1" }, null, "sams"])
			expect(() => people([wrong]), JSON.stringify(wrong)).toThrow(
				/must say an app and a person/,
			);
	});
});

describe("why connecting failed", () => {
	it("keeps what only a person can put right apart from the rest", () => {
		const final = (error: unknown) => problemOf(error).final === true;
		expect(final(new SecureSocketError("certificate", ""))).toBe(true);
		expect(final(new SecureSocketError("refused", "", 401))).toBe(true);
		expect(final(new SurfaceError(-32001, "", { protocols: ["1.0"] }))).toBe(
			true,
		);
		for (const passing of [
			new SecureSocketError("timeout", ""),
			new SecureSocketError("unreachable", ""),
			new SecureSocketError("refused", "", 503),
			new SurfaceError(-32001, "without its versions"),
			new SurfaceError(-32002, ""),
			new SurfaceError(-32603, ""),
			new Error("It ended"),
		])
			expect(final(passing), passing.message).toBe(false);
		expect(problemOf(new SecureSocketError("timeout", "")).code).toBe(
			"timeout",
		);
	});

	it("puts no more than a line of Seneschal's own words into the health", () => {
		const { why } = problemOf(new SurfaceError(-32603, "x".repeat(5000)));
		expect(why.text.length).toBeLessThan(200);
	});
});
