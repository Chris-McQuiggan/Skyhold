import { describe, expect, it } from "vitest";
import {
	activeSpecialTheme,
	createCore,
	easterSunday,
	yearlyWindow,
	type YearlySpecialTheme,
	FALLBACK_TIME_ZONE,
	localTimeZone,
	PANEL_SETTINGS_PATCH_SCHEMA,
	SPECIAL_THEMES,
	type SpecialTheme,
	SETTINGS_PATCH_SCHEMA,
} from "../src";
import { ui } from "./helpers";

describe("localTimeZone", () => {
	it("uses the host's configured zone", () => {
		expect(localTimeZone(FALLBACK_TIME_ZONE, () => "America/New_York")).toBe(
			"America/New_York",
		);
		expect(localTimeZone(FALLBACK_TIME_ZONE, () => "Australia/Sydney")).toBe(
			"Australia/Sydney",
		);
	});

	it("falls back to Europe/London when the host reports no zone", () => {
		expect(FALLBACK_TIME_ZONE).toBe("Europe/London");
		expect(localTimeZone(FALLBACK_TIME_ZONE, () => undefined)).toBe(
			"Europe/London",
		);
		expect(localTimeZone(FALLBACK_TIME_ZONE, () => "")).toBe("Europe/London");
	});

	it("treats an unconfigured host's UTC or unknown zone as none", () => {
		for (const zone of ["UTC", "Etc/UTC", "Etc/Unknown", "GMT", "Etc/GMT"])
			expect(localTimeZone(FALLBACK_TIME_ZONE, () => zone)).toBe(
				"Europe/London",
			);
	});

	it("falls back when the reported zone is not one the runtime knows", () => {
		expect(localTimeZone(FALLBACK_TIME_ZONE, () => "Mars/Olympus_Mons")).toBe(
			"Europe/London",
		);
	});

	it("reads the host's zone by default", () => {
		const host = new Intl.DateTimeFormat().resolvedOptions().timeZone;
		const expected =
			!host || /^(Etc\/)?(UTC|UCT|GMT|Universal|Zulu|Unknown)$/.test(host)
				? "Europe/London"
				: host;
		expect(localTimeZone()).toBe(expected);
	});

	it("honours another fallback", () => {
		expect(localTimeZone("Europe/Berlin", () => undefined)).toBe(
			"Europe/Berlin",
		);
	});
});

/** The look showing for a one-off special theme alone. */
const showing = (s: SpecialTheme | null, today: string) =>
	activeSpecialTheme({ specialTheme: s }, today)?.theme ?? null;

describe("special theme", () => {
	const christmas = (from?: string, to?: string): SpecialTheme => ({
		theme: "christmas",
		...(from ? { from } : {}),
		...(to ? { to } : {}),
	});

	it("shows on the first and last day and between, and not outside", () => {
		const s = christmas("2026-12-01", "2027-01-01");
		expect(showing(s, "2026-11-30")).toBeNull();
		expect(showing(s, "2026-12-01")).toBe("christmas");
		expect(showing(s, "2026-12-25")).toBe("christmas");
		expect(showing(s, "2027-01-01")).toBe("christmas");
		expect(showing(s, "2027-01-02")).toBeNull();
	});

	it("starts now without a first day, and stays on without a last day", () => {
		expect(showing(christmas(), "2026-06-01")).toBe("christmas");
		expect(showing(christmas(undefined, "2026-12-31"), "2026-06-01")).toBe(
			"christmas",
		);
		expect(showing(christmas("2026-12-01"), "2030-01-01")).toBe("christmas");
		expect(showing(null, "2026-12-25")).toBeNull();
	});

	it("is set only by the admin remote, and refuses a range that ends before it starts", async () => {
		const core = createCore({ logSink: () => {} });
		core.start();
		expect(
			(
				await core.invoke(
					"settings.update",
					{ specialTheme: christmas("2026-12-01") },
					ui,
				)
			).status,
		).not.toBe("ok");
		expect(core.settings.get().specialTheme).toBeNull();
		expect(() =>
			core.settings.update({
				specialTheme: christmas("2026-12-02", "2026-12-01"),
			}),
		).toThrow(/ends before it starts/);
		core.settings.update({
			specialTheme: christmas("2026-12-01", "2027-01-01"),
		});
		expect(core.settings.get().specialTheme).toEqual(
			christmas("2026-12-01", "2027-01-01"),
		);
		expect(SETTINGS_PATCH_SCHEMA.properties).toHaveProperty("specialTheme");
		expect(PANEL_SETTINGS_PATCH_SCHEMA.properties).not.toHaveProperty(
			"specialTheme",
		);
		core.stop();
	});

	it("restores only a known look and well-formed dates", () => {
		const core = createCore({ logSink: () => {} });
		core.settings.restore({
			specialTheme: { theme: "christmas", from: "2026-12-01", to: "soon" },
		} as never);
		expect(core.settings.get().specialTheme).toEqual(christmas("2026-12-01"));
		core.settings.restore({
			specialTheme: { theme: "winter", decorations: false },
		});
		expect(core.settings.get().specialTheme).toEqual({
			theme: "winter",
			decorations: false,
		});
		core.settings.restore({
			specialTheme: { theme: "winter", override: true },
		});
		expect(core.settings.get().specialTheme).toEqual({
			theme: "winter",
			override: true,
		});
		core.settings.restore({
			specialTheme: { theme: "winter", decorations: "no" },
		} as never);
		expect(core.settings.get().specialTheme).toEqual({ theme: "winter" });
		core.settings.restore({ specialTheme: { theme: "spooky" } } as never);
		expect(core.settings.get().specialTheme).toBeNull();
		core.settings.restore({});
		expect(core.settings.get().specialTheme).toBeNull();
	});
});

