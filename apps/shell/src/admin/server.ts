/**
 * The admin server (ADR-031, admin remote design "HTTP interface"). It runs in its own utility
 * process (server-entry.ts) and uses only Node.js built-ins. It checks addresses, terminates TLS,
 * sets cookies, serves the GUI's static files and limits request rates. Everything else goes to
 * the admin host through a `HostLink`; the server holds no state and never sees the password hash.
 */
import {
	createServer as createHttpServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { Server } from "node:net";
import { readFile, stat } from "node:fs/promises";
import { extname, normalize, resolve, sep } from "node:path";
import type { AdminSettings } from "./config";
import {
	allowed,
	clientAddress,
	connectionAllowed,
	localRanges,
	resolveAllowFrom,
	type Cidr,
} from "./net";
import type {
	HostRequest,
	HostResponse,
	RequestContext,
	ServerInit,
	WatchTopic,
} from "./protocol";

export interface HostLink {
	request(ctx: RequestContext, request: HostRequest): Promise<HostResponse>;
	watch(
		ctx: RequestContext,
		topics: WatchTopic[],
		onUpdate: (topic: WatchTopic, data: unknown) => void,
		onEnd: () => void,
	): Promise<{ stop(): void } | HostResponse>;
}

export const SECURE_COOKIE = "__Host-fh_admin";
export const PLAIN_COOKIE = "fh_admin";
const JSON_LIMIT = 1024 * 1024;
const MAX_UPLOAD = 100 * 1024 * 1024;
const SSE_PING_MS = 25_000;
/** Requests per address: a bucket of 120, refilled at 30 per second. */
const RATE_BURST = 120;
const RATE_PER_SEC = 30;

export const SECURITY_HEADERS: Record<string, string> = {
	"Content-Security-Policy":
		"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "no-referrer",
	"X-Frame-Options": "DENY",
};

const TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json",
	".svg": "image/svg+xml",
	".png": "image/png",
	".ico": "image/x-icon",
	".woff2": "font/woff2",
	".txt": "text/plain; charset=utf-8",
};

const DOWNLOADS: Record<string, string> = {
	logs: "logs.export",
	diagnostics: "diagnostics.export",
};

export interface AdminServerOptions {
	/** Recompute `"local"` ranges (default: the host's interfaces, cached for 10 s). */
	localRanges?: () => Cidr[];
	now?: () => number;
}

export interface AdminServer {
	server: Server;
	listen(): Promise<number>;
	close(): Promise<void>;
}

/** Map a GUI path to a file inside the build, or null if it would escape it. */
export function resolveStatic(root: string, urlPath: string): string | null {
	let decoded: string;
	try {
		decoded = decodeURIComponent(urlPath);
	} catch {
		return null;
	}
	if (decoded.includes("\0")) return null;
	const base = resolve(root);
	const file = normalize(resolve(base, decoded.replace(/^\/+/, "")));
	return file === base || file.startsWith(base + sep) ? file : null;
}

function cookieOf(req: IncomingMessage): string | undefined {
	const header = req.headers.cookie ?? "";
	for (const part of header.split(";")) {
		const [k, ...v] = part.trim().split("=");
		if (k === SECURE_COOKIE || k === PLAIN_COOKIE) return v.join("=");
	}
	return undefined;
}

