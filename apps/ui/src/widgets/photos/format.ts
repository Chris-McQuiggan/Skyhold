/**
 * Photo captions and details in the locale (ADR-007): when a photo was taken, in its own time
 * zone when known, and where.
 */
import type { PhotoAsset, PhotoCamera, PhotoPlace } from "@skyhold/sdk";

/** The photo's wall-clock time and, when known, its zone. */
export function takenTime(
	a: Pick<PhotoAsset, "takenAt" | "timeZone">,
):
	| { kind: "zoned"; value: Temporal.ZonedDateTime }
	| { kind: "plain"; value: Temporal.PlainDateTime }
	| null {
	try {
		if (/(Z|[+-]\d{2}:\d{2})$/.test(a.takenAt)) {
			const instant = Temporal.Instant.from(a.takenAt);
			return {
				kind: "zoned",
				value: instant.toZonedDateTimeISO(a.timeZone ?? "UTC"),
			};
		}
		return { kind: "plain", value: Temporal.PlainDateTime.from(a.takenAt) };
	} catch {
		return null;
	}
}

/** "August 2024" */
export function monthYear(
	a: Pick<PhotoAsset, "takenAt" | "timeZone">,
	locale: string,
): string {
	const t = takenTime(a);
	if (!t) return "";
	return t.value
		.toPlainDate()
		.toLocaleString(locale, { month: "long", year: "numeric" });
}

/** "Sat 17 Aug 2024, 14:32", with the zone's short name when it differs from the hub's. */
export function whenTaken(
	a: Pick<PhotoAsset, "takenAt" | "timeZone">,
	locale: string,
	hubZone: string,
): string {
	const t = takenTime(a);
	if (!t) return "";
	const options: Intl.DateTimeFormatOptions = {
		weekday: "short",
		day: "numeric",
		month: "short",
		year: "numeric",
		hour: "2-digit",
		minute: "2-digit",
	};
	if (t.kind === "plain") return t.value.toLocaleString(locale, options);
	const differs = t.value.timeZoneId !== hubZone && !!a.timeZone;
	// A ZonedDateTime formats in its own zone.
	return t.value.toLocaleString(locale, {
		...options,
		...(differs ? { timeZoneName: "short" } : {}),
	});
}

export function placeName(p: PhotoPlace | undefined): string {
	return [p?.city, p?.region, p?.country].filter(Boolean).join(", ");
}

/** "Lake District · August 2024" style caption: the most local place name and the month. */
export function caption(
	a: Pick<PhotoAsset, "takenAt" | "timeZone"> & { place?: PhotoPlace },
	locale: string,
): string {
	const where = a.place?.city ?? a.place?.region ?? a.place?.country;
	return [where, monthYear(a, locale)].filter(Boolean).join(" · ");
}

export function coordinates(p: PhotoPlace | undefined, locale: string): string {
	if (p?.latitude === undefined || p.longitude === undefined) return "";
	const n = new Intl.NumberFormat(locale, {
		maximumFractionDigits: 2,
		minimumFractionDigits: 2,
	});
	const lat = `${n.format(Math.abs(p.latitude))}° ${p.latitude >= 0 ? "N" : "S"}`;
	const lon = `${n.format(Math.abs(p.longitude))}° ${p.longitude >= 0 ? "E" : "W"}`;
	return `${lat}, ${lon}`;
}

export function cameraLine(c: PhotoCamera | undefined, locale: string): string {
	if (!c) return "";
	const n = (v: number, d = 1) =>
		new Intl.NumberFormat(locale, { maximumFractionDigits: d }).format(v);
	const shutter =
		c.exposureTime === undefined
			? undefined
			: c.exposureTime < 1
				? `1/${Math.round(1 / c.exposureTime)} s`
				: `${n(c.exposureTime)} s`;
	return [
		[c.make, c.model].filter(Boolean).join(" "),
		c.lens,
		c.fNumber !== undefined ? `f/${n(c.fNumber)}` : undefined,
		shutter,
		c.iso !== undefined ? `ISO ${c.iso}` : undefined,
		c.focalLength !== undefined ? `${n(c.focalLength)} mm` : undefined,
	]
		.filter(Boolean)
		.join(" · ");
}

/** CSS object-position keeping the faces in view (the centre of their boxes). */
export function focusPosition(a: Pick<PhotoAsset, "focus">): string {
	const boxes = a.focus ?? [];
	if (!boxes.length) return "50% 50%";
	const x = boxes.reduce((s, b) => s + b.x + b.width / 2, 0) / boxes.length;
	const y = boxes.reduce((s, b) => s + b.y + b.height / 2, 0) / boxes.length;
	return `${Math.round(x * 100)}% ${Math.round(y * 100)}%`;
}
