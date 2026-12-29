import type { ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installNetworkPolicy, NetworkRefused } from "../src/net";
import {
	connectSecure,
	getSecure,
	type SecureGetOptions,
	type SecureSocket,
	SecureSocketError,
	type SecureSocketOptions,
} from "../src/secure-socket";
import { selfSigned } from "./self-signed";
import { agree, frame, takeFrames, type Frame } from "./websocket-frames";

const PAIRED = selfSigned();
const OTHER = selfSigned();

const servers: Server[] = [];
afterEach(() => {
	installNetworkPolicy(null);
	for (const s of servers.splice(0)) {
		s.closeAllConnections();
		s.close();
	}
});

interface Fake {
	url: string;
	/** The `Authorization` of every request that reached the server. */
	asked: Array<string | undefined>;
	/** The server's end of the last connection. */
	socket: () => Duplex;
	/** Everything the client sent on it. */
	sent: () => Frame[];
	texts: () => string[];
}

/** A server with `tls`, which agrees to a WebSocket unless `answer` says otherwise. */
async function serve(
	tls = PAIRED,
	answer?: (socket: Duplex, key: string) => void,
): Promise<Fake> {
	const asked: Fake["asked"] = [];
	let socket: Duplex | undefined;
	let received = Buffer.alloc(0);
	const server = createServer(tls, (request, response) => {
		asked.push(request.headers.authorization);
		response.writeHead(200).end("hello");
	});
	server.on("upgrade", (request, end: Duplex) => {
		asked.push(request.headers.authorization);
		socket = end;
		end.on("error", () => {});
		end.on("data", (chunk: Buffer) => {
			received = Buffer.concat([received, chunk]);
		});
		const key = String(request.headers["sec-websocket-key"]);
		if (answer) return answer(end, key);
		end.write(agree(key));
	});
	servers.push(server);
	await new Promise<void>((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve()),
	);
	const sent = () => takeFrames(received).frames;
	return {
		url: `wss://127.0.0.1:${(server.address() as AddressInfo).port}/api?x=1`,
		asked,
		socket: () => socket!,
		sent,
		texts: () =>
			sent()
				.filter((f) => f.op === 1)
				.map((f) => f.payload.toString()),
	};
}

function connecting(url: string, over: Partial<SecureSocketOptions> = {}) {
	const texts: string[] = [];
	const closed: string[] = [];
	const socket = connectSecure(url, {
		fingerprint: PAIRED.fingerprint,
		headers: { Authorization: "Bearer secret" },
		onText: (text) => texts.push(text),
		onClose: (why) => closed.push(why),
		...over,
	});
	return { socket, texts, closed };
}

const problemOf = async (socket: Promise<SecureSocket>) => {
	const error = await socket.then(
		() => null,
		(e: unknown) => e,
	);
	expect(error).toBeInstanceOf(SecureSocketError);
	return error as SecureSocketError;
};

describe("proving the server", () => {
	it("sends the credential to the paired server, and texts both ways", async () => {
		const server = await serve();
		const { socket, texts } = connecting(server.url, {
			// However it was written down.
			fingerprint: PAIRED.fingerprint.replaceAll(":", "").toLowerCase(),
		});
		const open = await socket;
		expect(server.asked).toEqual(["Bearer secret"]);
		open.send("hi");
		open.send("");
		// Each length a frame can say in its own way.
		open.send("a".repeat(126));
		open.send("ü".repeat(40_000));
		await vi.waitFor(() =>
			expect(server.texts()).toEqual([
				"hi",
				"",
				"a".repeat(126),
				"ü".repeat(40_000),
			]),
		);
		server.socket().write(frame(1, "hello"));
		server.socket().write(frame(1, "b".repeat(70_000)));
		await vi.waitFor(() =>
			expect(texts).toEqual(["hello", "b".repeat(70_000)]),
		);
	});

	it("never lets a server with another certificate see the credential", async () => {
		const server = await serve(OTHER);
		const { socket } = connecting(server.url);
		expect(await problemOf(socket)).toMatchObject({
			problem: "certificate",
			message: "Its certificate is not the paired one",
		});
		// Nor anything else: the server is still listening, and was asked nothing.
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(server.asked).toEqual([]);
	});

	it("without a fingerprint needs a certificate it can trust", async () => {
		const server = await serve();
		const { socket } = connecting(server.url, { fingerprint: undefined });
		expect(await problemOf(socket)).toMatchObject({
			problem: "certificate",
			message: "Its certificate is not trusted (DEPTH_ZERO_SELF_SIGNED_CERT)",
		});
		expect(server.asked).toEqual([]);
	});

	it("only connects over TLS, and to a host the instance may contact", async () => {
		await expect(connecting("ws://127.0.0.1:1/").socket).rejects.toThrow(
			"Not a wss URL",
		);
		installNetworkPolicy({ hosts: ["service.lan"] });
		await expect(
			connecting("wss://127.0.0.1:1/").socket,
		).rejects.toBeInstanceOf(NetworkRefused);
	});
});

