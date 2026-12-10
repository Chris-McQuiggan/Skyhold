/**
 * Node's HTTP and HTTPS requests, refused for a host outside the instance's network declaration
 * (ADR-035, `net.ts`). A separate entry point (`@skyhold/sdk/node-http`), so code that runs in
 * a browser never loads `node:http`.
 */
import {
	type ClientRequest,
	type IncomingMessage,
	request as httpRequest,
	type RequestOptions,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { assertNetworkAllowed } from "./net";

/** `http.request` or `https.request` by the URL's scheme, after checking its host. */
export function checkedRequest(
	url: string | URL,
	options: RequestOptions,
	callback?: (res: IncomingMessage) => void,
): ClientRequest {
	const u = new URL(String(url));
	assertNetworkAllowed(u);
	if (u.protocol !== "http:" && u.protocol !== "https:")
		throw new Error(`Not an http or https URL: ${u.protocol}`);
	const send = u.protocol === "https:" ? httpsRequest : httpRequest;
	return callback ? send(u, options, callback) : send(u, options);
}
