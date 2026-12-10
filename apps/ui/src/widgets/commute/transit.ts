/**
 * Line status. A line closed outside its operating hours (`service-closed`) is not a disruption.
 */
import type { TransitLineState } from "@skyhold/sdk";

const QUIET: ReadonlySet<TransitLineState> = new Set([
	"good",
	"service-closed",
]);

/** Highlighted: anything other than good service or a normal closure. */
export const isDisrupted = (status: TransitLineState): boolean =>
	!QUIET.has(status);
