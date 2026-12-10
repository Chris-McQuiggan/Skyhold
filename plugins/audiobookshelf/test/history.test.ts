import {
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AbsApi } from "../src/api";
import { History } from "../src/history";
import { Sessions } from "../src/sessions";

let dir = "";
let now = Date.parse("2026-12-01T10:00:00Z");
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "abs-history-"));
	now = Date.parse("2026-12-01T10:00:00Z");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const open = (log?: (m: string) => void, user = "sam") => {
	const h = new History(dir, () => now, log);
	h.belongsTo(user);
	return h;
};
const saved = () =>
	(JSON.parse(readFileSync(file(), "utf8")) as { changes: object[] }).changes;
const file = () => join(dir, "history.json");

describe("the history of places", () => {
	it("survives a restart, holding only ids, places and times", () => {
		open().note("b1", 3000, 115, "replaced");
		expect(open().of("b1")).toEqual([
			{ key: "b1", fromSec: 3000, toSec: 115, at: now, reason: "replaced" },
		]);
		expect(Object.keys(saved()[0]!).sort()).toEqual([
			"at",
			"fromSec",
			"key",
			"reason",
			"toSec",
		]);
		expect(statSync(file()).mode & 0o777).toBe(0o600);
	});

	it("keeps 20 per item, 500 in all, for 90 days", () => {
		const h = open();
		for (let i = 0; i < 30; i++) {
			now += 120_000;
			h.note("b1", 1000 + i * 100, 0, "jump");
		}
		expect(h.of("b1")).toHaveLength(20);
		expect(h.of("b1")[0]!.fromSec).toBe(3900);
		for (let i = 0; i < 600; i++) h.note(`x${i}`, 1000, 0, "jump");
		expect(saved()).toHaveLength(500);
		now += 91 * 86_400_000;
		h.note("b2", 1000, 0, "jump");
		expect(saved()).toHaveLength(1);
	});

	it("starts again from a file it cannot read, and drops what is not a change", () => {
		const logs: string[] = [];
		writeFileSync(file(), "{nonsense");
		expect(open((m) => logs.push(m)).of("b1")).toEqual([]);
		expect(logs).toHaveLength(1);
		const good = { key: "b1", fromSec: 1, toSec: 2, at: now, reason: "jump" };
		writeFileSync(
			file(),
			JSON.stringify({
				user: "sam",
				changes: [null, good, { ...good, at: 1e300 }, { ...good, fromSec: -1 }],
			}),
		);
		expect(open().of("b1")).toEqual([good]);
	});

	it("is never shown to another person, or kept once they have the instance", () => {
		open().note("b1", 3000, 115, "jump");
		expect(open(undefined, "alex").of("b1")).toEqual([]);
		expect(readFileSync(file(), "utf8")).not.toContain("b1");
		expect(open().of("b1")).toEqual([]);
	});

	it("goes on without a place to save", () => {
		writeFileSync(join(dir, "file"), "");
		const logs: string[] = [];
		const h = new History(
			join(dir, "file", "no"),
			() => now,
			(m) => logs.push(m),
		);
		h.belongsTo("sam");
		h.note("b1", 1000, 0, "jump");
		expect(h.of("b1")).toHaveLength(1);
		expect(logs.length).toBeGreaterThan(0);
	});
});

describe("jumps and a slow server", () => {
	it("times a report when it happens, not when its turn comes", async () => {
		const history = new History(null, () => now);
		let release = () => {};
		const slow = new Promise<void>((done) => (release = done));
		const post = (path: string) =>
			path.endsWith("/play")
				? Promise.resolve({
						id: "s1",
						playMethod: 0,
						duration: 9000,
						startTime: 1000,
						audioTracks: [
							{
								contentUrl: "/api/items/i/file/1",
								mimeType: "audio/mpeg",
								duration: 9000,
							},
						],
					})
				: slow;
		const sessions = new Sessions({
			api: () => ({ baseUrl: "http://x", post }) as unknown as AbsApi,
			now: () => now,
			deviceId: "d",
			deviceName: "d",
			version: "1",
			log: () => {},
			reachable: () => {},
			history,
		});
		await sessions.play("i", undefined, 1);
		const report = (positionSec: number) =>
			sessions.progress({ id: "i", state: "playing", positionSec });
		await report(1000);
		const all = [];
		for (let n = 1; n <= 6; n++) {
			now += 15_000;
			all.push(report(1000 + n * 25));
		}
		release();
		await Promise.all(all);
		expect(history.of("i")).toEqual([]);
		// A real jump still is one.
		now += 15_000;
		await report(5000);
		expect(history.of("i")).toMatchObject([{ fromSec: 1150, toSec: 5000 }]);
	});
});