describe("yearly special themes", () => {
	const yearly = (
		theme: YearlySpecialTheme["theme"],
		on: string,
		before: number,
		after: number,
	): YearlySpecialTheme => ({ theme, on, before, after });
	const christmas = yearly("christmas", "christmas", 24, 6);
	const easter = yearly("easter", "easter", 7, 7);
	const winter = yearly("winter", "12-01", 0, 89);
	const on = (rules: YearlySpecialTheme[], today: string, once = null) =>
		activeSpecialTheme({ specialTheme: once, specialThemeYearly: rules }, today)
			?.theme ?? null;

	it("works out Western Easter Sunday", () => {
		expect(
			[2024, 2025, 2026, 2027, 2038, 2285].map((y) =>
				easterSunday(y).toString(),
			),
		).toEqual([
			"2024-03-31",
			"2025-04-20",
			"2026-04-05",
			"2027-03-28",
			"2038-04-25",
			"2285-03-22",
		]);
	});

	it("shows from so many days before an occasion to so many after, every year", () => {
		expect(on([christmas], "2026-11-30")).toBeNull();
		expect(on([christmas], "2026-12-01")).toBe("christmas");
		expect(on([christmas], "2026-12-31")).toBe("christmas");
		expect(on([christmas], "2027-01-01")).toBeNull();
		expect(on([christmas], "2031-12-10")).toBe("christmas");
		// Easter moves: Sunday 5 April 2026, Sunday 28 March 2027.
		expect(on([easter], "2026-03-28")).toBeNull();
		expect(on([easter], "2026-03-29")).toBe("easter");
		expect(on([easter], "2026-04-12")).toBe("easter");
		expect(on([easter], "2026-04-13")).toBeNull();
		expect(on([easter], "2027-03-21")).toBe("easter");
	});

	it("carries over the new year, and says when it next shows", () => {
		const newYear = yearly("space", "01-01", 3, 3);
		expect(on([newYear], "2026-12-29")).toBe("space");
		expect(on([newYear], "2027-01-04")).toBe("space");
		expect(yearlyWindow(newYear, "2027-01-02")).toEqual({
			from: "2026-12-29",
			to: "2027-01-04",
		});
		expect(yearlyWindow(newYear, "2027-01-05")).toEqual({
			from: "2027-12-29",
			to: "2028-01-04",
		});
		expect(yearlyWindow(easter, "2026-06-01")).toEqual({
			from: "2027-03-21",
			to: "2027-04-04",
		});
		// 29 February falls back to the 28th in other years.
		expect(
			yearlyWindow(yearly("fantasy", "02-29", 0, 0), "2027-01-01"),
		).toEqual({ from: "2027-02-28", to: "2027-02-28" });
	});

	it("lets the shorter one win where two are on, and a one-off win only when it overrides", () => {
		expect(on([winter, christmas], "2026-12-03")).toBe("christmas");
		expect(on([christmas, winter], "2026-12-03")).toBe("christmas");
		expect(on([winter, christmas], "2027-01-10")).toBe("winter");
		// Without override, a one-off gives way to a yearly theme that is on, and fills the rest.
		const cyber = { theme: "cyberpunk" } as never;
		expect(on([christmas], "2026-12-03", cyber)).toBe("christmas");
		expect(on([christmas], "2027-02-03", cyber)).toBe("cyberpunk");
		const over = { theme: "cyberpunk", override: true } as never;
		expect(on([christmas], "2026-12-03", over)).toBe("cyberpunk");
		expect(
			activeSpecialTheme(
				{
					specialTheme: null,
					specialThemeYearly: [{ ...christmas, decorations: false }],
				},
				"2026-12-03",
			),
		).toEqual({ theme: "christmas", decorations: false, yearlyIndex: 0 });
	});

	it("is set only by the admin remote, and restores only well-formed ones", async () => {
		const core = createCore({ logSink: () => {} });
		core.start();
		expect(
			(
				await core.invoke(
					"settings.update",
					{ specialThemeYearly: [christmas] },
					ui,
				)
			).status,
		).not.toBe("ok");
		expect(PANEL_SETTINGS_PATCH_SCHEMA.properties).not.toHaveProperty(
			"specialThemeYearly",
		);
		expect(core.settings.get().specialThemeYearly).toEqual([]);
		core.settings.restore({
			specialThemeYearly: [
				christmas,
				{ ...easter, decorations: false },
				yearly("spooky" as never, "10-31", 7, 0),
				yearly("winter", "13-01", 0, 10),
				yearly("winter", "12-01", 0, 400),
				"christmas",
			],
		} as never);
		expect(core.settings.get().specialThemeYearly).toEqual([
			christmas,
			{ ...easter, decorations: false },
		]);
		core.stop();
	});
});

describe("special themes", () => {
	it("takes every look the core offers, and no other", () => {
		const core = createCore({ logSink: () => {} });
		for (const theme of SPECIAL_THEMES) {
			core.settings.update({ specialTheme: { theme } });
			expect(showing(core.settings.get().specialTheme, "2026-12-07")).toBe(
				theme,
			);
		}
		expect(SPECIAL_THEMES).toEqual([
			"christmas",
			"winter",
			"easter",
			"spring",
			"summer",
			"autumn",
			"space",
			"fantasy",
			"medieval",
			"steampunk",
			"cyberpunk",
		]);
		core.settings.restore({ specialTheme: { theme: "halloween" } } as never);
		expect(core.settings.get().specialTheme).toBeNull();
	});
});
