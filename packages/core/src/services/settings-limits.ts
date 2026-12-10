/**
 * Limits on settings the panel and the admin remote both offer, apart from `settings.ts` so the
 * admin GUI can import them without the core (`@skyhold/core/panel-settings`).
 */

/** The skip lengths offered (ADR-030). */
export const SKIP_LENGTHS = [5, 10, 15, 30, 45, 60] as const;

/** How many apps the dock's top row holds beside Home, Timer, Resume, Missed and Apps. */
export const MAX_PINNED_APPS = 6;
