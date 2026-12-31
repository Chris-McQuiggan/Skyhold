/**
 * Client of the skyhold-system helper (ADR-032): one connection per request, one JSON line each
 * way. The socket's file permissions are the authentication; the hub sends only the fixed
 * operations and patterned arguments the helper accepts.
 */
import type { HealthMessage } from "@skyhold/core";
import { api } from "../admin/errors";
import { existsSync } from "node:fs";
import { connect } from "node:net";
import {
	HELPER_SOCKET,
	type HelperOp,
	type HelperReply,
} from "@skyhold/system/protocol";

export class HelperCallError extends Error {
	/** The refusal in the reader's language (ADR-043), from its code; the message is English. */
	readonly says?: HealthMessage;
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message);
		this.name = "HelperCallError";
		this.says = helperSays(code, message);
	}
}

/**
 * The helper's refusals by code (it answers in English only). Detail that only its message has
 * (apt's output, versions) is taken from there and shown as written.
 */
function helperSays(code: string, english: string): HealthMessage | undefined {
	const known = new Set([
		"timeout",
		"bad-reply",
		"unavailable",
		"not-downloaded",
		"invalid-release",
		"no-key",
		"verify-signature",
		"verify-missing",
		"verify-hash",
		"journal-failed",
		"no-previous",
		"too-large",
		"packages-failed",
		"user-failed",
		"fetch-failed",
		"start-failed",
		"not-installed",
		"no-satellite-key",
		"busy",
	]);
	if (known.has(code)) return api(`helper.${code}`);
	if (code === "install-failed")
		return api("helper.install-failed", {
			detail: english.replace(/^apt-get failed: /, ""),
		});
	const newer = /^Version (\S+) is not newer than (\S+)$/.exec(english);
	if (code === "not-newer" && newer)
		return api("helper.not-newer", { version: newer[1]!, current: newer[2]! });
	return undefined;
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