describe("what a server may answer", () => {
	it("says which HTTP status it was refused with", async () => {
		const server = await serve(PAIRED, (socket) =>
			socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n"),
		);
		expect(await problemOf(connecting(server.url).socket)).toMatchObject({
			problem: "refused",
			status: 401,
		});
	});

	it("does not take a server that only pretends to speak the protocol", async () => {
		const server = await serve(PAIRED, (socket) => socket.write(agree("x")));
		expect(await problemOf(connecting(server.url).socket)).toMatchObject({
			problem: "refused",
		});
	});

	it("says that nothing is there, or that it never answers", async () => {
		const server = await serve(PAIRED, () => {});
		expect(
			await problemOf(connecting(server.url, { connectMs: 100 }).socket),
		).toMatchObject({ problem: "timeout" });
		const gone = servers.pop()!;
		gone.closeAllConnections();
		await new Promise((resolve) => gone.close(resolve));
		expect(await problemOf(connecting(server.url).socket)).toMatchObject({
			problem: "unreachable",
			message: "It could not be reached (ECONNREFUSED)",
		});
	});
});

describe("fetching what the server holds", () => {
	async function holding(
		respond: (response: ServerResponse) => void,
		tls = PAIRED,
	) {
		const asked: string[] = [];
		const server = createServer(tls, (request, response) => {
			asked.push(`${request.url} ${request.headers.authorization}`);
			respond(response);
		});
		servers.push(server);
		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", () => resolve()),
		);
		const { port } = server.address() as AddressInfo;
		const get = (over: SecureGetOptions = {}) =>
			getSecure(`https://127.0.0.1:${port}/portraits/nod?v=1`, {
				fingerprint: PAIRED.fingerprint,
				headers: { Authorization: "Bearer secret" },
				...over,
			});
		return { asked, get };
	}
	const problem = async (got: Promise<Buffer>) => {
		const error = await got.then(
			() => null,
			(e: unknown) => e,
		);
		expect(error).toBeInstanceOf(SecureSocketError);
		return error as SecureSocketError;
	};

	it("gives the whole of it, however it arrives", async () => {
		const { asked, get } = await holding((response) => {
			response.write("first ");
			setTimeout(() => response.end("second"), 20);
		});
		expect((await get()).toString()).toBe("first second");
		expect(asked).toEqual(["/portraits/nod?v=1 Bearer secret"]);
	});

	it("never lets a server with another certificate see the credential", async () => {
		const { asked, get } = await holding((r) => r.end("mine"), OTHER);
		expect(await problem(get())).toMatchObject({ problem: "certificate" });
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(asked).toEqual([]);
	});

	it("only asks over TLS, and a host the instance may contact", async () => {
		await expect(getSecure("http://127.0.0.1:1/")).rejects.toThrow(
			"Not a https URL",
		);
		installNetworkPolicy({ hosts: ["service.lan"] });
		await expect(getSecure("https://127.0.0.1:1/")).rejects.toBeInstanceOf(
			NetworkRefused,
		);
	});

	it("takes nothing but an answer, of a size it can take", async () => {
		const missing = await holding((r) => r.writeHead(404).end("no"));
		expect(await problem(missing.get())).toMatchObject({
			problem: "refused",
			status: 404,
		});
		const large = await holding((r) => r.end("x".repeat(101)));
		expect(await problem(large.get({ maxBytes: 100 }))).toMatchObject({
			problem: "refused",
			message: "It sent more than is taken",
		});
		expect(await large.get({ maxBytes: 101 })).toHaveLength(101);
	});

	it("says when it stops half-way, and when it never ends", async () => {
		const broken = await holding((r) => {
			r.writeHead(200, { "Content-Length": "100" });
			r.write("half");
			setTimeout(() => r.destroy(), 20);
		});
		expect(await problem(broken.get())).toMatchObject({
			problem: "unreachable",
		});
		const slow = await holding((r) => void r.write("half"));
		expect(await problem(slow.get({ withinMs: 100 }))).toMatchObject({
			problem: "timeout",
		});
	});
});

