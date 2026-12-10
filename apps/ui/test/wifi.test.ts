import { afterEach, describe, expect, it, vi } from "vitest";
import { wifiPayload } from "../src/wifi/payload";
import { qrMatrix } from "../src/wifi/qr";
import { qrShape } from "../src/wifi/shape";
import { mountApp, settle } from "./helpers";

afterEach(() => {
	document.body.innerHTML = "";
	vi.restoreAllMocks();
});
const home = { ssid: "Home Guest", security: "wpa", hidden: false } as const;

describe("wifi payload", () => {
	it("escapes the format's own characters", () => {
		expect(wifiPayload({ ...home, ssid: 'a;b,c:d"e\\f' }, "p;w")).toBe(
			'WIFI:T:WPA;S:a\\;b\\,c\\:d\\"e\\\\f;P:p\\;w;;',
		);
	});
	it("says when a network is open or hidden, and gives no password for an open one", () => {
		expect(wifiPayload({ ...home, security: "open", hidden: true }, "x")).toBe(
			"WIFI:T:nopass;S:Home Guest;H:true;;",
		);
	});
});

describe("QR encoder", () => {
	it("grows with the text, up to version 20, and refuses more", () => {
		// Level H, byte mode: 7 bytes fit version 1, 119 fit 10, 382 fit 20.
		for (const [bytes, size] of [
			[7, 21],
			[8, 25],
			[119, 57],
			[120, 61],
			[382, 97],
		] as const)
			expect(qrMatrix("a".repeat(bytes))).toHaveLength(size);
		expect(() => qrMatrix("a".repeat(383))).toThrow(RangeError);
	});
	it("fits the longest name and password, all escaped", () => {
		const text = wifiPayload(
			{ ssid: ";".repeat(32), security: "wpa", hidden: true },
			"\\".repeat(63),
		);
		expect(() => qrMatrix(text)).not.toThrow();
	});
	// This symbol was read back with an independent decoder (jsQR) before it was recorded here.
	it("draws a known symbol", () => {
		const rows = qrMatrix("WIFI:T:WPA;").map((r) =>
			r.map((d) => (d ? "#" : ".")).join(""),
		);
		expect(rows).toEqual([
			"#######.#.#####...#######",
			"#.....#.#..##.#...#.....#",
			"#.###.#...##.#.##.#.###.#",
			"#.###.#.####..##..#.###.#",
			"#.###.#.#...##....#.###.#",
			"#.....#.####..##..#.....#",
			"#######.#.#.#.#.#.#######",
			".........###..##.........",
			"...#..#..##..####..###.##",
			"..#.##......#.#.##.....#.",
			"..#.###.#.#.##.##.###.###",
			".#...#.##.####.###.##..#.",
			"##.#.###....###.#.###.#..",
			"...##..##....###..##.#.#.",
			"#.#...#..##...####.####.#",
			".#..##.#.####.#.#.#..#..#",
			"##.#..##.####.###########",
			"........#..#.#..#...####.",
			"#######...#.###.#.#.#..##",
			"#.....#..#.##.###...#.#.#",
			"#.###.#..###.#..########.",
			"#.###.#.#.#...#..#.....#.",
			"#.###.#...........#.#...#",
			"#.....#..#..##.#.###.#...",
			"#######..#.#...#.....#.##",
		]);
	});
});

describe("QR shape", () => {
	it("hides far less of the symbol than level H restores, at every size", () => {
		for (let bytes = 1; bytes <= 382; bytes += 10) {
			const { size, clear } = qrShape(qrMatrix("a".repeat(bytes)));
			const radius = clear + 0.5;
			expect((Math.PI * radius ** 2) / size ** 2).toBeLessThan(0.08);
			// The corner squares are never touched.
			expect(size / 2 - radius).toBeGreaterThan(7);
		}
	});
});

describe("Wi-Fi popup", () => {
	async function open(
		wrapper: Awaited<ReturnType<typeof mountApp>>["wrapper"],
	) {
		await wrapper.get('[data-dock="apps"]').trigger("click");
		await settle();
		await wrapper.get('[data-apps="wifi"]').trigger("click");
		await settle();
		return wrapper.get('[role="dialog"][aria-label="Wi-Fi"]');
	}

	it("is offered only once a network is set", async () => {
		const { wrapper, core } = await mountApp();
		await wrapper.get('[data-dock="apps"]').trigger("click");
		await settle();
		expect(wrapper.find('[data-apps="wifi"]').exists()).toBe(false);
		core.wifi.set(home, "correct horse");
		await settle();
		// The button does not name the network.
		expect(wrapper.get('[data-apps="wifi"]').text()).toBe("Wi-Fi");
		expect(
			wrapper.get('[role="dialog"][aria-label="Apps"]').text(),
		).not.toContain("Edit layout");
		core.stop();
	});

	it("shows the code and name, and the password only after a tap", async () => {
		const { wrapper, core } = await mountApp();
		core.wifi.set(home, "correct horse");
		await settle();
		const dialog = await open(wrapper);
		expect(dialog.find("svg[role='img'] path").exists()).toBe(true);
		expect(dialog.get("[data-wifi-ssid]").text()).toBe("Home Guest");
		expect(document.body.innerHTML).not.toContain("correct horse");
		await dialog.get("[data-wifi-password]").trigger("click");
		expect(dialog.text()).toContain("correct horse");
		await dialog.get("[data-wifi-password]").trigger("click");
		expect(document.body.innerHTML).not.toContain("correct horse");
		core.stop();
	});

	it("hides the password again after a while", async () => {
		const { wrapper, core } = await mountApp();
		core.wifi.set(home, "correct horse");
		await settle();
		const dialog = await open(wrapper);
		vi.useFakeTimers();
		try {
			await dialog.get("[data-wifi-password]").trigger("click");
			expect(dialog.text()).toContain("correct horse");
			await vi.advanceTimersByTimeAsync(60_000);
			expect(document.body.innerHTML).not.toContain("correct horse");
		} finally {
			vi.useRealTimers();
		}
		core.stop();
	});

	it("draws the code again when the password changes, hidden", async () => {
		const { wrapper, core } = await mountApp();
		core.wifi.set(home, "correct horse");
		await settle();
		const dialog = await open(wrapper);
		const code = () => dialog.get("svg[role='img'] path").attributes("d");
		const before = code();
		await dialog.get("[data-wifi-password]").trigger("click");
		core.wifi.set(home, "battery staple");
		await settle();
		expect(code()).not.toBe(before);
		expect(document.body.innerHTML).not.toContain("battery staple");
		core.stop();
	});

	it("has no password for an open network", async () => {
		const { wrapper, core } = await mountApp();
		core.wifi.set({ ...home, security: "open" });
		await settle();
		const dialog = await open(wrapper);
		expect(dialog.find("svg[role='img'] path").exists()).toBe(true);
		expect(dialog.find("[data-wifi-password]").exists()).toBe(false);
		core.stop();
	});
});
