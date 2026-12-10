/**
 * Platform adapter interface (design 7.2). Implementations live in the shell: `dev-stub` for
 * development desktops and `linux-kiosk`, which talks to the skyhold-system helper. The core
 * only sees this interface.
 */

export interface AudioSink {
	id: string;
	name: string;
	isDefault: boolean;
}

export interface UpdateInfo {
	available: boolean;
	version?: string;
}

export interface PlatformAdapter {
	readonly name: string;
	display: {
		setPower(on: boolean): Promise<void>;
		setBrightness(pct: number): Promise<void>;
	};
	audio: {
		listSinks(): Promise<AudioSink[]>;
		setDefault(id: string): Promise<void>;
		/** Forget the default that was set, so the platform chooses again. */
		clearDefault?(): Promise<void>;
		getVolume(): Promise<number>;
		setVolume(pct: number): Promise<void>;
	};
	touch: {
		applyCalibration(matrix: number[], outputId: string): Promise<void>;
	};
	system: {
		reboot(): Promise<void>;
		checkUpdates(): Promise<UpdateInfo>;
	};
}

/** An adapter that can do nothing: every display request falls through to software dimming. */
export const nullPlatform: PlatformAdapter = {
	name: "none",
	display: {
		setPower: () => Promise.reject(new Error("unsupported")),
		setBrightness: () => Promise.reject(new Error("unsupported")),
	},
	audio: {
		listSinks: () => Promise.resolve([]),
		setDefault: () => Promise.reject(new Error("unsupported")),
		setVolume: () => Promise.reject(new Error("unsupported")),
		getVolume: () => Promise.reject(new Error("unsupported")),
	},
	touch: { applyCalibration: () => Promise.reject(new Error("unsupported")) },
	system: {
		reboot: () => Promise.reject(new Error("unsupported")),
		checkUpdates: () => Promise.resolve({ available: false }),
	},
};
