/**
 * Health model (design 9): per-item status for the panel and admin remote, published at
 * `health.items`.
 */

import type { StateTree } from "../state";
import { logText, type HealthMessage } from "./health-text";

export type HealthStatus = "ok" | "degraded" | "down";

export interface HealthItem {
	id: string;
	kind: "core" | "plugin" | "widget" | "view" | "adapter" | "store";
	status: HealthStatus;
	/** Short explanation in English, for logs and older readers. Never contains credentials. */
	reason?: string;
	/** The same explanation for people, shown in their language (ADR-043). */
	messages?: HealthMessage[];
	/** Administrative details are visible only in the admin remote, not on the panel. */
	visibility: "display" | "admin";
	since: number;
}

export class HealthModel {
	private readonly items = new Map<string, HealthItem>();

	constructor(
		private readonly state: StateTree,
		private readonly now: () => number,
	) {
		this.publish();
	}

	/**
	 * `why` is messages for people (ADR-043), from which the English `reason` is rendered, or
	 * English alone where the text is not the host's own (a plugin's reason).
	 */
	report(
		id: string,
		kind: HealthItem["kind"],
		status: HealthStatus,
		why?: string | HealthMessage[],
		visibility: HealthItem["visibility"] = "display",
	): void {
		const messages = typeof why === "string" ? undefined : why;
		const reason = typeof why === "string" ? why : why && logText(why);
		const previous = this.items.get(id);
		if (
			previous &&
			previous.status === status &&
			previous.reason === reason &&
			JSON.stringify(previous.messages) === JSON.stringify(messages) &&
			previous.visibility === visibility
		)
			return;
		const item: HealthItem = {
			id,
			kind,
			status,
			visibility,
			since: previous?.status === status ? previous.since : this.now(),
		};
		if (reason !== undefined) item.reason = reason;
		if (messages) item.messages = messages;
		this.items.set(id, item);
		this.publish();
	}

	clear(id: string): void {
		if (this.items.delete(id)) this.publish();
	}

	overall(): HealthStatus {
		const statuses = [...this.items.values()].map((i) => i.status);
		if (statuses.includes("down")) return "down";
		if (statuses.includes("degraded")) return "degraded";
		return "ok";
	}

	private publish(): void {
		this.state.batch(() => {
			this.state.set("health.items", Object.fromEntries(this.items));
			this.state.set("health.overall", this.overall());
		});
	}
}
