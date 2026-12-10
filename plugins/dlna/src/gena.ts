/**
 * GENA eventing (DLNA plugin document "Integration", Eventing): SUBSCRIBE, renewal and
 * UNSUBSCRIBE, and NOTIFY with the evented variables. Events are moderated to at most one per
 * 200 ms per service. At most 64 subscriptions; each expires as granted (default 1800 s).
 * Callbacks must be `http` to an IPv4 address allowed to cast, so the hub never sends events
 * anywhere else.
 */
import { randomUUID } from "node:crypto";
import { checkedRequest } from "@skyhold/sdk/node-http";
import type { ServiceDef } from "./upnp";
import { escapeXml } from "./xml";

type ServiceId = ServiceDef["id"];

interface Subscription {
	sid: string;
	service: ServiceId;
	callback: URL;
	expiresAt: number;
	seq: number;
}

export const MAX_SUBSCRIPTIONS = 64;
export const DEFAULT_TIMEOUT_S = 1800;
const MODERATION_MS = 200;

export type Send = (
	callback: URL,
	headers: Record<string, string>,
	body: string,
) => Promise<void>;

const httpSend: Send = (callback, headers, body) =>
	new Promise((resolve) => {
		const req = checkedRequest(
			callback,
			{ method: "NOTIFY", headers, timeout: 5000 },
			(res) => {
				res.resume();
				resolve();
			},
		);
		req.on("timeout", () => req.destroy());
		req.on("error", () => resolve());
		req.end(body);
	});

export function propertySet(vars: Record<string, string>): string {
	const props = Object.entries(vars)
		.map(([k, v]) => `<e:property><${k}>${escapeXml(v)}</${k}></e:property>`)
		.join("");
	return `<?xml version="1.0" encoding="utf-8"?>
<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0">${props}</e:propertyset>`;
}

export interface GenaOptions {
	/** The evented variables of a service now. */
	variables(service: ServiceId): Record<string, string>;
	/** Whether a callback address may receive events (an allowed sender). */
	callbackAllowed(address: string): boolean;
	send?: Send;
	now?: () => number;
}

export type SubscribeResult =
	{ ok: true; sid: string; timeoutS: number } | { ok: false; status: number };

export class Gena {
	private readonly subs = new Map<string, Subscription>();
	private readonly timers = new Map<ServiceId, ReturnType<typeof setTimeout>>();
	private readonly lastSent = new Map<ServiceId, number>();
	private readonly send: Send;
	private readonly now: () => number;

	constructor(private readonly o: GenaOptions) {
		this.send = o.send ?? httpSend;
		this.now = o.now ?? Date.now;
	}

	count(): number {
		this.sweep();
		return this.subs.size;
	}

	/** SUBSCRIBE: a new subscription (CALLBACK, NT) or a renewal (SID). */
	subscribe(
		service: ServiceId,
		headers: { callback?: string; nt?: string; sid?: string; timeout?: string },
	): SubscribeResult {
		this.sweep();
		const timeoutS = parseTimeout(headers.timeout);
		if (headers.sid) {
			if (headers.callback || headers.nt) return { ok: false, status: 400 };
			const s = this.subs.get(headers.sid);
			if (!s || s.service !== service) return { ok: false, status: 412 };
			s.expiresAt = this.now() + timeoutS * 1000;
			return { ok: true, sid: s.sid, timeoutS };
		}
		if (headers.nt !== "upnp:event") return { ok: false, status: 412 };
		const urls = /<([^>]+)>/.exec(headers.callback ?? "")?.[1];
		let callback: URL;
		try {
			callback = new URL(urls ?? "");
		} catch {
			return { ok: false, status: 412 };
		}
		if (
			callback.protocol !== "http:" ||
			!this.o.callbackAllowed(callback.hostname)
		)
			return { ok: false, status: 412 };
		if (this.subs.size >= MAX_SUBSCRIPTIONS) return { ok: false, status: 503 };
		const sid = `uuid:${randomUUID()}`;
		this.subs.set(sid, {
			sid,
			service,
			callback,
			expiresAt: this.now() + timeoutS * 1000,
			seq: 0,
		});
		// The initial event carries every evented variable, after the response has gone out.
		setTimeout(() => void this.deliver(this.subs.get(sid)), 0);
		return { ok: true, sid, timeoutS };
	}

	unsubscribe(service: ServiceId, sid: string | undefined): number {
		const s = sid ? this.subs.get(sid) : undefined;
		if (!s || s.service !== service) return 412;
		this.subs.delete(s.sid);
		return 200;
	}

	/** A service's evented state changed: notify its subscribers, at most every 200 ms. */
	changed(service: ServiceId): void {
		if (this.timers.has(service)) return;
		const wait = Math.max(
			0,
			(this.lastSent.get(service) ?? 0) + MODERATION_MS - this.now(),
		);
		this.timers.set(
			service,
			setTimeout(() => {
				this.timers.delete(service);
				this.lastSent.set(service, this.now());
				this.sweep();
				for (const s of this.subs.values())
					if (s.service === service) void this.deliver(s);
			}, wait),
		);
	}

	private async deliver(s: Subscription | undefined): Promise<void> {
		if (!s) return;
		const seq = s.seq;
		s.seq = s.seq >= 0xffffffff ? 1 : s.seq + 1;
		await this.send(
			s.callback,
			{
				"Content-Type": 'text/xml; charset="utf-8"',
				NT: "upnp:event",
				NTS: "upnp:propchange",
				SID: s.sid,
				SEQ: String(seq),
			},
			propertySet(this.o.variables(s.service)),
		);
	}

	private sweep(): void {
		const at = this.now();
		for (const [sid, s] of this.subs)
			if (s.expiresAt <= at) this.subs.delete(sid);
	}

	stop(): void {
		for (const t of this.timers.values()) clearTimeout(t);
		this.timers.clear();
		this.subs.clear();
	}
}

function parseTimeout(header: string | undefined): number {
	const m = /^Second-(\d+)$/i.exec((header ?? "").trim());
	const n = m ? Number(m[1]) : DEFAULT_TIMEOUT_S;
	return Math.min(Math.max(n, 60), 86_400);
}
