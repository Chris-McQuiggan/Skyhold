import type { WifiNetwork } from "@skyhold/core";

const escape = (s: string) => s.replace(/[\\;,:"]/g, "\\$&");

/** The text phones read as "join this network" (the WIFI: format of ZXing, iOS and Android). */
export function wifiPayload(
	network: WifiNetwork,
	password: string | null,
): string {
	const secured = network.security === "wpa";
	return [
		`WIFI:T:${secured ? "WPA" : "nopass"}`,
		`S:${escape(network.ssid)}`,
		...(secured ? [`P:${escape(password ?? "")}`] : []),
		...(network.hidden ? ["H:true"] : []),
		";",
	].join(";");
}
