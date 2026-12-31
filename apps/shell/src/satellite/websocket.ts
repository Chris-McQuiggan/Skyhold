/**
 * A WebSocket client over a Unix socket, for the voice satellite's interface (ADR-048): text messages
 * only, which is all that it has. Node's own client cannot connect to a Unix socket.
 */
import { createHash, randomBytes } from "node:crypto";
import { request } from "node:http";
import type { Socket } from "node:net";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
/** Longer than anything it says. */
const MAX_BYTES = 1024 * 1024;

const TEXT = 1;
const CLOSE = 8;
const PING = 9;
const PONG = 10;

/** A frame from a client, which is always masked. */
export function frame(opcode: number, payload: Buffer): Buffer {
	const long = payload.length > 125;
	if (payload.length > 0xffff) throw new RangeError("The message is too long");
	const head = Buffer.from([
		0x80 | opcode,
		0x80 | (long ? 126 : payload.length),
		...(long ? [payload.length >> 8, payload.length & 0xff] : []),
	]);
	const mask = randomBytes(4);
	const body = Buffer.from(payload);
	for (let i = 0; i < body.length; i++) body[i]! ^= mask[i % 4]!;
	return Buffer.concat([head, mask, body]);
}

export interface Frame {
	last: boolean;
	opcode: number;
	payload: Buffer;
}

/** Takes what arrives, in any pieces, and gives the frames in it. */
export function frameReader(): (chunk: Buffer) => Frame[] {
	let rest = Buffer.alloc(0);
	return (chunk) => {
		rest = Buffer.concat([rest, chunk]);
		const frames: Frame[] = [];
		for (;;) {
			if (rest.length < 2) return frames;
			// A server never masks, and nothing extended was agreed on.
			if (rest[1]! & 0x80 || rest[0]! & 0x70)
				throw new Error("Not a frame of a server");
			let length = rest[1]! & 0x7f;
			let at = 2;
			if (length === 126) {
				if (rest.length < 4) return frames;
				length = rest.readUInt16BE(2);
				at = 4;
			} else if (length === 127) {
				if (rest.length < 10) return frames;
				const long = rest.readBigUInt64BE(2);
				length = long > BigInt(MAX_BYTES) ? MAX_BYTES + 1 : Number(long);
				at = 10;
			}
			if (length > MAX_BYTES) throw new Error("The message is too long");
			if (rest.length < at + length) return frames;
			frames.push({
				last: (rest[0]! & 0x80) !== 0,
				opcode: rest[0]! & 0x0f,
				payload: rest.subarray(at, at + length),
			});
			rest = rest.subarray(at + length);
		}
	};
}

export interface TextSocket {
	send(text: string): void;
	close(): void;
}

/** Connect; `onClose` is called once, also when it could not connect. */
export function connectText(
	options: { socketPath: string; path: string; timeoutMs?: number },
	on: { open(): void; text(text: string): void; close(why?: Error): void },
): TextSocket {
	let socket: Socket | null = null;
	let over = false;
	const end = (why?: Error) => {
		if (over) return;
		over = true;
		socket?.destroy();
		req.destroy();
		on.close(why);
	};
	const key = randomBytes(16).toString("base64");
	const req = request({
		socketPath: options.socketPath,
		path: options.path,
		headers: {
			Host: "localhost",
			Connection: "Upgrade",
			Upgrade: "websocket",
			"Sec-WebSocket-Key": key,
			"Sec-WebSocket-Version": "13",
		},
		timeout: options.timeoutMs ?? 5_000,
	});
	req.on("timeout", () => end(new Error("No answer")));
	req.on("error", (error) => end(error));
	req.on("response", (r) => {
		r.resume();
		end(new Error(`Answered ${r.statusCode}`));
	});
	req.on("upgrade", (r, s: Socket, head) => {
		if (over) return s.destroy();
		const expected = createHash("sha1")
			.update(key + GUID)
			.digest("base64");
		if (r.headers["sec-websocket-accept"] !== expected) {
			s.destroy();
			return end(new Error("Not a WebSocket"));
		}
		socket = s;
		s.setTimeout(0);
		const read = frameReader();
		let parts: Buffer[] | null = null;
		const take = (chunk: Buffer) => {
			try {
				for (const { last, opcode, payload } of read(chunk)) {
					if (over) return;
					if (opcode === PING) s.write(frame(PONG, payload));
					else if (opcode === CLOSE) return end();
					else if (opcode === TEXT || (opcode === 0 && parts)) {
						parts = opcode === TEXT ? [payload] : [...parts!, payload];
						if (parts.reduce((n, p) => n + p.length, 0) > MAX_BYTES)
							throw new Error("The message is too long");
						if (!last) continue;
						const text = Buffer.concat(parts).toString("utf8");
						parts = null;
						on.text(text);
					}
				}
			} catch (error) {
				end(error as Error);
			}
		};
		s.on("data", take);
		s.on("error", (error) => end(error));
		s.on("close", () => end());
		on.open();
		if (head.length) take(head);
	});
	req.end();
	return {
		send: (text) => {
			if (!over && socket) socket.write(frame(TEXT, Buffer.from(text)));
		},
		close: () => {
			if (socket && !over) socket.write(frame(CLOSE, Buffer.alloc(0)));
			end();
		},
	};
}
