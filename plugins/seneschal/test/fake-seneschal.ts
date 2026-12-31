/**
 * A stand-in for Seneschal: its side of the Surface API, over TLS as the real one, answering as
 * its core does (`server/seneschal/transports/surface.py`). It checks everything it is sent, and
 * keeps what was wrong in `problems`.
 */
import { createServer } from "node:https";
import type { AddressInfo, Socket } from "node:net";
import type { Duplex } from "node:stream";
import { selfSigned } from "../../../packages/sdk/test/self-signed";
import {
	agree,
	frame,
	takeFrames,
} from "../../../packages/sdk/test/websocket-frames";
import {
	answerProblems,
	commandProblems,
	nameProblems,
	saidProblems,
	schemaProblems,
	type Answer,
	type Command,
	type Said,
	type Value,
} from "./check";

export const TOKEN = "a-token-of-this-panel";

interface Message {
	id?: number;
	method?: string;
	params?: Record<string, unknown>;
	result?: Answer;
	error?: { code: number; message: string };
}

const CHECKED: Record<string, string> = {
	"commands.update": "CommandsUpdate",
	"commands.availability": "Availability",
	"lists.update": "ListsUpdate",
	"offers.update": "OffersUpdate",
};
/** What somebody at the panel may ask it for: the schema. */
const REQUESTED: Record<string, string> = {
	"reminders.answer": "ReminderAnswer",
	"reminders.add": "ReminderAdd",
	"reminders.change": "ReminderChange",
	"reminders.cancel": "ReminderCancel",
};
/** What it tells a client by itself: the schema, and who is told. */
const TOLD: Record<string, [schema: string, ...to: string[]]> = {
	"assistant.character": ["CharacterInfo", "avatar", "captions"],
	"assistant.no_character": ["NoCharacter", "avatar", "captions"],
	"assistant.state": ["AssistantState", "avatar", "captions", "media"],
	"assistant.heard": ["AssistantHeard", "captions"],
	"assistant.reply": ["AssistantReply", "captions"],
	"assistant.wait": ["AssistantWait", "ends_listening"],
	"display.place": ["Place", "display"],
	"reminders.coming": ["RemindersComing", "reminders"],
	"reminders.due": ["RemindersDue", "reminders"],
};
interface Offer {
	id: string;
	kind: string;
	names: string[];
	duration: number;
}
type List = { values?: Value[]; wildcard?: boolean };
interface Person {
	id: string;
	name: string;
}

/** Updates taken at once, and a second after that. */
const BURST = 20;
const RATE = 10;

