/**
 * Notices a connection that has gone quiet without closing, as when a server hangs: every
 * `everyMs` it pings, and a ping unanswered within `timeoutMs` counts as a dead connection.
 * Without it, a hung server looks connected and its events (a doorbell) are missed silently.
 */
export interface KeepAliveOptions {
	ping(): Promise<unknown>;
	/** Only pinged while connected; reconnecting is the connection's own business. */
	connected(): boolean;
	onDead(): void;
	everyMs?: number;
	timeoutMs?: number;
}

export const KEEPALIVE_EVERY_MS = 30_000;
export const KEEPALIVE_TIMEOUT_MS = 10_000;

/** Start pinging; returns a function that stops. */
export function keepAlive(o: KeepAliveOptions): () => void {
	let waiting = false;
	const timer = setInterval(() => {
		if (waiting || !o.connected()) return;
		waiting = true;
		let settled = false;
		const settle = () => {
			settled = true;
			waiting = false;
		};
		const late = setTimeout(() => {
			if (settled) return;
			settle();
			o.onDead();
		}, o.timeoutMs ?? KEEPALIVE_TIMEOUT_MS);
		// An error is an answer: the connection is alive enough to refuse.
		void o
			.ping()
			.catch(() => {})
			.finally(() => {
				if (settled) return;
				clearTimeout(late);
				settle();
			});
	}, o.everyMs ?? KEEPALIVE_EVERY_MS);
	(timer as { unref?: () => void }).unref?.();
	return () => clearInterval(timer);
}
