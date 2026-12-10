/**
 * Runs in a web page's main world, before the page's own scripts (web-preload.ts). It must be
 * self-contained: Electron serialises the function, so it may use nothing from this module.
 *
 * - `MediaSource.isTypeSupported` (and `ManagedMediaSource`'s) answers false for a type whose
 *   `width` and `height` have a short edge above `max`; with one of them given, that one counts.
 * - `navigator.mediaCapabilities.decodingInfo` answers unsupported for such a video config.
 *
 * Players that never ask with a size are not capped; the page then decides (ADR-010).
 */
export function capVideoFormats(max: number): void {
	const tooBig = (width: number, height: number): boolean => {
		const known = [width, height].filter((n) => Number.isFinite(n) && n > 0);
		return known.length > 0 && Math.min(...known) > max;
	};
	const dimension = (type: string, name: string): number => {
		const m = new RegExp(`(?:^|;)\\s*${name}\\s*=\\s*"?(\\d+)`, "i").exec(type);
		return m ? Number(m[1]) : NaN;
	};
	const w = window as unknown as Record<
		string,
		{ isTypeSupported?: (t: string) => boolean } | undefined
	>;
	for (const name of ["MediaSource", "ManagedMediaSource"]) {
		const ctor = w[name];
		const original = ctor?.isTypeSupported;
		if (!ctor || typeof original !== "function") continue;
		Object.defineProperty(ctor, "isTypeSupported", {
			configurable: true,
			writable: true,
			value: function isTypeSupported(type: string): boolean {
				if (
					typeof type === "string" &&
					tooBig(dimension(type, "width"), dimension(type, "height"))
				)
					return false;
				return original.call(ctor, type);
			},
		});
	}
	const caps = navigator.mediaCapabilities;
	const decodingInfo = caps?.decodingInfo;
	if (caps && typeof decodingInfo === "function")
		Object.defineProperty(caps, "decodingInfo", {
			configurable: true,
			writable: true,
			value: function (
				config: MediaDecodingConfiguration,
			): Promise<MediaCapabilitiesDecodingInfo> {
				const v = config?.video;
				if (v && tooBig(v.width, v.height))
					return Promise.resolve({
						supported: false,
						smooth: false,
						powerEfficient: false,
						keySystemAccess: null,
						configuration: config,
					});
				return decodingInfo.call(caps, config);
			},
		});
}
