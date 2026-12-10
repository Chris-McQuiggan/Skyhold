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
import { isMediaRef, type MediaRef } from "./media-ref";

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

const isObj = (v: unknown): v is Record<string, unknown> =>
	!!v && typeof v === "object" && !Array.isArray(v);

export function checkCameraState(data: unknown): string | null {
	if (!isObj(data) || data.version !== 1) return "unsupported version";
	if (!Array.isArray(data.cameras) || data.cameras.length > 100)
		return "needs at most 100 cameras";
	for (const c of data.cameras) {
		if (!isObj(c) || typeof c.id !== "string" || typeof c.name !== "string")
			return "camera needs an id and a name";
		if (typeof c.available !== "boolean") return "camera needs available";
		if (!isMediaRef(c.still)) return "camera needs a still ref";
		if (c.stillSmall !== undefined && !isMediaRef(c.stillSmall))
			return "bad stillSmall";
		if (c.stillHigh !== undefined && !isMediaRef(c.stillHigh))
			return "bad stillHigh";
		if (
			c.streams !== undefined &&
			!(
				Array.isArray(c.streams) &&
				c.streams.every((s) => s === "webrtc" || s === "hls")
			)
		)
			return "bad streams";
	}
	return typeof data.updatedAt === "string" ? null : "needs updatedAt";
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
