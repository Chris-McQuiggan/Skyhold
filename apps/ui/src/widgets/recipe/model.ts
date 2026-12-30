/**
 * Recipe widget helpers, free of Vue so they can be tested directly: durations in the locale
 * (ADR-007) and the text of HTML. What a recipe says, such as its amounts at a scale and the step
 * to resume at, is in the SDK, for the panel and for what is read aloud alike.
 */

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