export function createAdminServer(
	init: ServerInit,
	link: HostLink,
	options: AdminServerOptions = {},
): AdminServer {
	const settings: AdminSettings = init.settings;
	const now = options.now ?? Date.now;
	let cached: { at: number; ranges: Cidr[] } | null = null;
	const ranges = () => {
		const at = now();
		if (!cached || at - cached.at > 10_000)
			cached = {
				at,
				ranges: resolveAllowFrom(
					settings.allowFrom,
					options.localRanges ?? localRanges,
				),
			};
		return cached.ranges;
	};
	const buckets = new Map<string, { tokens: number; at: number }>();
	const rateOk = (address: string) => {
		const at = now();
		const b = buckets.get(address) ?? { tokens: RATE_BURST, at };
		b.tokens = Math.min(
			RATE_BURST,
			b.tokens + ((at - b.at) / 1000) * RATE_PER_SEC,
		);
		b.at = at;
		buckets.set(address, b);
		if (buckets.size > 10_000) buckets.clear();
		if (b.tokens < 1) return false;
		b.tokens -= 1;
		return true;
	};

	const handler = (req: IncomingMessage, res: ServerResponse) => {
		void handle(req, res).catch(() => {
			if (!res.headersSent)
				send(res, 500, {
					error: { code: "internal", message: "Server error" },
				});
			else res.destroy();
		});
	};
	const server: Server = init.tls
		? createHttpsServer(
				{ cert: init.tls.cert, key: init.tls.key, minVersion: "TLSv1.2" },
				handler,
			)
		: createHttpServer(handler);
	// Close disallowed connections before TLS completes.
	server.on("connection", (socket) => {
		const peer = socket.remoteAddress ?? "";
		if (!connectionAllowed(peer, ranges(), settings.proxy)) socket.destroy();
	});
	server.on("clientError", (_e, socket) => socket.destroy());

	function send(
		res: ServerResponse,
		status: number,
		body: unknown,
		headers: Record<string, string> = {},
	): void {
		res.writeHead(status, {
			...SECURITY_HEADERS,
			"Content-Type": "application/json; charset=utf-8",
			"Cache-Control": "no-store",
			...headers,
		});
		res.end(JSON.stringify(body));
	}

	function sendError(
		res: ServerResponse,
		r: Extract<HostResponse, { ok: false }>,
		cookie: string[],
	) {
		const headers: Record<string, string> = {};
		if (r.retryAfterMs)
			headers["Retry-After"] = String(Math.ceil(r.retryAfterMs / 1000));
		if (cookie.length) res.setHeader("Set-Cookie", cookie);
		send(
			res,
			r.status,
			{
				error: {
					code: r.code,
					message: r.message,
					...(r.details ? { details: r.details } : {}),
					...(r.retryAfterMs ? { retryAfterMs: r.retryAfterMs } : {}),
				},
			},
			headers,
		);
	}

	async function readBody(
		req: IncomingMessage,
		limit: number,
	): Promise<Buffer | null> {
		const chunks: Buffer[] = [];
		let size = 0;
		for await (const chunk of req) {
			size += (chunk as Buffer).length;
			if (size > limit) return null;
			chunks.push(chunk as Buffer);
		}
		return Buffer.concat(chunks);
	}

	async function handle(
		req: IncomingMessage,
		res: ServerResponse,
	): Promise<void> {
		const peer = req.socket.remoteAddress ?? "";
		const forwarded = req.headers["x-forwarded-for"];
		const client = clientAddress(
			peer,
			Array.isArray(forwarded) ? forwarded.join(",") : forwarded,
			settings.proxy,
		);
		if (client.viaProxy && req.headers["x-forwarded-proto"] !== "https")
			return send(res, 400, {
				error: {
					code: "proxy-https-required",
					message: "The proxy must send X-Forwarded-Proto: https",
				},
			});
		if (!allowed(client.address, ranges()))
			return send(res, 403, {
				error: {
					code: "address-not-allowed",
					message: "This address may not use the admin remote",
				},
			});
		if (!rateOk(client.address))
			return send(
				res,
				429,
				{ error: { code: "rate-limited", message: "Too many requests" } },
				{ "Retry-After": "1" },
			);

		const secure = init.tls !== null || client.viaProxy;
		const cookieName = secure ? SECURE_COOKIE : PLAIN_COOKIE;
		const origin =
			client.viaProxy && settings.proxy
				? settings.proxy.publicOrigin
				: `${init.tls ? "https" : "http"}://${req.headers.host ?? ""}`;
		const url = new URL(req.url ?? "/", "http://admin.invalid");
		const ctx: RequestContext = {
			peer,
			address: client.address,
			viaProxy: client.viaProxy,
			userAgent: String(req.headers["user-agent"] ?? "").slice(0, 200),
			...(cookieOf(req) ? { sessionId: cookieOf(req)! } : {}),
		};
		const path = url.pathname;
		const method = req.method ?? "GET";

		if (path === "/healthz") {
			if (!settings.healthz || method !== "GET")
				return send(res, 404, {
					error: { code: "not-found", message: "Not found" },
				});
			const r = await link.request(
				{ ...ctx, sessionId: undefined },
				{ kind: "healthz" },
			);
			const status = r.ok ? (r.result as { status: string }).status : "down";
			return send(res, status === "down" ? 503 : 200, { status });
		}
		if (path === "/.well-known/change-password") {
			res.writeHead(302, {
				...SECURITY_HEADERS,
				Location: "/account/password",
			});
			return void res.end();
		}
		if (path.startsWith("/api/")) {
			const setCookie = (r: HostResponse): string[] => {
				if (r.ok && r.setSession)
					return [
						`${cookieName}=${r.setSession}; HttpOnly; SameSite=Strict; Path=/${secure ? "; Secure" : ""}`,
					];
				if (r.clearSession)
					return [
						`${cookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure ? "; Secure" : ""}`,
					];
				return [];
			};
			const reply = (r: HostResponse) => {
				const cookie = setCookie(r);
				if (!r.ok) return sendError(res, r, cookie);
				if (cookie.length) res.setHeader("Set-Cookie", cookie);
				if (r.download) {
					res.writeHead(200, {
						...SECURITY_HEADERS,
						"Content-Type": r.download.contentType,
						"Content-Disposition": `attachment; filename="${r.download.filename.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
						"Cache-Control": "no-store",
					});
					return void res.end(Buffer.from(r.download.body));
				}
				send(res, 200, { result: r.result ?? null });
			};

			if (method === "GET" && path === "/api/session")
				return reply(await link.request(ctx, { kind: "session" }));
			if (method === "GET" && path === "/api/events")
				return events(req, res, ctx, url);
			if (method === "GET" && path.startsWith("/api/download/")) {
				const op = DOWNLOADS[path.slice("/api/download/".length)];
				if (!op)
					return send(res, 404, {
						error: { code: "not-found", message: "Not found" },
					});
				const args = Object.fromEntries(
					[...url.searchParams].filter(([k]) =>
						["level", "scope", "text"].includes(k),
					),
				);
				return reply(await link.request(ctx, { kind: "op", op, args }));
			}
			if (method !== "POST")
				return send(
					res,
					405,
					{
						error: {
							code: "method-not-allowed",
							message: "Method not allowed",
						},
					},
					{ Allow: "GET, POST" },
				);
			// Cross-site protection: the right Origin and a header a form cannot send.
			if (
				req.headers.origin !== origin ||
				req.headers["x-skyhold-admin"] !== "1"
			)
				return send(res, 403, {
					error: { code: "cross-site", message: "Request refused" },
				});
			if (path === "/api/upload/backup") {
				const data = await readBody(req, MAX_UPLOAD);
				if (data === null)
					return send(res, 413, {
						error: {
							code: "too-large",
							message: "A backup file is at most 100 MB",
						},
					});
				return reply(
					await link.request(ctx, {
						kind: "upload",
						name: "backup",
						data: new Uint8Array(data),
					}),
				);
			}
			if (
				!/^application\/json\b/.test(String(req.headers["content-type"] ?? ""))
			)
				return send(res, 415, {
					error: { code: "json-required", message: "Send JSON" },
				});
			const raw = await readBody(req, JSON_LIMIT);
			if (raw === null)
				return send(res, 413, {
					error: { code: "too-large", message: "The request is too large" },
				});
			let body: Record<string, unknown>;
			try {
				body = raw.length ? JSON.parse(raw.toString("utf8")) : {};
				if (!body || typeof body !== "object" || Array.isArray(body))
					throw new Error();
			} catch {
				return send(res, 400, {
					error: { code: "bad-json", message: "The request is not valid JSON" },
				});
			}
			switch (path) {
				case "/api/login":
					return reply(
						await link.request(ctx, {
							kind: "login",
							username: body.username,
							password: body.password,
						}),
					);
				case "/api/logout":
					return reply(await link.request(ctx, { kind: "logout" }));
				case "/api/password":
					return reply(
						await link.request(ctx, {
							kind: "password",
							current: body.current,
							next: body.next,
						}),
					);
				case "/api/reauth":
					return reply(
						await link.request(ctx, {
							kind: "reauth",
							password: body.password,
						}),
					);
			}
			if (path === "/api/download/backup")
				return reply(
					await link.request(ctx, {
						kind: "op",
						op: "backup.export",
						args: body,
					}),
				);
			const op = /^\/api\/op\/([a-zA-Z]+\.[a-zA-Z]+)$/.exec(path)?.[1];
			if (op)
				return reply(await link.request(ctx, { kind: "op", op, args: body }));
			return send(res, 404, {
				error: { code: "not-found", message: "Not found" },
			});
		}
		if (method !== "GET" && method !== "HEAD")
			return send(res, 405, {
				error: { code: "method-not-allowed", message: "Method not allowed" },
			});
		return serveStatic(res, path, method === "HEAD");
	}

	async function serveStatic(res: ServerResponse, path: string, head: boolean) {
		const asset = path.startsWith("/assets/") || /\.[a-z0-9]+$/i.test(path);
		let file = asset ? resolveStatic(init.staticRoot, path) : null;
		if (asset && !file)
			return send(res, 404, {
				error: { code: "not-found", message: "Not found" },
			});
		// Every GUI route (/, /login, /account/password, /config …) is the single page.
		file ??= resolveStatic(init.staticRoot, "index.html")!;
		try {
			if (!(await stat(file)).isFile()) throw new Error();
			const body = await readFile(file);
			const hashed = path.startsWith("/assets/");
			res.writeHead(200, {
				...SECURITY_HEADERS,
				"Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
				"Cache-Control": hashed
					? "public, max-age=31536000, immutable"
					: "no-store",
			});
			res.end(head ? undefined : body);
		} catch {
			send(res, 404, { error: { code: "not-found", message: "Not found" } });
		}
	}

	async function events(
		req: IncomingMessage,
		res: ServerResponse,
		ctx: RequestContext,
		url: URL,
	) {
		const topics = (url.searchParams.get("watch") ?? "")
			.split(",")
			.filter((t): t is WatchTopic => t === "health" || t === "logs");
		let ended = false;
		let open = false;
		// Updates that arrive before the headers are written (the first snapshot) wait here.
		const early: string[] = [];
		const write = (chunk: string) =>
			open ? res.write(chunk) : early.push(chunk);
		const end = () => {
			if (ended) return;
			ended = true;
			clearInterval(ping);
			if (open) res.end();
		};
		const ping = setInterval(() => write(": ping\n\n"), SSE_PING_MS);
		const w = await link.watch(
			ctx,
			topics,
			(topic, data) => {
				if (!ended) write(`event: ${topic}\ndata: ${JSON.stringify(data)}\n\n`);
			},
			end,
		);
		if ("ok" in w) {
			clearInterval(ping);
			ended = true;
			return sendError(res, w as Extract<HostResponse, { ok: false }>, []);
		}
		res.writeHead(200, {
			...SECURITY_HEADERS,
			"Content-Type": "text/event-stream; charset=utf-8",
			"Cache-Control": "no-store",
			Connection: "keep-alive",
			// nginx passes events through unbuffered.
			"X-Accel-Buffering": "no",
		});
		open = true;
		res.write(": connected\n\n");
		for (const chunk of early.splice(0)) res.write(chunk);
		if (ended) res.end();
		req.on("close", () => {
			w.stop();
			end();
		});
	}

	return {
		server,
		listen: () =>
			new Promise<number>((resolveListen, reject) => {
				const onError = (error: NodeJS.ErrnoException) => {
					// A host without IPv6 cannot bind "::"; fall back to IPv4 only.
					if (error.code === "EAFNOSUPPORT" || error.code === "EADDRNOTAVAIL") {
						server.once("error", reject);
						server.listen(settings.port, "0.0.0.0", () =>
							resolveListen((server.address() as { port: number }).port),
						);
					} else reject(error);
				};
				server.once("error", onError);
				server.listen(
					{ port: settings.port, host: "::", ipv6Only: false },
					() => {
						server.off("error", onError);
						resolveListen((server.address() as { port: number }).port);
					},
				);
			}),
		close: () =>
			new Promise<void>((r) => {
				server.close(() => r());
				(
					server as { closeAllConnections?: () => void }
				).closeAllConnections?.();
			}),
	};
}

/** A HostLink straight to an AdminHost in the same process (tests, and `pnpm dev:admin`). */
export function directLink(host: {
	handle(ctx: RequestContext, req: HostRequest): Promise<HostResponse>;
	watch(
		ctx: RequestContext,
		topics: WatchTopic[],
		emit: (topic: WatchTopic, data: unknown) => void,
		end: () => void,
	): { stop(): void } | HostResponse;
}): HostLink {
	return {
		request: (ctx, req) => host.handle(ctx, req),
		watch: async (ctx, topics, onUpdate, onEnd) =>
			host.watch(ctx, topics, onUpdate, onEnd),
	};
}
