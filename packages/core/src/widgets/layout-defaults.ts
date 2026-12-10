/**
 * The layouts Reset to default puts back (admin remote, not commands: ADR-031): the
 * administrator's default of a shipped layout, else the shipped layout, and how each compares
 * with the layout the panel has saved.
 */
import { CommandError } from "../commands/registry";
import { DEFAULT_TEMPLATES } from "../layout/templates";
import type { LayoutTemplate, ZoneSpans } from "../layout/types";
import { applySplits } from "../layout/zones";
import type { LayoutDefault, LayoutDefaultView } from "./model";

/** JSON with object keys sorted, so equal layouts compare equal whatever their key order. */
const canonical = (value: unknown): string =>
	JSON.stringify(value, (_key, v: unknown) =>
		v && typeof v === "object" && !Array.isArray(v)
			? Object.fromEntries(
					Object.entries(v as Record<string, unknown>).sort(([a], [b]) =>
						a < b ? -1 : a > b ? 1 : 0,
					),
				)
			: v,
	);
const sameLayout = (a: LayoutTemplate, b: LayoutTemplate) =>
	canonical(a) === canonical(b);

/** The shipped layout with this id; any other id is refused. */
export function requireShipped(layoutId: string): LayoutTemplate {
	const shipped = DEFAULT_TEMPLATES.find((t) => t.id === layoutId);
	if (!shipped) throw new CommandError("unknown-layout", "No such layout");
	return shipped;
}

/** A copy of a layout with both zone boundaries recorded as they fall in `zones`. */
export function withBoundaries(
	template: LayoutTemplate,
	zones: ZoneSpans,
): LayoutTemplate {
	const spans = applySplits(zones, template.splits);
	return {
		...structuredClone(template),
		splits: {
			stretchBottomPx: spans.stretch.bottomPx,
			adultBottomPx: spans.adult.bottomPx,
		},
	};
}

/**
 * A shipped layout's default as the admin remote shows it: the administrator's (`custom`), else
 * the shipped one, beside `saved`, the layout the panel has saved.
 */
export function layoutDefaultView(
	layoutId: string,
	custom: LayoutDefault | undefined,
	saved: LayoutTemplate,
	zones: ZoneSpans,
): LayoutDefaultView {
	const packaged = requireShipped(layoutId);
	const fallback = custom?.template ?? packaged;
	// Compared as they would show now, so recorded boundaries equal to the zones' match.
	const [s, f, p] = [saved, fallback, packaged].map((t) =>
		withBoundaries(t, zones),
	);
	return {
		layoutId,
		kind: packaged.kind,
		custom: !!custom,
		setAt: custom?.setAt ?? null,
		default: structuredClone(fallback),
		saved: structuredClone(saved),
		savedIsDefault: sameLayout(s!, f!),
		defaultIsPackaged: sameLayout(f!, p!),
	};
}
