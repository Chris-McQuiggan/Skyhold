import { describe, expect, it } from "vitest";
import {
	audioProcessingOf,
	DEFAULT_AUDIO_PROCESSING,
	PANEL_SETTINGS_PATCH_SCHEMA,
	SETTINGS_PATCH_SCHEMA,
	SettingsService,
} from "../src";
import { EventBus } from "../src/events";
import { validate } from "../src/schema";
import { StateTree } from "../src/state";

describe("audio processing settings", () => {
	it("keeps saved values in range, each field falling back on its own", () => {
		expect(audioProcessingOf(undefined)).toEqual(DEFAULT_AUDIO_PROCESSING);
		expect(
			audioProcessingOf({
				gainDb: 40,
				castMaxVolume: 50.5,
				limiter: { enabled: false, thresholdDb: -6, ratio: "x" },
			}),
		).toEqual({
			castMaxVolume: 80,
			gainDb: DEFAULT_AUDIO_PROCESSING.gainDb,
			limiter: {
				...DEFAULT_AUDIO_PROCESSING.limiter,
				enabled: false,
				thresholdDb: -6,
			},
		});
	});

	it("restores a saved value safely, and defaults on a hub that has none", () => {
		const settings = new SettingsService(new StateTree(), new EventBus());
		settings.restore({});
		expect(settings.get().audioProcessing).toEqual(DEFAULT_AUDIO_PROCESSING);
		settings.restore({
			audioProcessing: { gainDb: 6, limiter: { thresholdDb: 5 } },
		} as never);
		expect(settings.get().audioProcessing.gainDb).toBe(6);
		expect(settings.get().audioProcessing.limiter.thresholdDb).toBe(-3);
	});

	it("is changed from the admin remote only, within its limits", () => {
		const ok = { audioProcessing: DEFAULT_AUDIO_PROCESSING };
		expect(validate(SETTINGS_PATCH_SCHEMA, ok).ok).toBe(true);
		expect(validate(PANEL_SETTINGS_PATCH_SCHEMA, ok).ok).toBe(false);
		expect(
			validate(SETTINGS_PATCH_SCHEMA, {
				audioProcessing: { ...DEFAULT_AUDIO_PROCESSING, gainDb: 30 },
			}).ok,
		).toBe(false);
	});
});
