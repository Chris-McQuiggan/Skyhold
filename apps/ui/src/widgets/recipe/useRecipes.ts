/** Reading the `recipes` capability and its queries (ADR-020) from the Recipe widget. */
import type { RecipesQueries, RecipesQueryName } from "@skyhold/sdk";
import { useCapabilityQuery } from "../../capabilities";

export type QueryResult<Q extends RecipesQueryName> =
	| { ok: true; result: RecipesQueries[Q]["result"] }
	| { ok: false; code: string };

export function useRecipeQuery() {
	const ask = useCapabilityQuery();
	return async <Q extends RecipesQueryName>(
		query: Q,
		params: RecipesQueries[Q]["params"],
	): Promise<QueryResult<Q>> => {
		const outcome = await ask<RecipesQueries[Q]["result"]>(
			"recipes",
			query,
			params,
		);
		return outcome.ok
			? { ok: true, result: outcome.result }
			: { ok: false, code: outcome.error.code };
	};
}
