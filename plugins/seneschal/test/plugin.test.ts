import { createCore, inProcessLauncher, type Core } from "@skyhold/core";
import type {
	PluginContext,
	PluginDefinition,
	VoiceResult,
	VoiceState,
} from "@skyhold/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import manifest from "../package.json";
import { ACTIONS } from "../src/actions";
import { TIMES, type Times } from "../src/connection";
import { createSeneschalPlugin, VERSION } from "../src/plugin";
import { fakeSeneschal, TOKEN, type FakeSeneschal } from "./fake-seneschal";

const EVERY = manifest.skyhold.commandRequests;
const ui = { channel: "ui", source: "ui" } as const;
/** The waits between attempts and updates, short enough for a test. */
const QUICK: Partial<Times> = { backoff: () => 30, betweenUpdatesMs: 20 };

let cleanup: Array<() => unknown> = [];
afterEach(async () => {
	const last = cleanup.reverse();
	cleanup = [];
	for (const f of last) await f();
});

/** A Seneschal that must be sent nothing wrong before its test is over. */
async function seneschalHere(): Promise<FakeSeneschal> {
	const seneschal = await fakeSeneschal();
	cleanup.push(async () => {
		await seneschal.close();
		expect(seneschal.problems).toEqual([]);
	});
	return seneschal;
}

/** A source of photos, lists and calendars, so that their apps are set up. */
const library = (): PluginDefinition => ({
	pluginId: "library",
	version: "1",
	provides: ["photos", "lists", "calendar.events"],
	start() {},
});

/** A phone that plays a song on the hub. */
function phone() {
	let ctx: PluginContext | undefined;
	return {
		definition: (): PluginDefinition => ({
			pluginId: "phone",
			version: "1",
			provides: [],
			kinds: ["cast-target"],
			start(c) {
				ctx = c;
			},
		}),
		play() {
			ctx!.cast.load({
				ref: "song",
				mediaClass: "audio",
				title: "Private song",
				sender: "Private phone",
			});
			ctx!.cast.transport({ action: "play" });
		},
	};
}

const TYPE_NAMES: Record<string, string> = {
	agenda: "Calendar",
	draw: "Draw",
	lists: "Lists",
	photos: "Photos",
};

