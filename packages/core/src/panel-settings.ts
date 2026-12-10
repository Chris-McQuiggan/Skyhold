/**
 * What the admin GUI needs to edit the panel's own settings (mounting, reach zones, dock, timer
 * sound, skip lengths), without importing the core: a browser bundle takes only these modules.
 */
export * from "./layout/zones";
export type { ZoneSpans } from "./layout/types";
export { ALARM_TONES, type SoundFile } from "./services/sounds";
export { MAX_PINNED_APPS, SKIP_LENGTHS } from "./services/settings-limits";
