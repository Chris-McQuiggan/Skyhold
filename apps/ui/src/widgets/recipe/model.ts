/**
 * Recipe widget helpers (docs/plugins/mealie.md#user-experience), free of Vue so they can be
 * tested directly: durations and quantities in the locale (ADR-007), scaling, the ingredients of
 * a step, finding the step to resume on, and the limited Markdown of step text.
 */
import {
	scaledQuantity,
	type Ingredient,
	type Recipe,
	type RecipeStep,
} from "@skyhold/sdk";

/** "1 h 20 min" in the locale; seconds only under a minute. */
export function formatDuration(seconds: number, locale: string): string {
	const total = Math.round(seconds);
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	const parts: Record<string, number> = {};
	if (h) parts.hours = h;
	if (m) parts.minutes = m;
	if (!h && !m) parts.seconds = s;
	const DF = (
		Intl as unknown as {
			DurationFormat?: new (
				l: string,
				o: { style: string },
			) => { format(d: Record<string, number>): string };
		}
	).DurationFormat;
	if (DF) return new DF(locale, { style: "short" }).format(parts);
	const unit = (n: number, u: string) =>
		new Intl.NumberFormat(locale, {
			style: "unit",
			unit: u,
			unitDisplay: "short",
		}).format(n);
	return [
		h ? unit(h, "hour") : "",
		m ? unit(m, "minute") : "",
		!h && !m ? unit(s, "second") : "",
	]
		.filter(Boolean)
		.join(" ");
}

const FRACTIONS: Array<[number, string]> = [
	[0.25, "¼"],
	[1 / 3, "⅓"],
	[0.5, "½"],
	[2 / 3, "⅔"],
	[0.75, "¾"],
];

/** A quantity as a cook writes it: whole numbers and common fractions, else two decimals. */
export function formatQuantity(q: number, locale: string): string {
	const whole = Math.floor(q + 1e-9);
	const rest = q - whole;
	if (rest < 0.02) return new Intl.NumberFormat(locale).format(whole);
	if (q < 10) {
		const near = FRACTIONS.find(([v]) => Math.abs(rest - v) < 0.02);
		if (near)
			return whole
				? `${new Intl.NumberFormat(locale).format(whole)}${near[1]}`
				: near[1];
	}
	return new Intl.NumberFormat(locale, {
		maximumFractionDigits: q < 10 ? 2 : 0,
	}).format(q);
}

/** An ingredient's line at a scale. Unparsed ingredients are shown as written. */
export function ingredientLine(
	i: Ingredient,
	scale: number,
	locale: string,
): { text: string; scaled: boolean } {
	const quantity = scaledQuantity(i, scale);
	if (quantity === null || (!i.food && !i.unit))
		return { text: i.display, scaled: false };
	if (scale === 1) return { text: i.display, scaled: true };
	const parts = [formatQuantity(quantity, locale), i.unit, i.food].filter(
		Boolean,
	);
	return {
		text: i.note ? `${parts.join(" ")}, ${i.note}` : parts.join(" "),
		scaled: true,
	};
}

/** The ingredients a step uses, or every ingredient when no step of the recipe cites any. */
export function stepIngredients(
	recipe: Recipe,
	step: RecipeStep,
): Ingredient[] {
	const anyRefs = recipe.steps.some((s) => s.ingredients.length > 0);
	if (!anyRefs) return recipe.ingredients;
	const refs = new Set(step.ingredients);
	return recipe.ingredients.filter((i) => refs.has(i.ref));
}

/**
 * Where to resume: the step with the saved id, else the saved index (clamped). `changed` is true
 * when the recipe no longer matches what was saved.
 */
export function resumeStep(
	recipe: Recipe,
	stepId: string | undefined,
	stepIndex: number | undefined,
): { index: number; changed: boolean } {
	if (recipe.steps.length === 0)
		return { index: 0, changed: stepId !== undefined };
	if (stepId !== undefined) {
		const byId = recipe.steps.findIndex((s) => s.id === stepId);
		if (byId >= 0)
			return {
				index: byId,
				changed: stepIndex !== undefined && byId !== stepIndex,
			};
	}
	const index = Math.min(Math.max(stepIndex ?? 0, 0), recipe.steps.length - 1);
	return { index, changed: stepId !== undefined };
}

// ---- Limited Markdown (paragraphs, emphasis, lists; links as text; no images or HTML) -------

export interface Inline {
	text: string;
	strong?: boolean;
	em?: boolean;
}
export type Block =
	{ kind: "p"; inline: Inline[] } | { kind: "ul" | "ol"; items: Inline[][] };

/**
 * Text with any HTML reduced to its text, by the browser's own parser rather than patterns:
 * provider text is untrusted. Script, style and template content is dropped, not shown; the
 * parsed document is inert (nothing runs or loads), and the result is only ever shown as text.
 */
export function htmlToText(text: string): string {
	if (!/[<&]/.test(text)) return text;
	const doc = new DOMParser().parseFromString(text, "text/html");
	for (const el of doc.querySelectorAll("script, style, template, noscript"))
		el.remove();
	return doc.body.textContent ?? "";
}

function inline(text: string): Inline[] {
	// Links show their text; images their alt text; HTML is reduced to its text.
	const plain = htmlToText(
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

export function parseMarkdown(source: string): Block[] {
	const blocks: Block[] = [];
	let para: string[] = [];
	const flush = () => {
		if (para.length) blocks.push({ kind: "p", inline: inline(para.join(" ")) });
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
			const item = inline((bullet ?? numbered)![1]!);
			if (last && last.kind === kind) last.items.push(item);
			else blocks.push({ kind, items: [item] });
			continue;
		}
		para.push(line.replace(/^#+\s*/, ""));
	}
	flush();
	return blocks;
}
