/**
 * The renderer's HTTP side (DLNA plugin document "Integration"): the device and service
 * descriptions, SOAP control and GENA subscriptions. Requests from addresses outside the allowed
 * set get 403 (D1).
 */
import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import type { Gena } from "./gena";
import type { Renderer } from "./renderer";
import {
	MAX_SOAP_BYTES,
	parseSoap,
	soapFault,
	soapResponse,
	UpnpError,
} from "./soap";
import { deviceDescription, scpd, SERVICES, type ServiceDef } from "./upnp";

export interface HttpOptions {
	uuid: string;
	friendlyName: () => string;
	renderer: Renderer;
	gena: Gena;
	senderAllowed: (address: string) => boolean;
	log: (
		level: "info" | "warn",
		message: string,
		data?: Record<string, unknown>,
	) => void;
}

const XML = 'text/xml; charset="utf-8"';
const byId = new Map(SERVICES.map((s) => [s.id, s] as const));

function senderName(req: IncomingMessage, address: string): string {
	const ua = String(req.headers["user-agent"] ?? "").trim();
	// A sender's own product name, without version noise, else its address.
	const name = ua
		.split(/[\s/]/)[0]
		?.replace(/[^\w .-]/g, "")
		.slice(0, 60);
	return name && name.length > 1 ? name : address;
}

async function readBody(
	req: IncomingMessage,
	limit: number,
): Promise<string | null> {
	const chunks: Buffer[] = [];
	let n = 0;
	for await (const c of req) {
		n += (c as Buffer).length;
		if (n > limit) return null;
		chunks.push(c as Buffer);
	}
	return Buffer.concat(chunks).toString("utf8");
}

export function createRendererServer(o: HttpOptions): Server {
	return createServer((req, res) => {
		void handle(req, res).catch((error) => {
			o.log("warn", "DLNA request failed", { error: (error as Error).message });
			if (!res.headersSent) {
				res.writeHead(500);
				res.end();
			}
		});
	});

	async function handle(
		req: IncomingMessage,
		res: ServerResponse,
	): Promise<void> {
		const address = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
		if (!o.senderAllowed(address)) {
			res.writeHead(403);
			return void res.end();
		}
		const path = new URL(req.url ?? "/", "http://renderer").pathname;
		const method = req.method ?? "GET";
		res.setHeader("Server", "Linux UPnP/1.0 Skyhold/1 DLNADOC/1.50");
		if (method === "GET" && path === "/description.xml") {
			res.writeHead(200, { "Content-Type": XML });
			return void res.end(
				deviceDescription({ uuid: o.uuid, friendlyName: o.friendlyName() }),
			);
		}
		const m =
			/^\/(AVTransport|RenderingControl|ConnectionManager)(\.xml|\/control|\/event)$/.exec(
				path,
			);
		const service = m ? byId.get(m[1] as ServiceDef["id"]) : undefined;
		if (!m || !service) {
			res.writeHead(404);
			return void res.end();
		}
		if (m[2] === ".xml" && method === "GET") {
			res.writeHead(200, { "Content-Type": XML });
			return void res.end(scpd(service));
		}
		if (m[2] === "/control" && method === "POST") {
			const body = await readBody(req, MAX_SOAP_BYTES);
			if (body === null) {
				res.writeHead(413);
				return void res.end();
			}
			try {
				const call = parseSoap(
					body,
					req.headers.soapaction as string | undefined,
				);
				if (call.serviceType !== service.type)
					throw new UpnpError(401, "Invalid Action");
				const out = await o.renderer.handle(
					service.id,
					call.action,
					call.args,
					senderName(req, address),
					address,
				);
				res.writeHead(200, { "Content-Type": XML, EXT: "" });
				return void res.end(soapResponse(service.type, call.action, out));
			} catch (error) {
				const e =
					error instanceof UpnpError
						? error
						: new UpnpError(501, "Action Failed");
				res.writeHead(500, { "Content-Type": XML });
				return void res.end(soapFault(e.code, e.message));
			}
		}
		if (m[2] === "/event" && method === "SUBSCRIBE") {
			const r = o.gena.subscribe(service.id, {
				...(req.headers.callback
					? { callback: String(req.headers.callback) }
					: {}),
				...(req.headers.nt ? { nt: String(req.headers.nt) } : {}),
				...(req.headers.sid ? { sid: String(req.headers.sid) } : {}),
				...(req.headers.timeout
					? { timeout: String(req.headers.timeout) }
					: {}),
			});
			if (!r.ok) {
				res.writeHead(r.status);
				return void res.end();
			}
			res.writeHead(200, {
				SID: r.sid,
				TIMEOUT: `Second-${r.timeoutS}`,
				"Content-Length": "0",
			});
			return void res.end();
		}
		if (m[2] === "/event" && method === "UNSUBSCRIBE") {
			res.writeHead(
				o.gena.unsubscribe(service.id, req.headers.sid as string | undefined),
			);
			return void res.end();
		}
		res.writeHead(405);
		res.end();
	}
}
