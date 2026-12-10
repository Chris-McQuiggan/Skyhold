/**
 * A small XML reader and writer for the fixed UPnP vocabulary (DLNA plugin document "XML"):
 * SOAP bodies, DIDL-Lite and GENA property sets. Documents with a DOCTYPE are refused, so there is
 * no entity expansion and no external entity; only the five predefined entities and numeric
 * character references are decoded. Namespace prefixes are dropped from names.
 */

export interface XmlElement {
	name: string;
	attrs: Record<string, string>;
	children: XmlElement[];
	text: string;
}

export class XmlError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "XmlError";
	}
}

const ENTITIES: Record<string, string> = {
	lt: "<",
	gt: ">",
	amp: "&",
	quot: '"',
	apos: "'",
};

export function decodeEntities(s: string): string {
	return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (whole, e: string) => {
		if (e.startsWith("#x")) return safeChar(parseInt(e.slice(2), 16), whole);
		if (e.startsWith("#")) return safeChar(parseInt(e.slice(1), 10), whole);
		return ENTITIES[e] ?? whole;
	});
}

function safeChar(code: number, fallback: string): string {
	return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : fallback;
}

export function escapeXml(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

const localName = (n: string) => n.slice(n.indexOf(":") + 1);

/** Parse a document. Throws `XmlError` for DOCTYPEs, oversized or malformed input. */
export function parseXml(input: string, maxBytes: number): XmlElement {
	if (Buffer.byteLength(input, "utf8") > maxBytes)
		throw new XmlError("document too large");
	if (/<!DOCTYPE/i.test(input) || /<!ENTITY/i.test(input))
		throw new XmlError("DOCTYPE is not allowed");
	const root: XmlElement = { name: "#root", attrs: {}, children: [], text: "" };
	const stack: XmlElement[] = [root];
	let i = 0;
	const len = input.length;
	let depth = 0;
	while (i < len) {
		const lt = input.indexOf("<", i);
		if (lt < 0) {
			stack[stack.length - 1]!.text += decodeEntities(input.slice(i));
			break;
		}
		if (lt > i)
			stack[stack.length - 1]!.text += decodeEntities(input.slice(i, lt));
		if (input.startsWith("<?", lt)) {
			const end = input.indexOf("?>", lt);
			if (end < 0) throw new XmlError("unterminated declaration");
			i = end + 2;
		} else if (input.startsWith("<!--", lt)) {
			const end = input.indexOf("-->", lt);
			if (end < 0) throw new XmlError("unterminated comment");
			i = end + 3;
		} else if (input.startsWith("<![CDATA[", lt)) {
			const end = input.indexOf("]]>", lt);
			if (end < 0) throw new XmlError("unterminated CDATA");
			stack[stack.length - 1]!.text += input.slice(lt + 9, end);
			i = end + 3;
		} else if (input.startsWith("</", lt)) {
			const end = input.indexOf(">", lt);
			if (end < 0) throw new XmlError("unterminated end tag");
			const name = localName(input.slice(lt + 2, end).trim());
			const open = stack.pop();
			if (!open || open.name !== name || stack.length === 0)
				throw new XmlError("mismatched end tag");
			depth--;
			i = end + 1;
		} else {
			const end = findTagEnd(input, lt);
			const raw = input.slice(lt + 1, end);
			const selfClosing = raw.endsWith("/");
			const body = selfClosing ? raw.slice(0, -1) : raw;
			const m = /^([A-Za-z_][\w.:-]*)/.exec(body);
			if (!m) throw new XmlError("bad tag");
			const el: XmlElement = {
				name: localName(m[1]!),
				attrs: {},
				children: [],
				text: "",
			};
			for (const a of body
				.slice(m[1]!.length)
				.matchAll(/([A-Za-z_][\w.:-]*)\s*=\s*("([^"]*)"|'([^']*)')/g))
				el.attrs[localName(a[1]!)] = decodeEntities(a[3] ?? a[4] ?? "");
			stack[stack.length - 1]!.children.push(el);
			if (!selfClosing) {
				stack.push(el);
				if (++depth > 32) throw new XmlError("nested too deeply");
			}
			i = end + 1;
		}
	}
	if (stack.length !== 1) throw new XmlError("unclosed element");
	const top = root.children[0];
	if (!top || root.children.length !== 1)
		throw new XmlError("no single root element");
	return top;
}

function findTagEnd(input: string, from: number): number {
	let quote: string | null = null;
	for (let i = from + 1; i < input.length; i++) {
		const c = input[i];
		if (quote) {
			if (c === quote) quote = null;
		} else if (c === '"' || c === "'") quote = c;
		else if (c === ">") return i;
	}
	throw new XmlError("unterminated tag");
}

export function child(
	el: XmlElement | undefined,
	name: string,
): XmlElement | undefined {
	return el?.children.find((c) => c.name === name);
}

export function childText(
	el: XmlElement | undefined,
	name: string,
): string | undefined {
	const c = child(el, name);
	return c ? c.text.trim() : undefined;
}

export function descendants(el: XmlElement, name: string): XmlElement[] {
	const out: XmlElement[] = [];
	const walk = (e: XmlElement) => {
		for (const c of e.children) {
			if (c.name === name) out.push(c);
			walk(c);
		}
	};
	walk(el);
	return out;
}
