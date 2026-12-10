/**
 * SOAP 1.1 for UPnP control (DLNA plugin document "Integration"): parse an action call from the
 * request body and SOAPACTION header, and write responses and UPnP faults.
 */
import { child, parseXml, escapeXml, XmlError } from "./xml";

export const MAX_SOAP_BYTES = 64 * 1024;

export interface SoapCall {
	serviceType: string;
	action: string;
	args: Record<string, string>;
}

export class UpnpError extends Error {
	constructor(
		readonly code: number,
		message: string,
	) {
		super(message);
		this.name = "UpnpError";
	}
}

/** Parse `"urn:...:service:AVTransport:1#Play"` and the envelope's action element. */
export function parseSoap(
	body: string,
	soapAction: string | undefined,
): SoapCall {
	const header = (soapAction ?? "").trim().replace(/^"|"$/g, "");
	const hash = header.lastIndexOf("#");
	if (hash < 0) throw new UpnpError(401, "Invalid Action");
	const serviceType = header.slice(0, hash);
	const action = header.slice(hash + 1);
	let envelope;
	try {
		envelope = parseXml(body, MAX_SOAP_BYTES);
	} catch (error) {
		throw new UpnpError(
			402,
			error instanceof XmlError ? error.message : "Invalid Args",
		);
	}
	const bodyEl = child(envelope, "Body");
	const actionEl = bodyEl?.children[0];
	if (envelope.name !== "Envelope" || !actionEl || actionEl.name !== action)
		throw new UpnpError(401, "Invalid Action");
	const args: Record<string, string> = {};
	for (const a of actionEl.children) args[a.name] = a.text;
	return { serviceType, action, args };
}

export function soapResponse(
	serviceType: string,
	action: string,
	out: Record<string, string | number | boolean>,
): string {
	const args = Object.entries(out)
		.map(
			([k, v]) =>
				`<${k}>${escapeXml(typeof v === "boolean" ? (v ? "1" : "0") : String(v))}</${k}>`,
		)
		.join("");
	return `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action}Response xmlns:u="${escapeXml(serviceType)}">${args}</u:${action}Response></s:Body></s:Envelope>`;
}

export function soapFault(code: number, description: string): string {
	return `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><s:Fault><faultcode>s:Client</faultcode><faultstring>UPnPError</faultstring><detail><UPnPError xmlns="urn:schemas-upnp-org:control-1-0"><errorCode>${code}</errorCode><errorDescription>${escapeXml(description)}</errorDescription></UPnPError></detail></s:Fault></s:Body></s:Envelope>`;
}