async function start(
	seneschal: FakeSeneschal,
	{
		allowed = EVERY,
		settings = seneschal.settings as object,
		token = TOKEN,
		times = QUICK,
	}: {
		allowed?: string[];
		settings?: object;
		token?: string;
		times?: Partial<Times>;
	} = {},
) {
	const logged: unknown[] = [];
	const caller = phone();
	const core = createCore({
		instanceId: "kitchen-hub.example",
		logSink: (entry) => logged.push(entry),
		pluginLauncher: inProcessLauncher({
			library,
			phone: caller.definition,
			seneschal: () => createSeneschalPlugin(times),
		}),
		widgetTypeName: (type) => TYPE_NAMES[type],
	});
	core.start();
	cleanup.push(() => core.stop());
	const add = (pluginId: string, more: object = {}) =>
		core.plugins.add({
			instanceId: pluginId,
			pluginId,
			entry: "in-process",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: "",
			...more,
		});
	add("library");
	add("phone");
	await wait(20);
	add("seneschal", {
		settings,
		credentials: token ? { token } : {},
		grants: allowed,
	});
	const health = () => {
		const { status, messages } = core.state.get(
			"plugins.instances.seneschal",
		) as { status: string; messages?: Array<{ key: string }> };
		return [status, messages?.[0]?.key];
	};
	const open = async (configured: string, zone = "adult") => {
		const r = await core.invoke<{ widgetId: string }>(
			"widget.open",
			{ configured, target: { zone } },
			ui,
		);
		if (r.status !== "ok") throw new Error("not opened");
		return r.value.widgetId;
	};
	const apps = () => core.widgets.openApps().map((w) => w.configured ?? w.type);
	return { core, logged, health, open, apps, play: caller.play };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Wait for something to be so. */
const until = (check: () => void) =>
	vi.waitFor(check, { timeout: 3000, interval: 5 });
const connected = (seneschal: FakeSeneschal) =>
	until(() => expect(seneschal.ready()).toBe(true));
const hold = (core: Core, widgetId: string) =>
	core.invoke("widget.hold", { widgetId, holds: true }, ui);
const own = (key: string) => `plugins.seneschal.health.${key}`;

describe("what Seneschal is told", () => {
	it("who the panel is, what it can do and its apps by name, once it is welcome", async () => {
		const seneschal = await seneschalHere();
		const { core, health } = await start(seneschal);
		await connected(seneschal);
		expect(seneschal.asked).toEqual([`Bearer ${TOKEN}`]);
		expect(seneschal.hellos).toEqual([
			{
				protocols: ["0.2"],
				instance: "kitchen-hub-example",
				namespace: "skyhold",
				capabilities: ["display"],
				software: `Skyhold, plugin ${VERSION}`,
			},
		]);
		expect([...seneschal.commands.keys()].sort()).toEqual(
			Object.keys(ACTIONS).sort(),
		);
		expect(seneschal.apps).toEqual([
			{ value: "photos", names: ["Photos"] },
			{ value: "agenda", names: ["Calendar"] },
			{ value: "lists", names: ["Lists"] },
			{ value: "draw", names: ["Draw"] },
		]);
		expect(Object.keys(seneschal.unavailable)).toContain("core.app.close");
		expect(health()).toEqual(["ok", undefined]);
		// Only what changed is sent again.
		core.settings.update({
			widgets: [{ id: "photos", type: "photos", name: "Frames" }],
		});
		await until(() =>
			expect(seneschal.apps[0]!.names).toEqual(["Frames", "Photos"]),
		);
		expect(seneschal.updates.slice(3)).toEqual(["lists.update"]);
	});

	it("only what this instance may do", async () => {
		const seneschal = await seneschalHere();
		const { core } = await start(seneschal, { allowed: ["media.pause"] });
		await connected(seneschal);
		expect([...seneschal.commands.keys()]).toEqual(["core.media.pause"]);
		expect(seneschal.apps).toEqual([]);
		// It says itself that it cannot, if it is asked all the same.
		await expect(
			seneschal.ask("core.app.open", { app: "lists" }),
		).resolves.toEqual({ status: "refused", outcome: "skyhold.not_allowed" });
		expect(core.widgets.openApps()).toEqual([]);
	});

	it("never which app is open, what plays or from whom, nor the pairing", async () => {
		const seneschal = await seneschalHere();
		const { core, logged, open, play } = await start(seneschal);
		await connected(seneschal);
		const since = (from: number) =>
			seneschal.received.slice(from).map((text) => {
				const { method, params } = JSON.parse(text) as {
					method: string;
					params: { seq?: number };
				};
				delete params.seq;
				return [method, params];
			});
		const from = seneschal.received.length;
		await open("lists");
		await until(() =>
			expect(seneschal.unavailable).not.toHaveProperty(["core.app.close"]),
		);
		const withLists = since(from);
		await core.invoke("layout.apply", { layoutId: "ambient" }, ui);
		await until(() =>
			expect(seneschal.unavailable).toHaveProperty(["core.app.close"]),
		);
		const then = seneschal.received.length;
		await open("agenda");
		await until(() =>
			expect(seneschal.unavailable).not.toHaveProperty(["core.app.close"]),
		);
		expect(since(then)).toEqual(withLists);
		play();
		await until(() =>
			expect(seneschal.unavailable).not.toHaveProperty(["core.media.pause"]),
		);
		expect(seneschal.received.join()).not.toMatch(/Private/);
		expect(seneschal.received.join() + JSON.stringify(logged)).not.toContain(
			TOKEN,
		);
	});
});

describe("asking the panel", () => {
	it("opens an app beside one in use, says when there is no place, and closes one", async () => {
		const seneschal = await seneschalHere();
		const { core, open, apps } = await start(seneschal);
		await connected(seneschal);
		await hold(core, await open("lists"));
		expect(await seneschal.ask("core.app.open", { app: "agenda" })).toEqual({
			status: "done",
			outcome: "core.app.opened",
			facts: { app: "Calendar" },
		});
		expect(apps().sort()).toEqual(["agenda", "lists"]);
		await hold(core, await open("agenda", "shared"));
		expect(await seneschal.ask("core.app.open", { app: "photos" })).toEqual({
			status: "refused",
			outcome: "core.screen.in_use",
		});
		expect(await seneschal.ask("core.app.open", { app: "gone" })).toEqual({
			status: "refused",
			outcome: "core.app.unknown",
			facts: { app: "gone" },
		});
		expect(await seneschal.ask("core.app.close", { app: "lists" })).toEqual({
			status: "done",
			outcome: "core.app.closed",
			facts: { app: "Lists" },
		});
		expect(await seneschal.ask("core.app.close", { app: "lists" })).toEqual({
			status: "passed",
			outcome: "core.app.not_open",
			facts: { app: "Lists" },
		});
		expect(await seneschal.ask("core.app.close")).toMatchObject({
			facts: { app: "Calendar" },
		});
		expect(await seneschal.ask("core.app.close")).toEqual({
			status: "passed",
			outcome: "core.app.none_open",
		});
	});

	it("goes home, whatever is open", async () => {
		const seneschal = await seneschalHere();
		const { open, apps } = await start(seneschal);
		await connected(seneschal);
		await open("lists");
		expect(await seneschal.ask("core.screen.home")).toEqual({
			status: "shown",
		});
		expect(apps()).toEqual([]);
	});

	it("controls what the hub plays, and passes it on when that is nothing", async () => {
		const seneschal = await seneschalHere();
		const { core, play } = await start(seneschal);
		await connected(seneschal);
		const nothing = { status: "passed", outcome: "core.media.nothing_playing" };
		expect(await seneschal.ask("core.media.pause")).toEqual(nothing);
		expect(await seneschal.ask("core.volume.up")).toEqual(nothing);
		play();
		await until(() =>
			expect(seneschal.unavailable).not.toHaveProperty(["core.volume.up"]),
		);
		const volume = core.audioOutput.mediaVolume();
		expect(await seneschal.ask("core.volume.down", { percent: 5 })).toEqual({
			status: "done",
		});
		expect(core.audioOutput.mediaVolume()).toBe(volume - 5);
		expect(await seneschal.ask("core.media.next")).toEqual({
			status: "refused",
			outcome: "core.media.cannot_skip",
		});
		expect(await seneschal.ask("core.media.pause")).toEqual({ status: "done" });
		await until(() =>
			expect(seneschal.unavailable).toHaveProperty(["core.media.pause"]),
		);
		// What was paused is there to be carried on with.
		expect(seneschal.unavailable).not.toHaveProperty(["core.media.resume"]);
		expect(await seneschal.ask("core.media.resume")).toEqual({
			status: "done",
		});
		await until(() =>
			expect(seneschal.unavailable).not.toHaveProperty(["core.media.pause"]),
		);
		expect(await seneschal.ask("core.media.resume")).toEqual({
			status: "passed",
			outcome: "core.media.nothing_paused",
		});
	});

	it("quiets the doorbell and a timer", async () => {
		const seneschal = await seneschalHere();
		const { core } = await start(seneschal);
		await connected(seneschal);
		expect(await seneschal.ask("core.sound.silence")).toEqual({
			status: "passed",
			outcome: "core.sound.nothing_sounding",
		});
		const sounds = () =>
			until(() =>
				expect(seneschal.unavailable).not.toHaveProperty([
					"core.sound.silence",
				]),
			);
		await core.invoke(
			"notify.raise",
			{ key: "doorbell", urgency: "interrupt", title: "Front door" },
			ui,
		);
		await sounds();
		expect(await seneschal.ask("core.sound.silence")).toEqual({
			status: "done",
			outcome: "core.sound.silenced",
		});
		await until(() =>
			expect(seneschal.unavailable).toHaveProperty(["core.sound.silence"]),
		);
		await core.invoke("timer.start", { durationMs: 1000 }, ui);
		await sounds();
		expect(await seneschal.ask("core.sound.silence")).toEqual({
			status: "done",
			outcome: "core.sound.stopped",
		});
		expect(core.state.get("timers.items")).toEqual({});
	});

	it("knows nothing else, and says so", async () => {
		const seneschal = await seneschalHere();
		const { apps } = await start(seneschal);
		await connected(seneschal);
		for (const id of ["core.camera.show", "constructor", "core.screen.off"])
			await expect(seneschal.ask(id)).rejects.toThrow(`No command ${id}`);
		expect(apps()).toEqual([]);
	});
});

describe("the connection", () => {
	it("is made again when it is lost, and Seneschal is told everything again", async () => {
		const seneschal = await seneschalHere();
		const { health, open } = await start(seneschal);
		await connected(seneschal);
		seneschal.drop();
		await until(() => expect(health()[0]).toBe("degraded"));
		expect(health()[1]).toMatch(/reconnecting$/);
		await open("lists");
		await connected(seneschal);
		expect(health()).toEqual(["ok", undefined]);
		expect(seneschal.asked).toHaveLength(2);
		expect(seneschal.updates).toEqual([
			"commands.update",
			"lists.update",
			"commands.availability",
		]);
		expect(seneschal.apps).toHaveLength(4);
		expect(await seneschal.ask("core.app.close")).toMatchObject({
			status: "done",
		});
	});

	it("is tried again until Seneschal is there", async () => {
		const seneschal = await seneschalHere();
		const settings = { ...seneschal.settings };
		const port = Number(new URL(settings.url).port);
		await seneschal.close();
		const attempts: number[] = [];
		const { health } = await start(seneschal, {
			settings,
			times: {
				...QUICK,
				backoff: (attempt) => (attempts.push(attempt), 30),
			},
		});
		await until(() => expect(attempts).toEqual([0, 1, 2]));
		expect(health()[0]).toBe("degraded");
		expect(health()[1]).toMatch(/unavailable$/);
		await seneschal.listen(port);
		await connected(seneschal);
		expect(health()).toEqual(["ok", undefined]);
		// Each wait begins at the start again.
		attempts.length = 0;
		seneschal.drop();
		await until(() => expect(attempts).toEqual([0]));
		await connected(seneschal);
	});

	it("waits longer each time, up to a minute", () => {
		expect([0, 1, 2, 5, 6, 20].map(TIMES.backoff)).toEqual([
			1000, 2000, 4000, 32_000, 60_000, 60_000,
		]);
	});

	it("ends with the plugin, for good", async () => {
		const seneschal = await seneschalHere();
		const { core } = await start(seneschal);
		await connected(seneschal);
		await core.plugins.remove("seneschal");
		await until(() => expect(seneschal.connections()).toBe(0));
		await wait(100);
		expect(seneschal.asked).toHaveLength(1);
	});

	it("is not tried again once the pairing is revoked", async () => {
		const seneschal = await seneschalHere();
		const { health } = await start(seneschal, { token: "revoked-since" });
		await until(() => expect(health()).toEqual(["down", own("revoked")]));
		await wait(100);
		expect(seneschal.asked).toEqual(["Bearer revoked-since"]);
		expect(seneschal.hellos).toEqual([]);
	});

	it("sends a server with another certificate nothing at all", async () => {
		const seneschal = await seneschalHere();
		const other = await seneschalHere();
		const { health } = await start(seneschal, {
			settings: {
				url: seneschal.settings.url,
				fingerprint: other.settings.fingerprint,
			},
		});
		await until(() =>
			expect(health()).toEqual(["down", own("otherCertificate")]),
		);
		await wait(100);
		expect(seneschal.asked).toEqual([]);
		expect(seneschal.connections()).toBe(0);
	});

	it.each([
		[["0.3", "0.10", "0.9"], "updateSkyhold", "0.10"],
		[["0.1"], "updateSeneschal", "0.1"],
	])(
		"says which to update when Seneschal speaks %j",
		async (protocols, key, theirs) => {
			const seneschal = await seneschalHere();
			seneschal.refuse = {
				code: -32001,
				message: "No version in common",
				data: { protocols },
			};
			const { core, health } = await start(seneschal);
			await until(() => expect(health()).toEqual(["down", own(key)]));
			expect(core.state.get("plugins.instances.seneschal")).toMatchObject({
				messages: [{ params: { theirs, ours: "0.2" } }],
			});
			await wait(100);
			expect(seneschal.asked).toHaveLength(1);
		},
	);

	it("waits while another has this pairing, and says what else was refused", async () => {
		const seneschal = await seneschalHere();
		seneschal.refuse = { code: -32002, message: "Connected already" };
		const { core, health } = await start(seneschal);
		await until(() =>
			expect(health()).toEqual(["degraded", own("alreadyConnected")]),
		);
		seneschal.refuse = { code: -32600, message: "Say hello first" };
		await until(() =>
			expect(core.state.get("plugins.instances.seneschal")).toMatchObject({
				status: "degraded",
				reason: "Seneschal answered something unexpected: Say hello first",
			}),
		);
		seneschal.refuse = null;
		await connected(seneschal);
		expect(health()).toEqual(["ok", undefined]);
	});

	it("needs a pairing, and one that can be used", async () => {
		const seneschal = await seneschalHere();
		const { health } = await start(seneschal, { settings: {} });
		await until(() => expect(health()).toEqual(["down", own("notPaired")]));
		const again = await start(seneschal, { token: "" });
		await until(() =>
			expect(again.health()).toEqual(["down", own("notPaired")]),
		);
		const broken = await start(seneschal, {
			settings: { ...seneschal.settings, fingerprint: "AB:CD" },
		});
		await until(() => expect(broken.health()[0]).toBe("down"));
		expect(broken.health()[1]).toMatch(/settings$/);
		expect(seneschal.asked).toEqual([]);
	});

	it("goes on when Seneschal does not take an update, and tells it again with the next", async () => {
		const seneschal = await seneschalHere();
		seneschal.refuseUpdate = { code: -32602, message: "Not like that" };
		const { logged, health, open } = await start(seneschal);
		await until(() =>
			expect(JSON.stringify(logged)).toContain("did not take an update"),
		);
		expect(health()).toEqual(["ok", undefined]);
		expect(seneschal.commands.size).toBe(0);
		seneschal.refuseUpdate = null;
		await open("lists");
		await connected(seneschal);
	});
});

describe("with a hub that the test plays", () => {
	const IDLE: VoiceState = {
		commands: ["media.pause"],
		media: { playing: false, paused: false, muted: false },
	};

	async function alone(
		times: Partial<Times>,
		invoke: () => Promise<VoiceResult> = async () => ({ status: "ok" }),
	) {
		const seneschal = await seneschalHere();
		let hear: (state: VoiceState) => void = () => {};
		const plugin = createSeneschalPlugin({ ...QUICK, ...times });
		const logged: unknown[] = [];
		await plugin.start({
			instanceId: "seneschal",
			hubId: "",
			settings: seneschal.settings,
			credentials: { token: TOKEN },
			health: () => {},
			log: (...entry: unknown[]) => logged.push(entry),
			voice: { invoke, onState: (listener) => (hear = listener) },
		} as Partial<PluginContext> as PluginContext);
		cleanup.push(() => plugin.stop!());
		return { seneschal, hear: (state: VoiceState) => hear(state), logged };
	}

	it("tells nothing before the hub has, and then all of it", async () => {
		const { seneschal, hear } = await alone({});
		await until(() => expect(seneschal.connected()).toBe(true));
		await wait(60);
		expect(seneschal.updates).toEqual([]);
		await expect(seneschal.ask("core.media.pause")).rejects.toThrow();
		hear(IDLE);
		await connected(seneschal);
		// Without a name of its own, any hub is called the same.
		expect(seneschal.hellos[0]).toMatchObject({ instance: "skyhold" });
	});

	it("keeps to what Seneschal takes, however often something changes", async () => {
		// Three updates a round at the most, and Seneschal takes ten a second.
		expect((3 * 1000) / TIMES.betweenUpdatesMs).toBeLessThan(10);
		const { seneschal, hear } = await alone({ betweenUpdatesMs: 100 });
		hear(IDLE);
		await connected(seneschal);
		const before = seneschal.updates.length;
		const started = performance.now();
		// Another name each time, so that every round has something to tell.
		const name = (i: number) => `Recipes ${i}`;
		for (let i = 0; i < 40; i++) {
			hear({ ...IDLE, apps: [{ id: "recipes", names: [name(i)] }] });
			await wait(10);
		}
		// It has how things ended.
		await until(() =>
			expect(seneschal.apps).toEqual([{ value: "recipes", names: [name(39)] }]),
		);
		const rounds = seneschal.updates.length - before;
		expect(rounds).toBeGreaterThan(1);
		// One at once at the most, and one after each wait.
		expect(rounds).toBeLessThanOrEqual(2 + (performance.now() - started) / 100);
	});

	it("answers in time when the hub takes long, and when it fails", async () => {
		let settle: (result: VoiceResult) => void = () => {};
		const slow = await alone(
			{ answerWithinMs: 50 },
			() => new Promise((resolve) => (settle = resolve)),
		);
		slow.hear(IDLE);
		await connected(slow.seneschal);
		expect(await slow.seneschal.ask("core.media.pause")).toEqual({
			status: "shown",
		});
		settle({ status: "ok" });
		const failing = await alone({}, () =>
			Promise.reject(new Error("The hub is stopping")),
		);
		failing.hear(IDLE);
		await connected(failing.seneschal);
		expect(await failing.seneschal.ask("core.media.pause")).toEqual({
			status: "refused",
			outcome: "skyhold.failed",
		});
		expect(JSON.stringify(failing.logged)).toContain("The hub is stopping");
	});
});
