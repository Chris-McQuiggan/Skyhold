/**
 * The limited Markdown of provider text, such as a recipe's steps: paragraphs, emphasis and lists.
 * Links and images are their text, and HTML is reduced to its text, since provider text is
 * untrusted. Shared by what shows it and what has it read aloud, so that both say the same.
 */

export interface Inline {
	text: string;
	strong?: boolean;
	em?: boolean;
}
export type Block =
	{ kind: "p"; inline: Inline[] } | { kind: "ul" | "ol"; items: Inline[][] };

type ToText = (html: string) => string;

function inline(text: string, toText: ToText): Inline[] {
	const plain = toText(
		text
			.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
			.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1"),
	);
	const out: Inline[] = [];
	const re = /(\*\*|__)(.+?)\1|(\*|_)(.+?)\3/g;
	let at = 0;
	for (const m of plain.matchAll(re)) {
		if (m.index > at) out.push({ text: plain.slice(at, m.index) });
		if (m[2] !== undefined) out.push({ text: m[2], strong: true });
		else out.push({ text: m[4]!, em: true });
		at = m.index + m[0].length;
	}
	if (at < plain.length) out.push({ text: plain.slice(at) });
	return out;
}

/** `toText` reduces HTML to its text: in a browser its own parser does that best. */
export function parseMarkdown(
	source: string,
	toText: ToText = withoutTags,
): Block[] {
	const blocks: Block[] = [];
	let para: string[] = [];
	const flush = () => {
		if (para.length)
			blocks.push({ kind: "p", inline: inline(para.join(" "), toText) });
		para = [];
	};
	for (const raw of source.replace(/\r\n?/g, "\n").split("\n")) {
		const line = raw.trim();
		const bullet = /^[-*+]\s+(.*)$/.exec(line);
		const numbered = /^\d+[.)]\s+(.*)$/.exec(line);
		if (!line) {
			flush();
			continue;
		}
		if (bullet || numbered) {
			flush();
			const kind = bullet ? "ul" : "ol";
			const last = blocks.at(-1);
			const item = inline((bullet ?? numbered)![1]!, toText);
			if (last && last.kind === kind) last.items.push(item);
			else blocks.push({ kind, items: [item] });
			continue;
		}
		const heading = /^#+\s*(.*)$/.exec(line);
		if (!heading) {
			para.push(line);
			continue;
		}
		flush();
		if (heading[1]) para.push(heading[1]);
		flush();
	}
	flush();
	return blocks;
}

