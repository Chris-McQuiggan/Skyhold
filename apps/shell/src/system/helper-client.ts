/**
 * Client of the skyhold-system helper (ADR-032): one connection per request, one JSON line each
 * way. The socket's file permissions are the authentication; the hub sends only the fixed
 * operations and patterned arguments the helper accepts.
 */
import { existsSync } from "node:fs";
import { connect } from "node:net";
import {
	HELPER_SOCKET,
	type HelperOp,
	type HelperReply,
} from "@skyhold/system/protocol";

export class HelperCallError extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message);
		this.name = "HelperCallError";
	}
}

export interface HelperClient {
	readonly path: string;
	call<T = unknown>(
		op: HelperOp,
		args?: Record<string, unknown>,
		timeoutMs?: number,
	): Promise<T>;
}

export function helperClient(path: string = HELPER_SOCKET): HelperClient {
	return {
		path,
		call: <T>(
			op: HelperOp,
			args?: Record<string, unknown>,
			timeoutMs = 30_000,
		) =>
			new Promise<T>((resolve, reject) => {
				const socket = connect(path);
				let buffer = "";
				const timer = setTimeout(() => {
					socket.destroy();
					reject(
						new HelperCallError("timeout", "The system helper did not answer"),
					);
				}, timeoutMs);
				socket.setEncoding("utf8");
				socket.on("connect", () =>
					socket.write(
						`${JSON.stringify({ op, ...(args ? { args } : {}) })}\n`,
					),
				);
				socket.on("data", (chunk: string) => {
					buffer += chunk;
					const nl = buffer.indexOf("\n");
					if (nl < 0) return;
					clearTimeout(timer);
					socket.end();
					let reply: HelperReply;
					try {
						reply = JSON.parse(buffer.slice(0, nl)) as HelperReply;
					} catch {
						return reject(
							new HelperCallError(
								"bad-reply",
								"The system helper answered nonsense",
							),
						);
					}
					if (reply.ok) resolve(reply.result as T);
					else reject(new HelperCallError(reply.code, reply.message));
				});
				socket.on("error", () => {
					clearTimeout(timer);
					reject(
						new HelperCallError(
							"unavailable",
							"The system helper is not running",
						),
					);
				});
			}),
	};
}

/** The helper, when its socket exists (an appliance installed with the helper). */
export function findHelper(path: string = HELPER_SOCKET): HelperClient | null {
	return existsSync(path) ? helperClient(path) : null;
}
