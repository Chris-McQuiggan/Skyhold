/** The server's side of the WebSocket protocol (RFC 6455), as far as tests need it. */
import { createHash } from "node:crypto";

/** One frame as a server sends it: not masked. */
export function frame(
	op: number,
	payload: Buffer | string,
	last = true,
): Buffer {
	const body = Buffer.from(payload as string);
	const size =
		body.length < 126
			? [body.length]
			: body.length <= 0xffff
				? [126, body.length >> 8, body.length & 0xff]
				: [
						127,
						0,
						0,
						0,
						0,
						...[24, 16, 8, 0].map((by) => (body.length >> by) & 0xff),
					];
	return Buffer.concat([Buffer.from([(last ? 0x80 : 0) | op, ...size]), body]);
}

export interface Frame {
	op: number;
	payload: Buffer;
}

/** A client's whole frames, taken apart, and what is left of the last. Each must be masked. */
export function takeFrames(bytes: Buffer): { frames: Frame[]; rest: Buffer } {
	const frames: Frame[] = [];
	let at = 0;
	while (bytes.length >= at + 2) {
		if (!(bytes[at + 1]! & 0x80)) throw new Error("A client's frame is masked");
		const short = bytes[at + 1]! & 0x7f;
		const from = at + (short < 126 ? 2 : short === 126 ? 4 : 10);
		if (bytes.length < from + 4) break;
		const size =
			short < 126
				? short
				: short === 126
					? bytes.readUInt16BE(at + 2)
					: Number(bytes.readBigUInt64BE(at + 2));
		if (bytes.length < from + 4 + size) break;
		const mask = bytes.subarray(from, from + 4);
		const payload = Buffer.from(bytes.subarray(from + 4, from + 4 + size));
		for (let i = 0; i < size; i++) payload[i]! ^= mask[i % 4]!;
		frames.push({ op: bytes[at]! & 0x0f, payload });
		at = from + 4 + size;
	}
	return { frames, rest: bytes.subarray(at) };
}

/** The answer that agrees to a WebSocket, to the key in its request. */
export const agree = (key: string) =>
	[
		"HTTP/1.1 101 Switching Protocols",
		"Upgrade: websocket",
		"Connection: Upgrade",
		`Sec-WebSocket-Accept: ${createHash("sha1")
			.update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
			.digest("base64")}`,
		"",
		"",
	].join("\r\n");
