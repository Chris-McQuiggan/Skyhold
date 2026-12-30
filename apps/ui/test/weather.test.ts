import { mount as mountComponent } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick, ref } from "vue";
import { CLIENT } from "../src/bridge/useCore";
import { createAppI18n } from "../src/i18n";
import { WIDGET_CONTEXT } from "../src/widgets/context";
import WeatherWidget from "../src/widgets/WeatherWidget.vue";

const HOUR = 3_600_000;

function mountWeather(
	hourCount: number,
	daily: unknown[] = [],
	options = ref<Record<string, string | boolean>>({ defaultPage: "now" }),
	stale = false,
	range: { high?: number; low?: number } = { high: 11, low: 7 },
) {
	const entry = (data: unknown) => ({
		provider: "test",
		stale,
		updatedAt: Date.now() - (stale ? 2 * 60_000 : 0),
		data,
	});
	const state: Record<string, unknown> = {
		"plugins.capabilities.weather.current": entry({
			condition: "rain",
			temperature: 11,
			...range,
		}),
		"plugins.capabilities.weather.forecast": entry({
			hourly: Array.from({ length: hourCount }, (_, i) => ({
				// Starts an hour ago, so the first entry has passed.
				time: new Date(Date.now() + (i - 1) * HOUR).toISOString(),
				condition: "cloudy",
				temperature: i,
			})),
			daily,
		}),
	};
	const client = {
		subscribe: (path: string, listener: (value: unknown) => void) => {
			listener(state[path]);
			return () => {};
		},
	};
	return mountComponent(WeatherWidget, {
		global: {
			plugins: [createAppI18n()],
			provide: {
				[CLIENT as symbol]: client,
				[WIDGET_CONTEXT as symbol]: {
					instance: ref({ id: "w" }),
					options,
				},
			},
		},
	});
}

