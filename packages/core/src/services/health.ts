/**
 * Health model (design 9): per-item status for the panel and admin remote, published at
 * `health.items`.
 */

import type { StateTree } from "../state";

export type HealthStatus = "ok" | "degraded" | "down";

export interface HealthItem {
	id: string;
	kind: "core" | "plugin" | "widget" | "view" | "adapter" | "store";
	status: HealthStatus;
	/** Short explanation. Never contains credentials. */
	reason?: string;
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

	report(
		id: string,
		kind: HealthItem["kind"],
		status: HealthStatus,
		reason?: string,
		visibility: HealthItem["visibility"] = "display",
	): void {
		const previous = this.items.get(id);
		if (
			previous &&
			previous.status === status &&
			previous.reason === reason &&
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
