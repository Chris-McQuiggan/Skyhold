/**
 * Utility-process entry for the admin server (ADR-031 decision 11). The main process sends one
 * message with a MessagePort; everything after that is the admin protocol on that port. A crash
 * here never affects the panel: the main process restarts it with backoff.
 */
import type {
	HostToServer,
	HostResponse,
	ServerToHost,
	WatchTopic,
} from "./protocol";
import { createAdminServer, type AdminServer, type HostLink } from "./server";

interface PortLike {
	postMessage(message: ServerToHost): void;
	on(event: "message", listener: (event: { data: HostToServer }) => void): void;
	start(): void;
}

const parentPort = (
	process as unknown as {
		parentPort: {
			once(
				event: "message",
				listener: (event: { data: unknown; ports: PortLike[] }) => void,
			): void;
		};
	}
).parentPort;

parentPort.once("message", (event) => {
	const port = event.ports[0];
	if (!port) process.exit(1);
	let server: AdminServer | null = null;
	let nextId = 1;
	const pending = new Map<number, (r: HostResponse) => void>();
	const watches = new Map<
		number,
		{ onUpdate: (topic: WatchTopic, data: unknown) => void; onEnd: () => void }
	>();
	const ask = (message: (id: number) => ServerToHost) =>
		new Promise<HostResponse>((resolve) => {
			const id = nextId++;
			pending.set(id, resolve);
			port.postMessage(message(id));
		});
	const link: HostLink = {
		request: (ctx, request) =>
			ask((id) => ({ type: "request", id, ctx, request })),
		watch: async (ctx, topics, onUpdate, onEnd) => {
			let watchId = 0;
			const response = await ask((id) => {
				watchId = id;
				watches.set(id, { onUpdate, onEnd });
				return { type: "watch", id, ctx, topics };
			});
			if (!response.ok) {
				watches.delete(watchId);
				return response;
			}
			return {
				stop: () => {
					if (watches.delete(watchId))
						port.postMessage({ type: "unwatch", id: watchId });
				},
			};
		},
	};
	port.on("message", ({ data }) => {
		switch (data.type) {
			case "init":
				server = createAdminServer(data.init, link);
				server
					.listen()
					.then((p) => port.postMessage({ type: "listening", port: p }))
					.catch((error: NodeJS.ErrnoException) => {
						port.postMessage({
							type: "failed",
							code: error.code ?? "error",
							message: error.message,
						});
						setTimeout(() => process.exit(1), 100);
					});
				return;
			case "response": {
				const resolve = pending.get(data.id);
				pending.delete(data.id);
				resolve?.(data.response);
				return;
			}
			case "update":
				watches.get(data.id)?.onUpdate(data.topic, data.data);
				return;
			case "end": {
				const w = watches.get(data.id);
				watches.delete(data.id);
				w?.onEnd();
				return;
			}
		}
	});
	port.start();
	process.on("SIGTERM", () => void server?.close().then(() => process.exit(0)));
});
