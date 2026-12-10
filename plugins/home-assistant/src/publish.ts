/**
 * Every entity change anywhere in Home Assistant runs the plugin's entity handler, thousands of
 * times while Home Assistant restarts. What the handler derives (weather, presence, travel,
 * transit) is sent to the core only when it changed, or again once it is `repeatMs` old so the
 * age the panel shows stays true. A top-level `updatedAt` is not a change.
 */

/** Unchanged derived data is sent again after this long. */
export const REPEAT_MS = 60_000;

export function changedPublisher(
	publish: (capability: string, data: object) => void,
	now: () => number = Date.now,
	repeatMs = REPEAT_MS,
): (capability: string, data: object) => void {
	const sent = new Map<string, { json: string; at: number }>();
	return (capability, data) => {
		const { updatedAt: _age, ...rest } = data as { updatedAt?: unknown };
		const json = JSON.stringify(rest);
		const at = now();
		const last = sent.get(capability);
		if (last && last.json === json && at - last.at < repeatMs) return;
		sent.set(capability, { json, at });
		publish(capability, data);
	};
}
