/**
 * The helper's socket server (ADR-032): line-delimited JSON, one request at a time per
 * connection, at most 4 KB per request. Exits when idle, so systemd's socket activation starts it
 * again on the next connection.
 */
import { createServer, type Server, type Socket } from "node:net";
import { MAX_REQUEST_BYTES, type HelperReply } from "./protocol";

export function createHelperServer(
	handle: (request: unknown) => Promise<HelperReply>,
	options: {
		idleMs?: number;
		onIdle?: () => void;
		/** While true, idling does not end the helper (an open kiosk trial). */
		keepAlive?: () => boolean;
	} = {},
): Server {
	let active = 0;
	let idleTimer: ReturnType<typeof setTimeout> | null = null;
	const armIdle = () => {
		if (!options.onIdle || !options.idleMs) return;
		if (idleTimer) clearTimeout(idleTimer);
		idleTimer = setTimeout(() => {
			if (options.keepAlive?.()) armIdle();
			else if (active === 0) options.onIdle!();
		}, options.idleMs);
	};
	const server = createServer((socket: Socket) => {
		active++;
		if (idleTimer) clearTimeout(idleTimer);
		let buffer = "";
		let busy = false;
		const reply = (r: HelperReply) => socket.write(`${JSON.stringify(r)}\n`);
		socket.setEncoding("utf8");
		socket.setTimeout(30 * 60_000, () => socket.destroy());
		socket.on("data", async (chunk: string) => {
			buffer += chunk;
			if (
				Buffer.byteLength(buffer) > MAX_REQUEST_BYTES &&
				!buffer.includes("\n")
			) {
				reply({
					ok: false,
					code: "too-large",
					message: "The request is too large",
				});
				socket.destroy();
				return;
			}
			while (!busy) {
				const nl = buffer.indexOf("\n");
				if (nl < 0) return;
				const line = buffer.slice(0, nl);
				buffer = buffer.slice(nl + 1);
				if (Buffer.byteLength(line) > MAX_REQUEST_BYTES) {
					reply({
						ok: false,
						code: "too-large",
						message: "The request is too large",
					});
					continue;
				}
				let request: unknown;
				try {
					request = JSON.parse(line);
				} catch {
					reply({ ok: false, code: "bad-request", message: "Not JSON" });
					continue;
				}
				busy = true;
				const r = await handle(request);
				busy = false;
				if (!socket.destroyed) reply(r);
			}
		});
		socket.on("close", () => {
			active--;
			armIdle();
		});
		socket.on("error", () => socket.destroy());
	});
	armIdle();
	return server;
}
