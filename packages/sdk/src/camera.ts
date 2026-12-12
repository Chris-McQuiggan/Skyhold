/**
 * `camera.stream` capability, schema version 1 (design 4.4, capability catalog). Provider-neutral.
 *
 * Each camera has a fast still image, served through the media path (ADR-019) and fetched again
 * for each request, so a consumer can refresh it about once a second while nothing better plays.
 * `streams` lists the live variants a provider can offer, fastest-starting first; live playback
 * is not part of version 1 yet, so consumers show stills only.
 *
 * Camera ids are the provider's own; consumers see them prefixed with the provider instance
 * (ADR-020). A notification's camera content (`content: { kind: "camera", ref }`) names a camera
 * by that prefixed id.
 */
import { isObj } from "./check";
import type { MediaRef } from "./media-ref";
import {
	bool,
	check,
	exactly,
	id,
	instant,
	list,
	oneOf,
	opt,
	ref,
	text,
	type Spec,
} from "./project";

export interface CameraInfo {
	id: string;
	name: string;
	available: boolean;
	/** A current still image; each fetch is fresh. */
	still: MediaRef;
	/** The still scaled down, for glances and thumbnails, where the provider can scale. */
	stillSmall?: MediaRef;
	/** A better still of the same view, slower or larger, where the provider has one. */
	stillHigh?: MediaRef;
	/** Live variants the provider can offer, fastest-starting first (informational in v1). */
	streams?: Array<"webrtc" | "hls">;
}

export interface CameraState {
	version: 1;
	cameras: CameraInfo[];
	updatedAt: string;
}

/** Bounds on camera state (ADR-041). */
export const CAMERA_LIMITS = { cameras: 100 } as const;

/**
 * Check camera state against its spec (ADR-041): the problem that refuses it, or null. Invalid
 * optional values are not problems: the core drops them.
 */
export function checkCameraState(data: unknown): string | null {
	return check(CAMERA_STATE_SPEC, data);
}

export function mapCameraIds(
	where: "state" | "params" | "result",
	_q: string,
	value: unknown,
	fn: (id: string) => string,
): unknown {
	if (where !== "state" || !isObj(value) || !Array.isArray(value.cameras))
		return value;
	return {
		...value,
		cameras: (value.cameras as CameraInfo[]).map((c) => ({
			...c,
			id: fn(c.id),
		})),
	};
}

export function mapCameraRefs(
	where: string,
	value: unknown,
	fn: (ref: string) => string,
): unknown {
	if (where !== "state" || !isObj(value) || !Array.isArray(value.cameras))
		return value;
	return {
		...value,
		cameras: (value.cameras as CameraInfo[]).map((c) => ({
			...c,
			still: fn(c.still),
			...(c.stillSmall ? { stillSmall: fn(c.stillSmall) } : {}),
			...(c.stillHigh ? { stillHigh: fn(c.stillHigh) } : {}),
		})),
	};
}

// ---- Projection (ADR-041) -------------------------------------------------------------------

export const CAMERA_STATE_SPEC: Spec<CameraState> = {
	version: exactly(1),
	cameras: list(
		{
			id: id(),
			name: text(),
			available: bool,
			still: ref(),
			stillSmall: opt(ref()),
			stillHigh: opt(ref()),
			streams: opt(list(oneOf({ webrtc: true, hls: true }), 2)),
		},
		CAMERA_LIMITS.cameras,
	),
	updatedAt: instant(),
};
