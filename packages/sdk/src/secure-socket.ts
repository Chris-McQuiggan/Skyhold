/**
 * A WebSocket that sends a credential to a server it has proven first. A service on the home
 * network often has a certificate of its own, which nobody has signed: pairing gives its
 * fingerprint, and only that certificate will do. Node's `WebSocket` can neither check a
 * fingerprint nor send a header, so this speaks the protocol (RFC 6455) over Node's own `https`.
 * A server with another certificate never sees the request, nor the credential in its headers.
 *
 * Text messages only, and `wss:` only. `getSecure` fetches what the same server holds beside it,
 * such as a picture that it named. A separate entry point (`@skyhold/sdk/secure-socket`), so code
 * that runs in a browser never loads `node:https`.
 */
import { createHash, randomBytes } from "node:crypto";
import type { ClientRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import type { Duplex } from "node:stream";
import { connect as connectTls, type TLSSocket } from "node:tls";
import { assertNetworkAllowed } from "./net";

export interface SecureOptions {
	/**
	 * SHA-256 of the server's certificate in hex, with or without colons: only that certificate
	 * will do, whoever signed it. Without one the certificate must be trusted in the usual way.
	 */
	fingerprint?: string;
	/** Sent with the request, such as `Authorization`. */
	headers?: Record<string, string>;
}

export interface SecureSocketOptions extends SecureOptions {
	/** How long the whole of connecting may take. */
	connectMs?: number;
	/** A server that sends nothing at all for this long, not even a ping, is gone. */
	silenceMs?: number;
	/** The longest message taken. */
	maxBytes?: number;
	/** Each text message, in order. */
	onText: (text: string) => void;
	/** The end of the connection, once, whoever ended it; `why` is for a log. */
	onClose: (why: string) => void;
}

export interface SecureSocket {
	send(text: string): void;
	/** End it. `onClose` follows. */
	close(): void;
}

export interface SecureGetOptions extends SecureOptions {
	/** How long the whole of it may take. */
	withinMs?: number;
	/** The most bytes taken. */
	maxBytes?: number;
}

export type SecureSocketProblem =
	/** Its certificate is not the paired one, or not one to trust. It was sent nothing. */
	| "certificate"
	/** It answered, but not with what was asked for: `status` is its HTTP status. */
	| "refused"
	| "unreachable"
	| "timeout";

export class SecureSocketError extends Error {
	constructor(
		readonly problem: SecureSocketProblem,
		message: string,
		/** The HTTP status, with `refused`. */
		readonly status?: number,
	) {
		super(message);
		this.name = "SecureSocketError";
	}
}

const CONNECT_MS = 10_000;
const SILENCE_MS = 40_000;
const MAX_BYTES = 1024 * 1024;
/** How long the other side has to answer a close. */
const CLOSE_MS = 1_000;

/** From RFC 6455: what a server mixes with the key to show that it speaks the protocol. */
const ACCEPT_SALT = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

const OP = {
	more: 0x0,
	text: 0x1,
	close: 0x8,
	ping: 0x9,
	pong: 0xa,
} as const;

/** Close codes (RFC 6455, 7.4.1). */
const CLOSE = {
	normal: 1000,
	protocol: 1002,
	unsupported: 1003,
	notText: 1007,
	tooLong: 1009,
} as const;

const plainHex = (fingerprint: string) =>
	fingerprint.replaceAll(":", "").toUpperCase();

/** Connect; rejects with a `SecureSocketError` when it cannot. */
export function connectSecure(
	url: string | URL,
	options: SecureSocketOptions,
): Promise<SecureSocket> {
	const target = new URL(String(url));
	try {
		assertSecure(target, "wss:");
	} catch (error) {
		return Promise.reject(error);
	}
	const key = randomBytes(16).toString("base64");

	return new Promise((resolve, reject) => {
		const { request, drop } = provenRequest(target, options, {
			Connection: "Upgrade",
			Upgrade: "websocket",
			"Sec-WebSocket-Version": "13",
			"Sec-WebSocket-Key": key,
		});
		const fail = (error: SecureSocketError) => {
			clearTimeout(late);
			drop();
			reject(error);
		};
		const late = setTimeout(
			() => fail(new SecureSocketError("timeout", "It did not answer in time")),
			options.connectMs ?? CONNECT_MS,
		);
		request.on("error", (error) => fail(asProblem(error)));
		request.once("response", (response) => {
			response.resume();
			fail(notASocket(response.statusCode));
		});
		request.once("upgrade", (response, socket, head) => {
			const accept = createHash("sha1")
				.update(key + ACCEPT_SALT)
				.digest("base64");
			if (response.headers["sec-websocket-accept"] !== accept)
				return fail(notASocket(response.statusCode));
			clearTimeout(late);
			resolve(speak(socket, head, options));
		});
		request.end();
	});
}

/**
 * What an `https:` URL holds. The server is proven before it is asked, as with `connectSecure`;
 * rejects with a `SecureSocketError` when it does not answer 200 with a body of that size at most.
 */
export function getSecure(
	url: string | URL,
	options: SecureGetOptions = {},
): Promise<Buffer> {
	const target = new URL(String(url));
	try {
		assertSecure(target, "https:");
	} catch (error) {
		return Promise.reject(error);
	}
	const maxBytes = options.maxBytes ?? MAX_BYTES;

	return new Promise((resolve, reject) => {
		const { request, drop } = provenRequest(target, options);
		const fail = (error: SecureSocketError) => {
			clearTimeout(late);
			drop();
			reject(error);
		};
		const late = setTimeout(
			() => fail(new SecureSocketError("timeout", "It did not answer in time")),
			options.withinMs ?? CONNECT_MS,
		);
		request.on("error", (error) => fail(asProblem(error)));
		request.once("response", (response) => {
			const refuse = (what: string) =>
				fail(new SecureSocketError("refused", what, response.statusCode));
			response.on("error", (error) => fail(asProblem(error)));
			if (response.statusCode !== 200)
				return refuse(`It answered HTTP ${response.statusCode}`);
			const chunks: Buffer[] = [];
			let size = 0;
			response.on("data", (chunk: Buffer) => {
				size += chunk.length;
				if (size > maxBytes) return refuse("It sent more than is taken");
				chunks.push(chunk);
			});
			response.once("end", () => {
				clearTimeout(late);
				resolve(Buffer.concat(chunks));
			});
		});
		request.end();
	});
}

function assertSecure(target: URL, protocol: "wss:" | "https:"): void {
	if (target.protocol !== protocol)
		throw new TypeError(
			`Not a ${protocol.slice(0, -1)} URL: ${target.protocol}`,
		);
	assertNetworkAllowed(target);
}

/** A request that nobody but the server that is meant sees; `drop` gives it up. */
function provenRequest(
	target: URL,
	options: SecureOptions,
	headers: Record<string, string> = {},
): { request: ClientRequest; drop: () => void } {
	const host = target.hostname.replace(/^\[|\]$/g, "");
	const port = Number(target.port || 443);
	let tls: TLSSocket | undefined;
	const request = httpsRequest({
		host,
		port,
		path: `${target.pathname}${target.search}`,
		headers: { ...options.headers, Host: target.host, ...headers },
		// The request is written to the socket given to `done`, so not before it is proven.
		createConnection: (_options, done) => {
			tls = provenSocket(host, port, options.fingerprint, done);
			return undefined;
		},
	});
	const drop = () => {
		request.destroy();
		tls?.destroy();
	};
	return { request, drop };
}

/** A TLS connection to a server that is the one meant, or an error before anything is sent. */
function provenSocket(
	host: string,
	port: number,
	fingerprint: string | undefined,
	done: (error: Error | null, socket: Duplex) => void,
): TLSSocket {
	const socket = connectTls({
		host,
		port,
		...(isIP(host) ? {} : { servername: host }),
		// A certificate of the server's own has no signature to trust: the fingerprint below is
		// what proves it instead, and nothing else is taken when one was given.
		rejectUnauthorized: fingerprint === undefined,
	});
	const failed = (error: Error) =>
		done(
			socket.authorizationError
				? new SecureSocketError(
						"certificate",
						`Its certificate is not trusted (${String(socket.authorizationError)})`,
					)
				: error,
			socket,
		);
	// An error that nobody listens for would end the process.
	socket.on("error", () => {});
	socket.once("error", failed);
	socket.once("secureConnect", () => {
		socket.off("error", failed);
		const theirs = socket.getPeerCertificate().fingerprint256;
		if (
			fingerprint === undefined ||
			(theirs && plainHex(theirs) === plainHex(fingerprint))
		)
			return done(null, socket);
		socket.destroy();
		done(
			new SecureSocketError(
				"certificate",
				"Its certificate is not the paired one",
			),
			socket,
		);
	});
	return socket;
}

const notASocket = (status: number | undefined) =>
	new SecureSocketError("refused", `It answered HTTP ${status}`, status);

function asProblem(error: Error & { code?: unknown }): SecureSocketError {
	if (error instanceof SecureSocketError) return error;
	const code = typeof error.code === "string" ? ` (${error.code})` : "";
	return new SecureSocketError("unreachable", `It could not be reached${code}`);
}

/** Speak the protocol on a connection that the server has just agreed to. */
function speak(
	socket: Duplex,
	head: Buffer,
	options: SecureSocketOptions,
): SecureSocket {
	const maxBytes = options.maxBytes ?? MAX_BYTES;
	let why = "The connection was lost";
	let ending = false;

	const write = (op: number, payload: Buffer) => {
		if (socket.destroyed || socket.writableEnded) return;
		socket.write(frame(op, payload));
	};
	/** Say goodbye with a code, then close whether or not the other side answers. */
	const end = (code: number, reason: string) => {
		if (ending) return;
		ending = true;
		why = reason;
		const payload = Buffer.alloc(2);
		payload.writeUInt16BE(code);
		write(OP.close, payload);
		socket.end();
		setTimeout(() => socket.destroy(), CLOSE_MS).unref();
	};

	const silence = setTimeout(() => {
		why = "It went quiet";
		socket.destroy();
	}, options.silenceMs ?? SILENCE_MS);

	const reader = new FrameReader(maxBytes, {
		text: (text) => {
			if (!ending) options.onText(text);
		},
		ping: (payload) => write(OP.pong, payload),
		close: (code) => end(CLOSE.normal, `It closed the connection (${code})`),
		bad: (code, reason) => end(code, reason),
	});

	socket.on("error", (error: Error & { code?: unknown }) => {
		if (typeof error.code === "string") why = `${why} (${error.code})`;
	});
	socket.on("close", () => {
		clearTimeout(silence);
		options.onClose(why);
	});
	// It ended without a goodbye: nothing more will come.
	socket.on("end", () => socket.destroy());
	const read = (chunk: Buffer) => {
		silence.refresh();
		reader.push(chunk);
	};
	// What came with the answer is read once whoever connected has the socket.
	setImmediate(() => {
		if (head.length) read(head);
		socket.on("data", read);
	});

	return {
		send(text) {
			// Nobody is reading: what is waiting to be sent must not grow without end.
			if (socket.writableLength > maxBytes)
				return end(CLOSE.normal, "It stopped reading");
			write(OP.text, Buffer.from(text));
		},
		close: () => end(CLOSE.normal, "Closed"),
	};
}

/** One whole message as a frame. What a client sends is always masked. */
function frame(op: number, payload: Buffer): Buffer {
	const size = payload.length;
	const lengthBytes = size < 126 ? 0 : size <= 0xffff ? 2 : 8;
	const header = Buffer.alloc(2 + lengthBytes);
	header[0] = 0x80 | op;
	if (lengthBytes === 0) header[1] = 0x80 | size;
	else if (lengthBytes === 2) {
		header[1] = 0x80 | 126;
		header.writeUInt16BE(size, 2);
	} else {
		header[1] = 0x80 | 127;
		header.writeBigUInt64BE(BigInt(size), 2);
	}
	const mask = randomBytes(4);
	const masked = Buffer.from(payload);
	for (let i = 0; i < size; i++) masked[i]! ^= mask[i % 4]!;
	return Buffer.concat([header, mask, masked]);
}

interface FrameEvents {
	text(text: string): void;
	ping(payload: Buffer): void;
	close(code: number): void;
	/** Not what was agreed: nothing after it is read. */
	bad(code: number, reason: string): void;
}

/** Takes the server's bytes apart, however they arrive. */
class FrameReader {
	private chunks: Buffer[] = [];
	private size = 0;
	/** How many bytes the next step takes. */
	private need = 2;
	/** The parts so far of a message sent in several frames, or null between messages. */
	private parts: Buffer[] | null = null;
	private partsSize = 0;
	private stopped = false;

	constructor(
		private readonly maxBytes: number,
		private readonly on: FrameEvents,
	) {}

	push(chunk: Buffer): void {
		if (this.stopped) return;
		this.chunks.push(chunk);
		this.size += chunk.length;
		while (!this.stopped && this.size >= this.need) this.step();
	}

	private step(): void {
		const bytes =
			this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks);
		this.chunks = [bytes];
		const first = bytes[0]!;
		const second = bytes[1]!;
		const op = first & 0x0f;
		const last = (first & 0x80) !== 0;
		if (first & 0x70) return this.bad("It used an extension");
		if (second & 0x80) return this.bad("It sent a masked message");
		const short = second & 0x7f;
		const start = short < 126 ? 2 : short === 126 ? 4 : 10;
		if (bytes.length < start) return void (this.need = start);
		const length =
			short < 126
				? short
				: short === 126
					? bytes.readUInt16BE(2)
					: Number(bytes.readBigUInt64BE(2));
		if (op >= OP.close) {
			if (!last || length > 125)
				return this.bad("It sent a broken control message");
		} else if (length + this.partsSize > this.maxBytes)
			return this.bad("It sent too long a message", CLOSE.tooLong);
		if (bytes.length < start + length) return void (this.need = start + length);
		this.chunks = [bytes.subarray(start + length)];
		this.size = this.chunks[0]!.length;
		this.need = 2;
		this.take(op, last, bytes.subarray(start, start + length));
	}

	private take(op: number, last: boolean, payload: Buffer): void {
		if (op === OP.ping) return this.on.ping(payload);
		if (op === OP.pong) return;
		if (op === OP.close) {
			this.stopped = true;
			return this.on.close(payload.length >= 2 ? payload.readUInt16BE() : 1005);
		}
		if (op !== OP.text && op !== OP.more)
			return this.bad("It sent something other than text", CLOSE.unsupported);
		if ((op === OP.more) !== (this.parts !== null))
			return this.bad("It mixed up its messages");
		(this.parts ??= []).push(payload);
		this.partsSize += payload.length;
		if (!last) return;
		const whole = Buffer.concat(this.parts);
		this.parts = null;
		this.partsSize = 0;
		let text: string;
		try {
			text = new TextDecoder("utf-8", { fatal: true }).decode(whole);
		} catch {
			return this.bad("It sent text that is not UTF-8", CLOSE.notText);
		}
		this.on.text(text);
	}

	private bad(reason: string, code: number = CLOSE.protocol): void {
		this.stopped = true;
		this.on.bad(code, reason);
	}
}
