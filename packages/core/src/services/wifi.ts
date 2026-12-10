/**
 * The guest Wi-Fi network the panel shows as a QR code (design 7.4). The administrator sets it;
 * the shell supplies it from config.jsonc and the credential store. `settings.wifi` says which
 * network, never its password: that leaves the core only as the result of `wifi.reveal`, which is
 * UI-only, so MQTT, plugins and state mirrors never see it.
 */
import { CommandError, type CommandRegistry } from "../commands/registry";
import type { StateTree } from "../state";

export interface WifiNetwork {
	ssid: string;
	/** `wpa` is WPA2 or WPA3 personal; `open` has no password. */
	security: "wpa" | "open";
	/** The network does not broadcast its name. */
	hidden: boolean;
}

/** `settings.wifi`: null until a network is set, with its password unless it is open. */
export type WifiState = WifiNetwork | null;

export class WifiService {
	private password: string | null = null;

	constructor(private readonly state: StateTree) {
		this.state.set("settings.wifi", null);
	}

	/** Set by the shell only. Without the password it needs, the network is not offered. */
	set(network: WifiNetwork | null, password?: string): void {
		const ready = !!network && (network.security === "open" || !!password);
		this.password =
			ready && network.security === "wpa" ? (password ?? null) : null;
		// Cleared first, so an open code is drawn again when only the password changed.
		this.state.set("settings.wifi", null);
		if (ready) this.state.set("settings.wifi", network satisfies WifiState);
	}

	registerCommands(registry: CommandRegistry): void {
		registry.register<Record<string, never>, { password: string | null }>({
			commandId: "wifi.reveal",
			exposure: ["ui"],
			args: { type: "object", additionalProperties: false, properties: {} },
			handler: () => {
				if (!this.state.get("settings.wifi"))
					throw new CommandError("not-set", "No Wi-Fi network is set");
				return { password: this.password };
			},
		});
	}
}
