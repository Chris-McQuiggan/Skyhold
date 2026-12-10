/**
 * `dev-stub` platform adapter (design 7.2): for development desktops. Records requests and
 * succeeds without touching the system, so the display chain reports the platform path.
 */
import type { AudioSink, PlatformAdapter } from "@skyhold/core";

export interface DevStubState {
	power: boolean;
	brightness: number;
	volume: number;
	defaultSink: string;
	calibration: { matrix: number[]; outputId: string } | null;
	calls: string[];
}

export function createDevStub(
	onCall: (call: string) => void = () => {},
): PlatformAdapter & { state: DevStubState } {
	const state: DevStubState = {
		power: true,
		brightness: 100,
		volume: 50,
		defaultSink: "display",
		calibration: null,
		calls: [],
	};
	const record = (call: string) => {
		state.calls.push(call);
		onCall(call);
	};
	const sinks = (): AudioSink[] => [
		{
			id: "display",
			name: "Display speakers",
			isDefault: state.defaultSink === "display",
		},
		{
			id: "headphones",
			name: "Headphones",
			isDefault: state.defaultSink === "headphones",
		},
	];
	return {
		name: "dev-stub",
		state,
		display: {
			async setPower(on) {
				record(`display.setPower(${on})`);
				state.power = on;
			},
			async setBrightness(pct) {
				if (!(pct >= 0 && pct <= 100))
					throw new RangeError("Brightness must be 0-100");
				record(`display.setBrightness(${pct})`);
				state.brightness = pct;
			},
		},
		audio: {
			async listSinks() {
				return sinks();
			},
			async setDefault(id) {
				if (!sinks().some((s) => s.id === id))
					throw new Error(`Unknown sink ${id}`);
				record(`audio.setDefault(${id})`);
				state.defaultSink = id;
			},
			async clearDefault() {
				record("audio.clearDefault()");
				state.defaultSink = "display";
			},
			async getVolume() {
				return state.volume;
			},
			async setVolume(pct) {
				record(`audio.setVolume(${pct})`);
				state.volume = pct;
			},
		},
		touch: {
			async applyCalibration(matrix, outputId) {
				if (matrix.length !== 6 && matrix.length !== 9)
					throw new Error("Calibration matrix must have 6 or 9 values");
				record(`touch.applyCalibration(${outputId})`);
				state.calibration = { matrix: [...matrix], outputId };
			},
		},
		system: {
			async reboot() {
				record("system.reboot()");
			},
			async checkUpdates() {
				return { available: false };
			},
		},
	};
}
