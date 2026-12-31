/**
 * One connection to Seneschal's Surface API: JSON-RPC 2.0 in text messages, over a WebSocket to
 * the server the panel was paired with. Its guide and JSON Schemas are in Seneschal's repository
 * (`protocol/surface/`); the copies in `test/surface/` are the version this was written for.
 */
import { JSON_RPC_ERRORS, parseJsonRpc } from "@skyhold/sdk";
import { connectSecure, getSecure } from "@skyhold/sdk/secure-socket";
import type { Settings } from "./settings";
import { NAMESPACE } from "./text";
import packageJson from "../package.json";

export const VERSION = packageJson.version;

/** The versions of the API that this speaks. Seneschal picks one, or says which it speaks. */
export const PROTOCOLS = ["0.2"];
const PATH = "/api/surface";
/** Where the people it knows are, for a panel that may be told who asked. */
export const PEOPLE_PATH = `${PATH}/people`;

/** Why Seneschal refuses, beside JSON-RPC's own codes. */
export const REFUSED = {
	/** It speaks none of `PROTOCOLS`; `data.protocols` lists its own. */
	version: -32001,
	/** The pairing, or this hub's name, is connected already. */
	connected: -32002,
	/** Its administrator has not let this display do that. */
	notAllowed: -32004,
} as const;

/** How long Seneschal may take to answer. */
const ANSWER_MS = 10_000;

export class SurfaceError extends Error {
	constructor(
		readonly code: number,
		message: string,
		readonly data?: Record<string, unknown>,
	) {
		super(message);
		this.name = "SurfaceError";
	}
}

export interface Hello {
	protocols: string[];
	instance: string;
	namespace: string;
	capabilities: string[];
	software: string;
}

/** Who this display is. Seneschal keeps its settings for it by the instance name. */
export const helloFrom = (hubId: string, shows: string[] = []): Hello => ({
	protocols: PROTOCOLS,
	instance: hubId.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 64) || "skyhold",
	namespace: NAMESPACE,
	capabilities: ["display", ...shows],
	software: `Skyhold, plugin ${VERSION}`,
});

export interface Named {
	id: string;
	name: string;
}

export interface Welcome {
	protocol: string;
	/** Seneschal's version. */
	core: string;
	place?: { satellite?: Named | null; area?: Named | null };
}

export interface SurfaceOptions {
	settings: Settings;
	token: string;
	hello: Hello;
	/** Answers a request of Seneschal's, by method; one not here is refused. */
	requests?: Record<
		string,
		(params: Record<string, unknown>) => Promise<object>
	>;
	/** Seneschal says something that needs no answer, such as what its assistant does. */
	onNotice?: (method: string, params: Record<string, unknown>) => void;
	/** The connection ended after Seneschal's welcome; `why` is for the log. */
	onClose?: (why: string) => void;
}

export interface Surface {
	welcome: Welcome;
	request(method: string, params: object): Promise<unknown>;
	close(): void;
}

/** What Seneschal holds beside the connection, for this pairing: a picture, or the people it knows. */
export const fetchFrom = (
	{ url, fingerprint }: Settings,
	token: string,
	path: string,
	maxBytes?: number,
) =>
	getSecure(`${url.replace(/^wss:/, "https:")}${path}`, {
		fingerprint,
		headers: { Authorization: `Bearer ${token}` },
		maxBytes,
	});

/** Connect and say hello. Rejects with a `SecureSocketError` or `SurfaceError` that says why. */
export async function openSurface(o: SurfaceOptions): Promise<Surface> {
	let lastId = 0;
	let welcomed = false;
	/** Why the connection ended, once it has. */
	let ended: string | undefined;
	const waiting = new Map<
		number,
		{ resolve: (result: unknown) => void; reject: (error: Error) => void }
	>();
	const send = (message: object) =>
		socket.send(JSON.stringify({ jsonrpc: "2.0", ...message }));

	const request = (method: string, params: object) =>
		new Promise<unknown>((resolve, reject) => {
			if (ended !== undefined) return reject(new Error(ended));
			const id = ++lastId;
			const late = setTimeout(
				() => settle(() => reject(new Error(`No answer to ${method}`))),
				ANSWER_MS,
			);
			const settle = (then: () => void) => {
				clearTimeout(late);
				waiting.delete(id);
				then();
			};
			waiting.set(id, {
				resolve: (result) => settle(() => resolve(result)),
				reject: (error) => settle(() => reject(error)),
			});
			send({ id, method, params });
		});

	const answer = async (
		id: number | string,
		method: string,
		params: unknown,
	) => {
		const handler = o.requests?.[method];
		if (!handler)
			return send({
				id,
				error: {
					code: JSON_RPC_ERRORS.methodNotFound,
					message: `No method ${method}`,
				},
			});
		try {
			send({
				id,
				result: await handler((params ?? {}) as Record<string, unknown>),
			});
		} catch (error) {
			send({
				id,
				error: {
					code: JSON_RPC_ERRORS.internal,
					message: (error as Error).message.slice(0, 500),
				},
			});
		}
	};

	const onText = (text: string) => {
		let raw: unknown;
		try {
			raw = JSON.parse(text);
		} catch {
			return;
		}
		const m = parseJsonRpc(raw);
		if (!m) return;
		if ("method" in m) {
			if ("id" in m && m.id !== null) void answer(m.id, m.method, m.params);
			else o.onNotice?.(m.method, (m.params ?? {}) as Record<string, unknown>);
			return;
		}
		const asked = waiting.get(Number(m.id));
		if ("error" in m && m.error)
			asked?.reject(
				new SurfaceError(
					m.error.code,
					m.error.message,
					m.error.data as Record<string, unknown> | undefined,
				),
			);
		else if ("result" in m) asked?.resolve(m.result);
	};

	const socket = await connectSecure(`${o.settings.url}${PATH}`, {
		fingerprint: o.settings.fingerprint,
		headers: { Authorization: `Bearer ${o.token}` },
		onText,
		onClose: (why) => {
			ended = `The connection ended: ${why}`;
			for (const { reject } of [...waiting.values()]) reject(new Error(ended));
			if (welcomed) o.onClose?.(why);
		},
	});
	try {
		const welcome = (await request("hello", o.hello)) as Welcome;
		// It can end with the very message that welcomes.
		if (ended !== undefined) throw new Error(ended);
		welcomed = true;
		return { welcome, request, close: () => socket.close() };
	} catch (error) {
		socket.close();
		throw error;
	}
}
