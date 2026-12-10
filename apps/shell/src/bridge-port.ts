import type { BridgePort } from "@skyhold/core";

/** The subset of Electron's MessagePortMain the bridge needs (kept structural for tests). */
export interface MainPortLike {
	postMessage(message: unknown): void;
	on(event: "message", listener: (event: { data: unknown }) => void): void;
	on(event: "close", listener: () => void): void;
	start(): void;
	close(): void;
}

/** Adapts a main-process MessagePort to the core's BridgePort. */
export function toBridgePort(
	port: MainPortLike,
	onClose: () => void,
): BridgePort {
	port.on("close", onClose);
	return {
		post: (message) => port.postMessage(message),
		onMessage: (listener) => {
			port.on("message", (event) => listener(event.data));
			port.start();
		},
		close: () => port.close(),
	};
}
