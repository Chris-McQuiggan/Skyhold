/**
 * Tests run on the reference panel's shape, a 1080x1920 portrait window, unless a test sets
 * another (happy-dom's default window is landscape).
 */
import { beforeEach } from "vitest";

export function setViewport(width: number, height: number): void {
	(
		window as unknown as {
			happyDOM: { setViewport(v: { width: number; height: number }): void };
		}
	).happyDOM.setViewport({ width, height });
}

beforeEach(() => setViewport(1080, 1920));