describe("weather widget", () => {
	it("offers up to twelve coming hours for the width to choose from", () => {
		expect(mountWeather(24).findAll(".weather__hour")).toHaveLength(12);
	});

	it("says how old stale weather is below the page, so the page keeps its room", () => {
		const fresh = mountWeather(4);
		expect(fresh.find("[data-weather-age]").exists()).toBe(false);
		const w = mountWeather(4, [], undefined, true);
		const age = w.get("[data-weather-age]");
		expect(age.text()).toContain("2 minutes ago");
		expect(
			w.get('[data-weather-page="now"]').find(".weather__age").exists(),
		).toBe(false);
		expect(age.element.closest(".weather__nav")).not.toBeNull();
	});

	it("leaves the hours out without a forecast, keeping current conditions", () => {
		const wrapper = mountWeather(0);
		expect(wrapper.find(".weather__hours").exists()).toBe(false);
		expect(wrapper.get(".weather__summary").text()).toContain("11°");
	});

	describe("the next days", () => {
		afterEach(() => vi.useRealTimers());

		/** Yesterday first, as a provider's forecast may still hold it. */
		const daily = (count = 7) =>
			Array.from({ length: count }, (_, i) => ({
				time: new Date(Date.now() + (i - 1) * 24 * HOUR).toISOString(),
				condition: "rain",
				temperature: 20 + i,
				low: 5,
				precipitationProbability: 40,
			}));
		const shown = (w: ReturnType<typeof mountWeather>) =>
			w
				.findAll("[data-weather-page]")
				.find((p) => p.attributes("aria-hidden") === undefined)!
				.attributes("data-weather-page");
		const swipe = async (w: ReturnType<typeof mountWeather>, dx: number) => {
			const el = w.get(".weather__viewport");
			const at = (clientX: number) => ({
				clientX,
				clientY: 100,
				pointerId: 1,
				isPrimary: true,
				button: 0,
			});
			await el.trigger("pointerdown", at(200));
			await el.trigger("pointermove", at(200 + dx));
			await el.trigger("pointerup", at(200 + dx));
		};

		it("offers every coming day from today, whatever the provider starts with", () => {
			const page = mountWeather(4, daily(11)).get('[data-weather-page="days"]');
			const days = page.findAll(".weather__day");
			expect(days).toHaveLength(10);
			expect(days[0]!.text()).toContain("Today");
			expect(days[0]!.text()).toContain("21°");
			expect(days[0]!.text()).toContain("40%");
		});

		it("takes today's high and low from today, or says none", () => {
			const day = (by: number, temperature: number) => ({
				time: Temporal.Now.plainDateISO().add({ days: by }).toString(),
				condition: "rain",
				temperature,
				low: temperature - 6,
			});
			const said = (days: unknown[], range = {}) => {
				const w = mountWeather(4, days, undefined, false, range);
				return w.find(".weather__range").exists()
					? w.get(".weather__range").text()
					: null;
			};
			expect(said([day(-1, 20), day(0, 21), day(1, 22)])).toBe(
				"High 21° · Low 15°",
			);
			expect(said([day(1, 22)])).toBeNull();
			expect(said([{ ...day(0, 21), low: undefined }])).toBeNull();
			expect(said([day(0, 21)], { high: 11, low: 7 })).toBe(
				"High 11° · Low 7°",
			);
		});

		it("has no second page or dots without days to show", () => {
			const w = mountWeather(4, [
				{ time: "not a date", condition: "rain", temperature: 1 },
			]);
			expect(w.find('[data-weather-page="days"]').exists()).toBe(false);
			expect(w.find("[data-weather-flip]").exists()).toBe(false);
		});

		it("goes round with a swipe either way", async () => {
			for (const dx of [-150, 150]) {
				const w = mountWeather(4, daily());
				const seen = [];
				for (let i = 0; i < 4; i++) {
					await swipe(w, dx);
					seen.push(shown(w));
				}
				expect(seen).toEqual(["days", "now", "days", "now"]);
			}
		});

		it("starts on the chosen default page and goes back to it", async () => {
			vi.useFakeTimers({ now: Date.now() });
			const w = mountWeather(4, daily(), ref({ defaultPage: "days" }));
			expect(shown(w)).toBe("days");
			await swipe(w, 150);
			expect(shown(w)).toBe("now");
			await vi.advanceTimersByTimeAsync(3 * 60_000 + 1);
			expect(shown(w)).toBe("days");
			await vi.advanceTimersByTimeAsync(10 * 60_000);
			expect(shown(w)).toBe("days");
			w.unmount();
		});

		it("shows a newly chosen default page at once", async () => {
			const options = ref<Record<string, string | boolean>>({
				defaultPage: "now",
			});
			const w = mountWeather(4, daily(), options);
			options.value = { defaultPage: "days" };
			await nextTick();
			expect(shown(w)).toBe("days");
		});

		it.each([true, false])(
			"with turning set to %s, turns or not",
			async (on) => {
				const options = ref({ defaultPage: "days", turnPages: on });
				const w = mountWeather(4, daily(), options);
				expect(w.find("[data-weather-flip]").exists()).toBe(on);
				await swipe(w, -150);
				expect(shown(w)).toBe(on ? "now" : "days");
			},
		);

		it("goes back to the default page when turning is switched off", async () => {
			const options = ref({ defaultPage: "now", turnPages: true });
			const w = mountWeather(4, daily(), options);
			await swipe(w, -150);
			expect(shown(w)).toBe("days");
			options.value = { defaultPage: "now", turnPages: false };
			await nextTick();
			expect(shown(w)).toBe("now");
		});

		it("shows the weather now without days, whatever the default", () => {
			const w = mountWeather(4, [], ref({ defaultPage: "days" }));
			expect(shown(w)).toBe("now");
		});

		it("turns with the dots", async () => {
			const w = mountWeather(4, daily());
			await w.get("[data-weather-flip]").trigger("click");
			expect(shown(w)).toBe("days");
			await w.get("[data-weather-flip]").trigger("click");
			expect(shown(w)).toBe("now");
		});

		it("goes back after three minutes untouched, counted from the last touch", async () => {
			vi.useFakeTimers({ now: Date.now() });
			const w = mountWeather(4, daily());
			await swipe(w, -150);
			await vi.advanceTimersByTimeAsync(2 * 60_000);
			await w.get(".weather__viewport").trigger("pointerdown");
			await vi.advanceTimersByTimeAsync(2 * 60_000);
			expect(shown(w)).toBe("days");
			await vi.advanceTimersByTimeAsync(61_000);
			expect(shown(w)).toBe("now");
			w.unmount();
		});
	});
});
