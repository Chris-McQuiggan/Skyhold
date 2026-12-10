/**
 * Connects the MQTT bridge to a broker with mqtt.js (MQTT 5). A separate entry point
 * (`@skyhold/core/mqtt`), so the rest of the core does not load the client library.
 *
 * Credentials are passed in by the host and never logged or persisted here; where they are
 * stored is decided by ADR-014.
 */

import mqtt from "mqtt";
import { MqttBridge, type MqttBridgeOptions } from "./bridge";

export interface MqttConnection {
	url: string;
	username?: string;
	password?: string;
	/** Defaults to `skyhold-<instanceId>`. */
	clientId?: string;
	/** Accept only certificates from these CAs (PEM), for a broker with a private CA. */
	ca?: string;
}

export function connectMqttBridge(
	connection: MqttConnection,
	options: Omit<MqttBridgeOptions, "client">,
): MqttBridge {
	const client = mqtt.connect(connection.url, {
		protocolVersion: 5,
		clientId: connection.clientId ?? `skyhold-${options.instanceId}`,
		...(connection.username !== undefined
			? { username: connection.username }
			: {}),
		...(connection.password !== undefined
			? { password: connection.password }
			: {}),
		...(connection.ca !== undefined ? { ca: connection.ca } : {}),
		will: {
			...MqttBridge.will(options.instanceId, options.baseTopic),
			payload: Buffer.from("offline"),
		},
		reconnectPeriod: 5_000,
		connectTimeout: 10_000,
		clean: true,
	});
	client.on("error", (error) =>
		options.log.warn("MQTT connection error", { message: error.message }),
	);
	const bridge = new MqttBridge({
		...options,
		client,
	});
	bridge.start();
	return bridge;
}
