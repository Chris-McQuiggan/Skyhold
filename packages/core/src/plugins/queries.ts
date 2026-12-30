/**
 * Capability queries (ADR-020). A consumer asks for on-demand provider data (a page of photos,
 * one photo's detail); the core picks the provider, checks the parameters, asks the plugin,
 * checks the result, rewrites media refs to media URLs (ADR-019) and returns it.
 *
 * Ids: every id and cursor that reaches a consumer (in state and in results) is prefixed with
 * the provider instance, `<instanceId>/<id>`, so several providers of one capability cannot
 * collide. Ids coming back in query parameters are stripped of the prefix before the plugin sees
 * them, and route the query to that instance. Ids from different instances in one query are
 * refused.
 *
 * Routing without ids: the provider consumers currently see for the capability, if it answers
 * the query; otherwise another running instance that does.
 *
 * Widgets with a source mapping (ADR-029): a query made for a widget carries its widget id. When
 * the widget's configured widget maps the capability, the query goes only to the instances it
 * resolves to, and ids of any other instance are refused with `not-allowed`. The core gives those
 * instances itself when it asks for an app that is not open.
 *
 * A search that the core is making already is not made twice: an app that makes the same meanwhile gets
 * the same answer.
 */
import { CAPABILITY_QUERIES, project, QUERY_LIMITS } from "@skyhold/sdk";
import type { Logger } from "../log";
import type { CapabilityStore } from "./capability-store";
import type { PluginHost } from "./host";
import type { MediaService } from "./media";

export type QueryErrorCode =
	| "unknown-query"
	| "invalid-params"
	| "no-provider"
	| "unavailable"
	| "timeout"
	| "provider-error"
	| "invalid-result"
	| "too-large"
	| "not-allowed"
	| "cancelled";

export type QueryOutcome =
	| { ok: true; result: unknown }
	| {
			ok: false;
			error: {
				code: QueryErrorCode;
				message: string;
				/** A provider's own code for an explainable failure (a `PluginError` code). */
				reason?: string;
			};
	  };

/** Separates the provider instance from the provider's own id. Instance ids never contain it. */
const ID_SEPARATOR = "/";

export function prefixId(instanceId: string, id: string): string {
	return `${instanceId}${ID_SEPARATOR}${id}`;
}

/** Split a consumer-visible id into instance and provider id, or null if it has no prefix. */
export function splitId(id: string): { instanceId: string; id: string } | null {
	const at = id.indexOf(ID_SEPARATOR);
	return at > 0 ? { instanceId: id.slice(0, at), id: id.slice(at + 1) } : null;
}

const failure = (code: QueryErrorCode, message: string): QueryOutcome => ({
	ok: false,
	error: { code, message },
});

function jsonBytes(text: string): number {
	// Characters are a lower bound on UTF-8 bytes; only encode when it could matter.
	return text.length * 3 <= QUERY_LIMITS.maxResultBytes
		? text.length
		: new TextEncoder().encode(text).byteLength;
}

/** The instances a widget's mapping resolves a capability to; undefined when it is not mapped. */
export type WidgetSources = (
	widgetId: string,
	capability: string,
) => string[] | undefined;

export class QueryService {
	private widgetSources: WidgetSources = () => undefined;
	/** Told each answer, as its consumer gets it. */
	onAnswer: (query: string, result: unknown) => void = () => undefined;
	/** The searches that the core itself is making now. */
	private readonly searches = new Map<string, Promise<QueryOutcome>>();

	/** Set by the core: where each widget's mapped capabilities come from (ADR-029). */
	setWidgetSources(sources: WidgetSources): void {
		this.widgetSources = sources;
	}

	constructor(
		private readonly host: PluginHost,
		private readonly capabilities: CapabilityStore,
		private readonly media: MediaService,
		private readonly log: Logger,
	) {}

