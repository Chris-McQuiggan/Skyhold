import type { CastAuthoriseAnswer } from "@skyhold/sdk";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Fetcher } from "../src/fetcher";
import { Renderer } from "../src/renderer";
import { ONCE_MS, QUIET_MS, Senders } from "../src/senders";
import { parseSettings } from "../src/settings";

const dir = () => mkdtempSync(join(tmpdir(), "sky-senders-"));
const A = "192.168.1.9";
const B = "192.168.1.10";
const tick = () => new Promise((r) => setTimeout(r, 0));

function setup(dataDir = dir(), enabled = true) {
	let now = 1_000;
	const asked: string[] = [];
	let reply: (a: CastAuthoriseAnswer) => void = () => {};
	const senders = new Senders({
		enabled,
		dataDir,
		now: () => now,
		ask: (address) => {
			asked.push(address);
			return new Promise((r) => (reply = r));
		},
	});
	const fetched: string[] = [];
	const calls: Array<Record<string, unknown>> = [];
	const r = new Renderer({
		fetcher: {
			probe: async (url: string) => {
				fetched.push(url);
				return { contentType: "audio/mpeg", size: 10, ranges: true };
			},
		} as unknown as Fetcher,
		cast: {
			load: (l) => void calls.push({ ...l }),
			transport: (t) => void calls.push({ ...t }),
			volume: (v) => void calls.push({ ...v }),
			queued: (next) => void calls.push({ queued: next }),
		},
		senders,
		log: () => {},
		onChange: () => {},
	});
	const av = (action: string, from: string, args: object = {}) =>
		r.handle(
			"AVTransport",
			action,
			{ InstanceID: "0", ...args } as Record<string, string>,
			`name ${from}`,
			from,
		);
	const set = (from: string) =>
		av("SetAVTransportURI", from, { CurrentURI: `http://${from}/a.mp3` });
	const state = async (from: string) =>
		(await av("GetTransportInfo", from)).CurrentTransportState;
	return {
		senders,
		asked,
		fetched,
		calls,
		r,
		av,
		set,
		state,
		answer: async (a: CastAuthoriseAnswer) => {
			reply(a);
			await tick();
		},
		later: (ms: number) => (now += ms),
	};
}

describe("asking before a new sender plays (D1)", () => {
	it("plays nothing, and touches nobody else's cast, until someone allows it", async () => {
		const s = setup();
		await s.set(A);
		expect(s.calls).toEqual([]);
		await s.av("Play", A);
		expect(s.asked).toEqual([A]);
		expect(await s.state(A)).toBe("TRANSITIONING");
		// A second Play does not ask twice, and it controls nothing meanwhile.
		await s.av("Play", A);
		expect(s.asked).toEqual([A]);
		for (const action of ["Pause", "Next"])
			await expect(s.av(action, A)).rejects.toThrow();
		for (const [action, args] of [
			["SetVolume", { DesiredVolume: "100" }],
			["SetMute", { DesiredMute: "1" }],
			["SelectPreset", { PresetName: "FactoryDefaults" }],
		] as const)
			await expect(
				s.r.handle(
					"RenderingControl",
					action,
					{ InstanceID: "0", Channel: "Master", ...args },
					"x",
					A,
				),
			).rejects.toThrow();
		expect(s.calls).toEqual([]);
		// Nobody else can take over the open question.
		await expect(s.set(B)).rejects.toThrow();
		await s.answer("once");
		expect(s.calls.map((c) => c.action ?? "load")).toEqual(["load", "play"]);
	});

	it("leaves a playing cast alone when a new sender tries to stop or replace it", async () => {
		const s = setup();
		await s.set(A);
		await s.av("Play", A);
		await s.answer("always");
		const before = s.calls.length;
		await s.set(B);
		await expect(s.av("Pause", B)).rejects.toThrow();
		await expect(
			s.av("SetNextAVTransportURI", B, { NextURI: `http://${B}/b.mp3` }),
		).rejects.toThrow();
		await s.av("Stop", B);
		expect(s.calls).toHaveLength(before);
		expect((await s.av("GetMediaInfo", B)).CurrentURI).toContain(A);
	});

	it("keeps Always and Block over a restart, and forgets them when asking is turned off", async () => {
		const dataDir = dir();
		const s = setup(dataDir);
		await s.set(A);
		await s.av("Play", A);
		await s.answer("block");
		expect(await s.state(A)).toBe("STOPPED");
		const again = setup(dataDir);
		await expect(again.set(A)).rejects.toThrow();
		// Refused before the hub fetches anything for it.
		expect(again.fetched).toEqual([]);
		expect(again.asked).toEqual([]);
		const off = setup(dataDir, false);
		await off.set(A);
		expect(off.calls).toHaveLength(1);
		expect(existsSync(join(dataDir, "senders.json"))).toBe(false);
	});

	it("does not ask again for a minute when nobody answered", async () => {
		const s = setup();
		await s.set(A);
		await s.av("Play", A);
		await s.answer("none");
		expect((await s.av("GetTransportInfo", A)).CurrentTransportStatus).toBe(
			"ERROR_OCCURRED",
		);
		await expect(s.av("Play", A)).rejects.toThrow();
		await expect(s.set(A)).rejects.toThrow();
		s.later(QUIET_MS + 1);
		await s.set(A);
		await s.av("Play", A);
		expect(s.asked).toEqual([A, A]);
	});

	it("lets Allow once last through a playlist, until it stops or goes quiet", async () => {
		const s = setup();
		const allow = async () => {
			await s.set(A);
			await s.av("Play", A);
			await s.answer("once");
		};
		await allow();
		await s.set(A);
		await s.av("Play", A);
		s.later(ONCE_MS - 1);
		s.r.setStatus({
			state: "playing",
			positionSec: 1,
			volume: 1,
			muted: false,
		});
		s.later(ONCE_MS - 1);
		await s.av("Pause", A);
		expect(s.asked).toEqual([A]);
		await s.av("Stop", A);
		await allow();
		expect(s.asked).toEqual([A, A]);
		s.later(ONCE_MS + 1);
		await expect(s.av("Pause", A)).rejects.toThrow();
	});

	it("is off by default, with videos opened by the default rule", () => {
		expect(parseSettings({})).toMatchObject({
			askNewSenders: false,
			videoCasts: "open",
		});
		expect(parseSettings({ videoCasts: "ask" }).videoCasts).toBe("ask");
		expect(() => parseSettings({ videoCasts: "loud" })).toThrow();
	});
});
