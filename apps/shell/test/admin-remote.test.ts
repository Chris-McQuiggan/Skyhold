import { LogBuffer, type AdminRemoteState } from "@skyhold/core";
import { afterEach, describe, expect, it } from "vitest";
import { adminSettings } from "../src/admin/config";
import type { AdminSection } from "../src/config-types";
import type { HostToServer, ServerToHost } from "../src/admin/protocol";
import { AdminRemote, type ServerProcess } from "../src/admin/remote";
import { harness, INITIAL, type Harness } from "./admin-helpers";

let h: Harness;
afterEach(() => h?.cleanup());

interface FakeProc extends ServerProcess {
	sent: HostToServer[];
	emit(m: ServerToHost): void;
	exit(code: number): void;
	killed: boolean;
}

function fakeProc(): FakeProc {
	const listeners: Array<(m: ServerToHost) => void> = [];
	const exits: Array<(c: number | null) => void> = [];
	const p: FakeProc = {
		sent: [],
		killed: false,
		post: (m) => void p.sent.push(m),
		onMessage: (l) => void listeners.push(l),
		onExit: (l) => void exits.push(l),
		kill: () => void (p.killed = true),
		emit: (m) => listeners.forEach((l) => l(m)),
		exit: (c) => exits.forEach((l) => l(c)),
	};
	return p;
}

async function setup(
	admin: AdminSection = { tls: "off" },
	env?: NodeJS.ProcessEnv,
) {
	h = await harness({ config: { admin }, ...(env ? { env } : {}) });
	const procs: FakeProc[] = [];
	const states: AdminRemoteState[] = [];
	const timers: Array<() => void> = [];
	const remote = new AdminRemote({
		host: h.host,
		settings: () => adminSettings(admin),
		launch: () => {
			const p = fakeProc();
			procs.push(p);
			return p;
		},
		staticRoot: "/nowhere",
		log: new LogBuffer().logger("admin"),
		report: (s) => states.push(s),
		env: { SKYHOLD_ADMIN_TLS_DIR: "/nonexistent" },
		setTimeout: (fn) => {
			timers.push(fn);
			return timers.length;
		},
		clearTimeout: () => {},
		now: () => h.clock.t,
	});
	return { remote, procs, states, timers };
}

describe("admin remote supervision", () => {
	it("stays off without a password, and never launches", async () => {
		const { remote, procs, states } = await setup({ tls: "off" }, {});
		remote.start();
		expect(procs).toHaveLength(0);
		expect(states.at(-1)).toEqual({
			state: "off",
			reason: "no-password",
			urls: [],
		});
	});

	it("reports a missing self-signed certificate without launching", async () => {
		const { remote, procs, states } = await setup({});
		remote.start();
		expect(procs).toHaveLength(0);
		expect(states.at(-1)).toMatchObject({
			state: "failing",
			reason: "certificate",
		});
	});

	it("starts, routes requests to the host, and reports on", async () => {
		const { remote, procs, states } = await setup();
		remote.start();
		const p = procs[0]!;
		expect(p.sent[0]).toMatchObject({ type: "init", init: { tls: null } });
		p.emit({ type: "listening", port: 8443 });
		expect(states.at(-1)).toMatchObject({ state: "on" });
		expect(states.at(-1)!.urls[0]).toMatch(/^http:\/\/.+:8443$/);
		p.emit({
			type: "request",
			id: 7,
			ctx: {
				peer: "127.0.0.1",
				address: "127.0.0.1",
				viaProxy: false,
				userAgent: "",
			},
			request: { kind: "login", username: "admin", password: INITIAL },
		});
		await new Promise((r) => setTimeout(r, 50));
		expect(p.sent.at(-1)).toMatchObject({
			type: "response",
			id: 7,
			response: { ok: true },
		});
	});

	it("restarts a crashed server with backoff, then stays failing", async () => {
		const { remote, procs, states, timers } = await setup();
		remote.start();
		for (let i = 0; i < 5; i++) {
			procs.at(-1)!.exit(1);
			if (i < 4) timers.shift()!();
		}
		expect(procs).toHaveLength(5);
		expect(timers).toHaveLength(0);
		expect(states.at(-1)).toMatchObject({
			state: "failing",
			reason: "crashed",
		});
		remote.restart();
		expect(procs).toHaveLength(6);
	});

	it("reports a port in use", async () => {
		const { remote, procs, states } = await setup();
		remote.start();
		procs[0]!.emit({ type: "failed", code: "EADDRINUSE", message: "in use" });
		expect(procs[0]!.killed).toBe(true);
		expect(states.at(-1)).toMatchObject({
			state: "failing",
			reason: "port-unavailable",
		});
	});
});