export async function fakeSeneschal() {
	const tls = selfSigned("seneschal.example");
	const asked: Array<string | undefined> = [];
	const hellos: Array<Record<string, unknown>> = [];
	const problems: string[] = [];
	const updates: string[] = [];
	const received: string[] = [];
	const fetched: string[] = [];
	const waiting = new Map<number, (message: Message) => void>();
	let socket: Duplex | undefined;
	let lastId = 0;
	let tokens = BURST;
	let filled = Date.now();

	const seneschal = {
		settings: { url: "", fingerprint: tls.fingerprint },
		/** The `Authorization` of each connection it was asked for. */
		asked,
		hellos,
		/** What is wrong with anything it was sent. */
		problems,
		/** The methods of the updates it was sent, in order. */
		updates,
		/** Every message, as it came. */
		received,
		/** Its characters' pictures by their paths, and which it was asked for. */
		pictures: {} as Record<string, Buffer>,
		fetched,
		/** The people it knows; null while its administrator does not let this panel be told who asked. */
		people: null as null | Person[],
		/** What it has been told, as it keeps it. */
		commands: new Map<string, Command>(),
		lists: {} as Record<string, List>,
		offers: [] as Offer[],
		unavailable: {} as Record<string, Said>,
		/** How it answers a hello, or an update, instead. */
		refuse: null as null | {
			code: number;
			message: string;
			data?: Record<string, unknown>;
		},
		refuseUpdate: null as null | { code: number; message: string },
		/** What it was asked to do about alarms and reminders, and what comes of that. */
		requested: [] as Array<[string, object]>,
		result: { done: true } as object,
		refuseRequest: null as null | { code: number; message: string },
		/** What it answers instead of agreeing to a WebSocket. */
		status: null as null | string,
		place: {
			satellite: { id: "sat-1", name: "Kitchen satellite" },
			area: { id: "kitchen", name: "Kitchen" },
		} as object,
		connected: () => socket !== undefined,
		/** How many connections there are, down to those that never got as far as a request. */
		connections: () => open.size,
		/** It is connected and has been told all that the panel can do. */
		ready: () => socket !== undefined && updates.length >= 4,
		/** Ask the panel for something, even something that it has not offered, as somebody perhaps. */
		async ask(
			command: string,
			args: Record<string, unknown> = {},
			name?: string,
		) {
			const declared = seneschal.commands.get(command);
			const known = seneschal.people?.find((one) => one.name === name);
			const params = {
				command,
				arguments: args,
				person: (declared?.person && known) || null,
			};
			problems.push(...schemaProblems("Invoke", params));
			const answer = await request("command.invoke", params);
			if (declared) problems.push(...answerProblems(declared, answer));
			return answer;
		},
		/** Accept what the panel offers. The answer may be any that one of its commands has. */
		async accept(id: string) {
			const answer = await request("offer.accept", { id });
			const commands = [...seneschal.commands.values()];
			const outcomes = commands.flatMap((c) => c.outcomes ?? []);
			problems.push(...answerProblems({ id: "an offer", outcomes }, answer));
			return answer;
		},
		/** Tell the panel something, such as what its assistant does, if that is for a client like it. */
		tells(method: string, params: object = {}) {
			const [name, ...to] = TOLD[method]!;
			problems.push(...schemaProblems(name, params));
			const can = (hellos.at(-1)?.capabilities ?? []) as string[];
			if (to.some((one) => can.includes(one))) send({ method, params });
		},
		/** Send a message as it is. */
		send: (message: object) => send(message),
		/** The connection is gone, without a goodbye. */
		drop: () => socket?.destroy(),
		close: () =>
			new Promise<void>((resolve) => {
				server.close(() => resolve());
				for (const one of open) one.destroy();
			}),
		listen: async (port = 0) => {
			await new Promise<void>((resolve) =>
				server.listen(port, "127.0.0.1", () => resolve()),
			);
			const { port: at } = server.address() as AddressInfo;
			seneschal.settings.url = `wss://127.0.0.1:${at}`;
			return at;
		},
	};

	const send = (message: object) =>
		socket?.write(frame(1, JSON.stringify({ jsonrpc: "2.0", ...message })));

	const request = (method: string, params: object) =>
		new Promise<Answer>((resolve, reject) => {
			const id = ++lastId;
			waiting.set(id, ({ result, error }) =>
				result ? resolve(result) : reject(new Error(error?.message)),
			);
			send({ id, method, params });
		});

	function hello(id: number | undefined, params: Record<string, unknown>) {
		hellos.push(params);
		problems.push(...schemaProblems("Hello", params));
		const { refuse } = seneschal;
		if (refuse) {
			send({ id, error: refuse });
			socket?.end(frame(8, ""));
			return;
		}
		send({
			id,
			result: { protocol: "0.2", core: "0.4.1", place: seneschal.place },
		});
	}

	function update(method: string, params: Record<string, unknown>) {
		const now = Date.now();
		tokens = Math.min(BURST, tokens + ((now - filled) * RATE) / 1000);
		filled = now;
		if (tokens < 1) problems.push(`${method} came too soon`);
		tokens -= 1;
		updates.push(method);
		problems.push(...schemaProblems(CHECKED[method]!, params));
		if (method === "commands.update") {
			const commands = params.commands as Command[];
			problems.push(...commands.flatMap(commandProblems));
			seneschal.commands = new Map(commands.map((c) => [c.id, c]));
		} else if (method === "lists.update") {
			const lists = params.lists as Record<string, List>;
			problems.push(
				...Object.values(lists).flatMap(({ values = [] }) =>
					nameProblems(values),
				),
			);
			// One that is not named stays as it was.
			seneschal.lists = { ...seneschal.lists, ...lists };
		} else if (method === "offers.update") {
			seneschal.offers = params.offers as Offer[];
		} else {
			const outcomes = params.outcomes as Record<string, Said>;
			for (const [id, said] of Object.entries(outcomes))
				problems.push(
					...saidProblems(
						seneschal.commands.get(id) ?? { id: `${id}, not declared` },
						said,
					),
				);
			seneschal.unavailable = outcomes;
		}
	}

	function receive(text: string) {
		received.push(text);
		const message = JSON.parse(text) as Message;
		problems.push(...schemaProblems("Envelope", message));
		const { id, method, params = {} } = message;
		if (method === undefined) return waiting.get(id!)?.(message);
		if (method === "hello") return hello(id, params);
		if (REQUESTED[method]) {
			problems.push(...schemaProblems(REQUESTED[method], params));
			seneschal.requested.push([method, params]);
			const { refuseRequest: error, result } = seneschal;
			problems.push(...schemaProblems("ReminderResult", result));
			return send(error ? { id, error } : { id, result });
		}
		if (!CHECKED[method]) return problems.push(`It was sent ${method}`);
		if (seneschal.refuseUpdate)
			return send({ id, error: seneschal.refuseUpdate });
		update(method, params);
		send({ id, result: {} });
	}

	const server = createServer(tls);
	const open = new Set<Socket>();
	server.on("connection", (one: Socket) => {
		open.add(one);
		one.on("close", () => open.delete(one));
	});
	server.on("request", (request, response) => {
		const path = String(request.url);
		fetched.push(path);
		const { people, status } = seneschal;
		const answer = (code: number, body?: string | Buffer) =>
			response.writeHead(code).end(body);
		if (request.headers.authorization !== `Bearer ${TOKEN}`) return answer(401);
		if (status) return answer(Number.parseInt(status), status);
		if (path === "/api/surface/people")
			return people ? answer(200, JSON.stringify({ people })) : answer(403);
		const picture = seneschal.pictures[path];
		return answer(picture ? 200 : 404, picture);
	});
	server.on("upgrade", (request, end: Duplex) => {
		asked.push(request.headers.authorization);
		end.on("error", () => {});
		const refused =
			seneschal.status ??
			(request.headers.authorization === `Bearer ${TOKEN}` &&
			request.url === "/api/surface"
				? null
				: "401 Unauthorized");
		if (refused)
			return end.end(`HTTP/1.1 ${refused}\r\nContent-Length: 0\r\n\r\n`);
		socket = end;
		let bytes: Buffer = Buffer.alloc(0);
		end.on("data", (chunk: Buffer) => {
			const { frames, rest } = takeFrames(Buffer.concat([bytes, chunk]));
			bytes = rest;
			for (const { op, payload } of frames)
				if (op === 1) receive(payload.toString());
				else if (op === 8) end.end(frame(8, payload));
		});
		end.on("close", () => {
			if (socket !== end) return;
			// It knows a panel only while that is connected.
			socket = undefined;
			seneschal.commands.clear();
			seneschal.lists = {};
			seneschal.offers = [];
			seneschal.unavailable = {};
			updates.length = 0;
		});
		end.write(agree(String(request.headers["sec-websocket-key"])));
	});
	await seneschal.listen();
	return seneschal;
}

export type FakeSeneschal = Awaited<ReturnType<typeof fakeSeneschal>>;
