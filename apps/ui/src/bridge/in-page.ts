/**
 * Development harness: runs the headless core inside the page when there is no Electron shell.
 * Data lives in memory only. Elements without a capability provider are shown as placeholders
 * so the layout can be worked on without plugins. Fake providers run in-process for
 * the capabilities whose widgets need something to show.
 */

import {
	BridgeClient,
	createCore,
	createPortPair,
	inProcessLauncher,
} from "@skyhold/core";
import { fakeAssistantPlugin, fakeSatellite } from "../dev/fake-assistant";
import { fakeLightsPlugin } from "../dev/fake-lights";
import { fakeListsPlugin } from "../dev/fake-lists";
import { fakeRecipesPlugin } from "../dev/fake-recipes";
import { fakeRemindersPlugin } from "../dev/fake-reminders";

const FAKES = {
	"dev-assistant": () => fakeAssistantPlugin(),
	"dev-lights": () => fakeLightsPlugin(),
	"dev-lists": () => fakeListsPlugin(),
	"dev-recipes": () => fakeRecipesPlugin(),
	"dev-reminders": () => fakeRemindersPlugin(),
};

export function createInPageCore(): BridgeClient {
	const core = createCore({
		instanceId: "dev-browser",
		layout: { showUnprovidedElements: true },
		pluginLauncher: inProcessLauncher(FAKES),
		logSink: (entry) => {
			if (entry.level === "warn" || entry.level === "error")
				console[entry.level](
					`[${entry.scope}] ${entry.message}`,
					entry.data ?? "",
				);
		},
	});
	core.start();
	for (const id of Object.keys(FAKES))
		core.plugins.add({
			instanceId: id,
			pluginId: id,
			entry: "in-process",
			settings: {},
			credentials: {},
			grants: [],
			dataDir: "",
		});
	fakeSatellite(core);
	core.wifi.set(
		{ ssid: "Example Guest", security: "wpa", hidden: false },
		"not-a-real-password",
	);
	const [server, client] = createPortPair();
	core.connect(server, "ui");
	(globalThis as { __skyholdCore?: unknown }).__skyholdCore = core;
	return new BridgeClient(client);
}
