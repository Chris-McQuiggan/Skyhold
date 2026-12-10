/**
 * Media refs: how capability data points at bytes without carrying them (ADR-019). Every
 * capability that shows images, audio or video uses them.
 */

/**
 * Opaque reference to bytes the provider serves through the media path (ADR-019). Chosen by the
 * provider, never a provider URL, and never containing credentials. The core rewrites it to a
 * page-relative URL before consumers see it.
 */
export type MediaRef = string;

const MEDIA_REF = /^[A-Za-z0-9._~:-]{1,256}$/;
export const isMediaRef = (v: unknown): v is MediaRef =>
	typeof v === "string" && MEDIA_REF.test(v);
