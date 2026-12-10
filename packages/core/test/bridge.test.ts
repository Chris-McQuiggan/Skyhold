import type { CurrentLayout } from "../src/layout/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BridgeClient, createPortPair } from "../src/bridge/client";
import { createCore } from "../src/core";

afterEach(() => vi.useRealTimers());

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("bridge", () => {
	it("subscribes to state, invokes commands and receives events", async () => {
		const core = createCore({ logSink: () => {}, instanceId: "kitchen" });
		core.start();
		const [server, clientPort] = createPortPair();
		core.connect(server, "ui");
		const client = new BridgeClient(clientPort);
		const values: unknown[] = [];
		client.subscribe("layout.current", (v) =>
			values.push((v as CurrentLayout).bands.at(-1)!.id),
		);
		const events: string[] = [];
		client.onEvent((e) => events.push(e.type));
		await tick();
		expect(client.instanceId).toBe("kitchen");
		expect(values).toEqual(["shared"]);

		const result = await client.invoke("widget.open", {
			type: "recipes",
			target: { zone: "adult" },
		});
		await tick();
		expect(result.status).toBe("ok");
		expect(values.at(-1)).toBe("app-adult");
		expect(events).toContain("widget.opened");
		core.stop();
	});

	it("uses the channel fixed by the host, not one the client claims", async () => {
		const core = createCore({ logSink: () => {} });
		const [server, clientPort] = createPortPair();
		core.connect(server, "mqtt", "mqtt:test");
		const client = new BridgeClient(clientPort);
		const result = await client.invoke("layout.edit", {
			active: true,
			channel: "ui",
		});
		expect(result).toMatchObject({ status: "rejected" });
		core.stop();
	});
});