	/**
	 * `signal` ends the query while it is still queued, when its consumer has gone away. `asker` is the
	 * widget the query is made for, added by the renderer's widget host, or the instances that an app
	 * takes the capability from.
	 */
	async query(
		capability: string,
		query: string,
		params: unknown,
		signal?: AbortSignal,
		asker?: string | readonly string[],
	): Promise<QueryOutcome> {
		const def = CAPABILITY_QUERIES[capability];
		if (!def || !def.queries.includes(query))
			return failure("unknown-query", `${capability} has no query ${query}`);
		const problem = def.checkQuery(query, params ?? {});
		if (problem) return failure("invalid-params", problem);

		// Strip provider prefixes from ids in the parameters and note which instances they name.
		const named = new Set<string>();
		let unprefixed = false;
		const stripped = def.mapIds("params", query, params ?? {}, (id) => {
			const parts = splitId(id);
			if (!parts) {
				unprefixed = true;
				return id;
			}
			named.add(parts.instanceId);
			return parts.id;
		});
		if (unprefixed)
			return failure("invalid-params", "Ids must come from this hub's results");
		if (named.size > 1)
			return failure(
				"invalid-params",
				"Ids from different providers cannot be mixed",
			);

		const [target] = named;
		const mapped =
			typeof asker === "string" ? this.widgetSources(asker, capability) : asker;
		let instanceId: string | undefined;
		if (mapped) {
			// The widget's mapping is the boundary: never another instance (ADR-029).
			if (target && !mapped.includes(target))
				return failure("not-allowed", "That source is not available here");
			instanceId =
				target ?? mapped.find((i) => this.answers(i, capability, query));
			if (!instanceId)
				return failure("unavailable", `Nothing answers ${query} at the moment`);
		} else {
			// A restricted instance answers only widgets whose source mapping names it (ADR-029).
			if (target && !this.capabilities.isReachable(target))
				return failure("not-allowed", "That source is not available here");
			instanceId = target ?? this.pick(capability, query);
		}
		if (!instanceId || !this.answers(instanceId, capability, query))
			return failure(
				target ? "unavailable" : "no-provider",
				`Nothing answers ${query} at the moment`,
			);

		const search = JSON.stringify([instanceId, query, stripped]);
		const answer =
			this.searches.get(search) ??
			this.answer(instanceId, capability, query, stripped, signal);
		// What a consumer asks that can go away may stay without an answer, so that is for it alone.
		if (signal || !query.endsWith(".search")) return answer;
		this.searches.set(search, answer);
		return answer.finally(() => this.searches.delete(search));
	}

	/** One instance's answer, checked, with its ids and media refs as consumers see them. */
	private async answer(
		instanceId: string,
		capability: string,
		query: string,
		params: unknown,
		signal: AbortSignal | undefined,
	): Promise<QueryOutcome> {
		const def = CAPABILITY_QUERIES[capability]!;
		const reply = await this.host.query(
			instanceId,
			capability,
			query,
			params,
			signal,
		);
		if (reply.error?.message === "cancelled")
			return failure("cancelled", "The consumer went away");
		if (reply.error) {
			const message = reply.error.message;
			const code: QueryErrorCode =
				message === "timeout"
					? "timeout"
					: message === "connection lost" || message === "not connected"
						? "unavailable"
						: "provider-error";
			this.log.warn("Capability query failed", { instanceId, query, code });
			const outcome = failure(
				code,
				code === "provider-error" ? "The provider could not answer" : message,
			);
			const reason = reply.error.data?.code;
			if (
				code === "provider-error" &&
				!outcome.ok &&
				typeof reason === "string" &&
				/^[a-z][a-z-]{0,39}$/.test(reason)
			)
				outcome.error.reason = reason;
			return outcome;
		}

		if (
			jsonBytes(JSON.stringify(reply.result) ?? "") >
			QUERY_LIMITS.maxResultBytes
		) {
			this.log.warn("Capability query result too large", { instanceId, query });
			return failure("too-large", "The provider's answer was too large");
		}
		// Checked and projected onto the contract by its spec, the only validator: unknown fields
		// dropped, invalid optional values dropped, text normalised (ADR-041).
		const projected = Object.hasOwn(def.resultSpecs, query)
			? project(def.resultSpecs[query], reply.result)
			: ({ ok: false, error: "no result spec" } as const);
		if (!projected.ok) {
			this.log.warn("Rejected capability query result", {
				instanceId,
				query,
				problem: projected.error,
			});
			return failure("invalid-result", "The provider's answer was not valid");
		}
		if (projected.dropped.length)
			this.log.warn("Dropped invalid optional query result fields", {
				instanceId,
				query,
				fields: projected.dropped.slice(0, 20),
			});
		let result = def.mapIds("result", query, projected.value, (id) =>
			prefixId(instanceId, id),
		);
		if (def.mapRefs)
			result = def.mapRefs(query, result, (ref) =>
				this.media.url(instanceId, ref),
			);
		this.onAnswer(query, result);
		return { ok: true, result };
	}

	/**
	 * Prefix ids and rewrite media refs in validated `state.update` data (used by the capability
	 * store), so consumers can pass them straight back in queries.
	 */
	mapState(instanceId: string, capability: string, data: unknown): unknown {
		const def = CAPABILITY_QUERIES[capability];
		if (!def) return data;
		const withIds = def.mapIds("state", "", data, (id) =>
			prefixId(instanceId, id),
		);
		return def.mapRefs
			? def.mapRefs("state", withIds, (ref) => this.media.url(instanceId, ref))
			: withIds;
	}

	private answers(
		instanceId: string,
		capability: string,
		query: string,
	): boolean {
		const s = this.host.status(instanceId);
		return (
			!!s &&
			(s.status === "ok" || s.status === "degraded") &&
			s.provides.includes(capability) &&
			s.queries.includes(query)
		);
	}

	private pick(capability: string, query: string): string | undefined {
		const running = this.host
			.statuses()
			.filter(
				(s) =>
					!this.capabilities.isRestricted(s.instanceId) &&
					this.answers(s.instanceId, capability, query),
			)
			.map((s) => s.instanceId);
		const selected = this.capabilities.selectedProvider(capability);
		return selected && running.includes(selected) ? selected : running[0];
	}
}