describe("the protocol", () => {
	/** A connection, and what the server sends on it at once. */
	async function open(over: Partial<SecureSocketOptions> = {}) {
		const server = await serve();
		const c = connecting(server.url, over);
		const socket = await c.socket;
		return {
			...c,
			socket,
			server,
			says: (b: Buffer) => server.socket().write(b),
		};
	}
	const closeCode = (server: Fake) =>
		server
			.sent()
			.find((f) => f.op === 8)
			?.payload.readUInt16BE();

	it("reads what comes with the answer, in parts, or a byte at a time", async () => {
		const server = await serve(PAIRED, (socket, key) => {
			socket.write(Buffer.concat([Buffer.from(agree(key)), frame(1, "first")]));
		});
		const { socket, texts } = connecting(server.url);
		await socket;
		await vi.waitFor(() => expect(texts).toEqual(["first"]));
		// A ping may come between the parts of a message.
		const bytes = Buffer.concat([
			frame(1, "gr", false),
			frame(9, "still there?"),
			frame(0, Buffer.from("üß").subarray(0, 3), false),
			frame(0, Buffer.from("üß").subarray(3)),
			frame(10, ""),
			frame(1, "next"),
		]);
		for (const byte of bytes) {
			server.socket().write(Buffer.from([byte]));
			await new Promise((resolve) => setImmediate(resolve));
		}
		await vi.waitFor(() => expect(texts).toEqual(["first", "grüß", "next"]));
		await vi.waitFor(() =>
			expect(server.sent()).toEqual([
				{ op: 10, payload: Buffer.from("still there?") },
			]),
		);
	});

	it("ends when either side closes, once, and is quiet after that", async () => {
		const a = await open();
		a.says(frame(8, Buffer.from([0x03, 0xe9])));
		await vi.waitFor(() =>
			expect(a.closed).toEqual(["It closed the connection (1001)"]),
		);
		expect(closeCode(a.server)).toBe(1000);
		a.socket.send("too late");
		a.socket.close();
		expect(a.server.texts()).toEqual([]);

		const b = await open();
		b.socket.close();
		b.socket.send("too late");
		b.says(frame(1, "too late as well"));
		await vi.waitFor(() => expect(b.closed).toEqual(["Closed"]));
		expect(b.texts).toEqual([]);
		expect(b.server.texts()).toEqual([]);

		const c = await open();
		c.server.socket().destroy();
		await vi.waitFor(() => expect(c.closed).toHaveLength(1));
		expect(c.closed[0]).toContain("The connection was lost");
	});

	it("gives up a server that goes quiet, and counts a ping as a sign of life", async () => {
		const { closed, says } = await open({ silenceMs: 150 });
		for (let i = 0; i < 5; i++) {
			await new Promise((resolve) => setTimeout(resolve, 60));
			says(frame(9, ""));
		}
		expect(closed).toEqual([]);
		await vi.waitFor(() => expect(closed).toEqual(["It went quiet"]));
	});

	it.each([
		["binary", frame(2, "x"), 1003, "It sent something other than text"],
		[
			"an unknown kind",
			frame(3, "x"),
			1003,
			"It sent something other than text",
		],
		["an extension", Buffer.from([0xc1, 0]), 1002, "It used an extension"],
		["a mask", Buffer.from([0x81, 0x80]), 1002, "It sent a masked message"],
		[
			"a ping in parts",
			frame(9, "x", false),
			1002,
			"It sent a broken control message",
		],
		["the rest of nothing", frame(0, "x"), 1002, "It mixed up its messages"],
		[
			"a new message inside another",
			Buffer.concat([frame(1, "x", false), frame(1, "y")]),
			1002,
			"It mixed up its messages",
		],
		[
			"text that is not UTF-8",
			frame(1, Buffer.from([0xff])),
			1007,
			"It sent text that is not UTF-8",
		],
		[
			"too long a message",
			frame(1, "x".repeat(101)),
			1009,
			"It sent too long a message",
		],
		[
			"too long a message in parts",
			Buffer.concat([
				frame(1, "x".repeat(60), false),
				frame(0, "x".repeat(60)),
			]),
			1009,
			"It sent too long a message",
		],
	])("ends the connection at %s", async (_name, bytes, code, why) => {
		const { closed, texts, says, server } = await open({ maxBytes: 100 });
		says(Buffer.concat([bytes, frame(1, "after")]));
		await vi.waitFor(() => expect(closed).toEqual([why]));
		expect(closeCode(server)).toBe(code);
		expect(texts).toEqual([]);
	});

	it("does not pile up messages for a server that stopped reading", async () => {
		const { socket, server, closed } = await open({ maxBytes: 1024 * 1024 });
		server.socket().pause();
		const long = "x".repeat(900_000);
		for (let i = 0; i < 40 && !closed.length; i++) {
			socket.send(long);
			await new Promise((resolve) => setImmediate(resolve));
		}
		await vi.waitFor(
			() => expect(closed).toEqual(["It stopped reading"]),
			3_000,
		);
	});
});
