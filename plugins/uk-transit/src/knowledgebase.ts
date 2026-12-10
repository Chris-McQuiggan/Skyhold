/**
 * National Rail's Knowledgebase feeds (docs/plugins/uk-transit.md#routes-and-companies), from
 * RSPS5050 P-03-00. Not yet checked against the live feeds, which need keys.
 */
import type { TransitLineState } from "@skyhold/sdk";
import { XmlElement, XmlText, parseXml, type XmlNode } from "@rgrove/parse-xml";
import { RequestError, XML_LIMIT, getText } from "./http";

export interface Company {
	name: string;
	/** The status in National Rail's words. */
	words: string;
	groups: Array<{ name: string; incident?: string; detail?: string }>;
}

export interface Incident {
	summary: string;
	cleared: boolean;
	from?: number;
	to?: number;
}

const local = (name: string) => name.slice(name.indexOf(":") + 1);
const elements = (nodes: readonly XmlNode[]): XmlElement[] =>
	nodes.filter((n): n is XmlElement => n instanceof XmlElement);
const children = (e: XmlElement, name: string) =>
	elements(e.children).filter((c) => local(c.name) === name);
const textOf = (e: XmlElement | undefined): string =>
	e
		? e.children
				.map((c) => (c instanceof XmlText ? c.text : ""))
				.join("")
				.trim()
		: "";
const field = (e: XmlElement, name: string) => textOf(children(e, name)[0]);

/** HTML in a feed's text, as plain words. */
const plain = (text: string) =>
	text
		.replace(/<[^>]*>/g, " ")
		.replace(/&nbsp;/g, " ")
		.replace(/\s+/g, " ")
		.trim();

/** Every element of that name, however deep. */
function* find(e: XmlElement, name: string): Generator<XmlElement> {
	for (const c of elements(e.children)) {
		if (local(c.name) === name) yield c;
		else yield* find(c, name);
	}
}

function root(xml: string): XmlElement {
	// Refused before parsing: no entity expansion or external entities.
	if (/<!DOCTYPE/i.test(xml)) throw new RequestError("unavailable");
	try {
		const top = parseXml(xml.trim()).root;
		if (top) return top;
	} catch {
		// Not XML.
	}
	throw new RequestError("unavailable");
}

export function parseIndicators(xml: string): Map<string, Company> {
	const top = root(xml);
	const out = new Map<string, Company>();
	for (const toc of find(top, "TOC")) {
		const code = field(toc, "TocCode").toUpperCase();
		if (!code) continue;
		out.set(code, {
			name: field(toc, "TocName"),
			words: field(toc, "Status"),
			groups: children(toc, "ServiceGroup").map((g) => ({
				name: field(g, "GroupName"),
				incident: field(g, "CurrentDisruption") || undefined,
				detail: plain(field(g, "CustomDetail")) || undefined,
			})),
		});
	}
	// A feed with no companies at all is not an answer.
	if (!out.size) throw new RequestError("unavailable");
	return out;
}

export function parseIncidents(xml: string): Map<string, Incident> {
	const out = new Map<string, Incident>();
	for (const i of find(root(xml), "PtIncident")) {
		const id = field(i, "IncidentNumber");
		const period = children(i, "ValidityPeriod")[0];
		const from = period ? Date.parse(field(period, "StartTime")) : NaN;
		const to = period ? Date.parse(field(period, "EndTime")) : NaN;
		if (id)
			out.set(id, {
				summary: plain(field(i, "Summary")),
				cleared: field(i, "ClearedIncident") === "true",
				...(Number.isNaN(from) ? {} : { from }),
				...(Number.isNaN(to) ? {} : { to }),
			});
	}
	return out;
}

export const inForce = (i: Incident, now: number) =>
	!i.cleared &&
	(i.from === undefined || i.from <= now) &&
	(i.to === undefined || now < i.to);

const WORDS: Array<[RegExp, TransitLineState]> = [
	[/^good service/, "good"],
	[/^(minor|some) (delays|disruption)/, "minor-delays"],
	[/^(major|severe) (delays|disruption)/, "severe-delays"],
	[/^(reduced|amended|revised) (service|timetable)/, "reduced-service"],
	[/^(part|partly|partially) suspended/, "part-suspended"],
	[/^suspended|^no service/, "suspended"],
	[/^special service/, "special-service"],
];

export function companyState(words: string): TransitLineState {
	const w = words.toLowerCase().trim();
	return WORDS.find(([re]) => re.test(w))?.[1] ?? "unknown";
}

export interface RailStatus {
	status: TransitLineState;
	detail?: string;
}

export function companyStatus(c: Company): RailStatus {
	const status = companyState(c.words);
	return status === "unknown" && c.words
		? { status, detail: c.words }
		: { status };
}

/**
 * A route's status. The feed lists a route only while it is disrupted and gives it no severity,
 * so it takes its company's. An unlisted route is unknown, not good: that the feed lists every
 * disrupted route is not confirmed (docs/plugins/uk-transit.md, open check 6).
 */
export function routeStatus(
	c: Company,
	route: string,
	incidents: ReadonlyMap<string, Incident>,
	now: number,
): RailStatus {
	const group = c.groups.find(
		(g) => g.name.toLowerCase() === route.toLowerCase(),
	);
	if (!group) return { status: "unknown" };
	const incident = group.incident ? incidents.get(group.incident) : undefined;
	// Its incident is over, though the group is still listed.
	if (incident && !inForce(incident, now)) return { status: "unknown" };
	const whole = companyState(c.words);
	const detail = incident?.summary || group.detail;
	return {
		status: whole === "good" || whole === "unknown" ? "information" : whole,
		...(detail ? { detail: detail.slice(0, 1000) } : {}),
	};
}

export const feed = (url: string, key: string, fetchImpl: typeof fetch) =>
	getText(url, { "x-apikey": key }, { fetch: fetchImpl, limit: XML_LIMIT });