/** Ends a sentence, or leads on to what follows. */
const ENDED = /[.!?…:;]["'”’)]*$/;
/** Ends one within the text, or begins one: a capital, then more than that word. */
const SENTENCES = /[.!?…]["'”’)]*(?:\s|$)|^\p{Lu}\S*\s+\S/u;
const ended = (text: string) => (ENDED.test(text) ? text : `${text}.`);

/**
 * The text as someone would read it out, in one line: a list is run together, and pauses stand where
 * the lines ended. Empty when there is nothing to read.
 */
export function readAloud(source: string): string {
	const say = (parts: Inline[]) => {
		const text = parts.map((part) => part.text).join("");
		// A line of dashes, say, is nothing to read.
		return /[\p{L}\p{N}]/u.test(text) ? text.replace(/\s+/g, " ").trim() : "";
	};
	const blocks = parseMarkdown(source);
	return blocks
		.map((block, n) => {
			if (block.kind === "p") {
				const text = say(block.inline);
				const list = (blocks[n + 1]?.kind ?? "p") !== "p";
				if (!text) return "";
				return list && !ENDED.test(text)
					? `${text.replace(/,$/, "")}:`
					: ended(text);
			}
			const items = block.items.map(say).filter(Boolean);
			if (!items.length) return "";
			return items.some((item) => SENTENCES.test(item))
				? items.map(ended).join(" ")
				: ended(items.join(", "));
		})
		.filter(Boolean)
		.join(" ");
}

/** Elements whose content is no text. */
const HIDDEN = new Set(["script", "style", "template", "noscript"]);
/** Elements that keep apart what is before and after them. */
const PARTING = new Set(
	"br p div li ul ol tr td th h1 h2 h3 h4 h5 h6".split(" "),
);
/** The named characters met in recipes and descriptions; any other name is left as it is. */
const NAMED: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	deg: "°",
	frac12: "½",
	frac14: "¼",
	frac34: "¾",
	times: "×",
	ndash: "–",
	mdash: "—",
	hellip: "…",
	lsquo: "‘",
	rsquo: "’",
	ldquo: "“",
	rdquo: "”",
	laquo: "«",
	raquo: "»",
	bull: "•",
	middot: "·",
	agrave: "à",
	aacute: "á",
	acirc: "â",
	auml: "ä",
	aring: "å",
	ccedil: "ç",
	egrave: "è",
	eacute: "é",
	ecirc: "ê",
	icirc: "î",
	iacute: "í",
	ntilde: "ñ",
	oacute: "ó",
	ocirc: "ô",
	ouml: "ö",
	oslash: "ø",
	uacute: "ú",
	ucirc: "û",
	ugrave: "ù",
	uuml: "ü",
	szlig: "ß",
	Auml: "Ä",
	Eacute: "É",
	Ouml: "Ö",
	Uuml: "Ü",
};

/**
 * Text with any HTML reduced to its text where there is no browser to do it: tags go, named
 * characters become themselves, and what a page would run or hide is left out. It reads the text once
 * from start to end, so nothing that it puts out is taken for a tag. The result is only ever text.
 */
export function withoutTags(html: string): string {
	let out = "";
	let at = 0;
	while (at < html.length) {
		const char = html[at]!;
		const tag = char === "<" ? tagAt(html, at) : undefined;
		const named = char === "&" ? characterAt(html, at) : undefined;
		if (!tag) {
			out += named?.text ?? char;
			at = named?.end ?? at + 1;
			continue;
		}
		if (PARTING.has(tag.name)) out += " ";
		at =
			!tag.closes && HIDDEN.has(tag.name)
				? closingTag(html, tag.name, tag.end)
				: tag.end;
	}
	return out;
}

interface Tag {
	name: string;
	closes: boolean;
	end: number;
}

/** The tag or comment that begins here; nothing when it is just a "<". */
function tagAt(html: string, at: number): Tag | undefined {
	if (html.startsWith("<!--", at)) {
		const end = html.indexOf("-->", at + 4);
		return {
			name: "",
			closes: false,
			end: end < 0 ? html.length : end + 3,
		};
	}
	const closes = html[at + 1] === "/";
	let end = at + (closes ? 2 : 1);
	if (!/[a-z!?]/i.test(html[end] ?? "")) return undefined;
	const start = end;
	while (/[a-z0-9]/i.test(html[end] ?? "")) end++;
	const name = html.slice(start, end).toLowerCase();
	// To the > that ends it; one within quotes does not. Without an end, the rest is no text.
	let quote = "";
	for (; end < html.length; end++) {
		const char = html[end]!;
		if (quote) quote = char === quote ? "" : quote;
		else if (char === '"' || char === "'") quote = char;
		else if (char === ">") return { name, closes, end: end + 1 };
	}
	return { name, closes, end };
}

/** Where the closing tag of a hidden element begins, or the end of the text. */
function closingTag(html: string, name: string, from: number): number {
	for (
		let at = html.indexOf("</", from);
		at >= 0;
		at = html.indexOf("</", at + 2)
	)
		if (html.slice(at + 2, at + 2 + name.length).toLowerCase() === name)
			return at;
	return html.length;
}

/** The character that is written here by its name or number. */
function characterAt(
	html: string,
	at: number,
): { text: string; end: number } | undefined {
	const end = html.indexOf(";", at);
	if (end < 0 || end - at > 10) return undefined;
	const name = html.slice(at + 1, end);
	const number = /^#(?:x([0-9a-f]+)|(\d+))$/i.exec(name);
	if (number) {
		const code = number[1] ? parseInt(number[1], 16) : Number(number[2]);
		const real =
			code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
		return { text: real ? String.fromCodePoint(code) : "", end: end + 1 };
	}
	return Object.hasOwn(NAMED, name)
		? { text: NAMED[name]!, end: end + 1 }
		: undefined;
}
