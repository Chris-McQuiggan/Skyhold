/**
 * Connects the renderer to the core.
 *
 * - In the Electron shell, the preload hands the window a MessagePort whose other end the main
 *   process serves as a "ui" bridge session (design 3.3).
 * - In a plain browser (`pnpm dev:ui`, component tests) there is no shell, so a development
 *   harness runs the headless core in-page and connects to it through the same bridge
 *   protocol. The renderer code is identical in both cases and holds no authoritative state.
 */

import { BridgeClient, type BridgePort } from "@skyhold/core";

const PORT_MESSAGE = "skyhold:port";

function messagePortBridge(port: MessagePort): BridgePort {
	return {
		post: (message) => port.postMessage(message),
		onMessage: (listener) => {
			port.onmessage = (event) => listener(event.data);
		},
		close: () => port.close(),
	};
}

function waitForShellPort(timeoutMs = 5000): Promise<MessagePort> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(
			() => reject(new Error("The shell did not provide a bridge port")),
			timeoutMs,
		);
		window.addEventListener("message", function onMessage(event: MessageEvent) {
			if (
				event.source !== window ||
				event.data !== PORT_MESSAGE ||
				!event.ports[0]
			)
				return;
			window.removeEventListener("message", onMessage);
			clearTimeout(timer);
			resolve(event.ports[0]);
		});
		// Ask only once listening, so the port cannot arrive before the page is ready for it.
		window.postMessage("skyhold:connect", "*");
	});
}

export interface Connection {
	client: BridgeClient;
	mode: "shell" | "in-page";
}

export async function connect(): Promise<Connection> {
	if (window.skyhold?.shell) {
		const port = await waitForShellPort();
		const client = new BridgeClient(messagePortBridge(port));
		port.start();
		return { client, mode: "shell" };
	}
	const { createInPageCore } = await import("./in-page");
	return { client: createInPageCore(), mode: "in-page" };
}
