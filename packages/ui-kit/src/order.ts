/** `ids` in the chosen order; those not in it follow, in the order given. */
export function inOrder(
	ids: readonly string[],
	order: readonly string[],
): string[] {
	const known = new Set(ids);
	const chosen = order.filter((id) => known.has(id));
	const placed = new Set(chosen);
	return [...chosen, ...ids.filter((id) => !placed.has(id))];
}

/**
 * `all` after `id` takes the place of `target` among the `shown` ones. Those that are not shown
 * keep their places.
 */
export function moved(
	all: readonly string[],
	shown: readonly string[],
	id: string,
	target: string,
): string[] {
	const next = [...shown];
	const to = next.indexOf(target);
	const from = next.indexOf(id);
	if (from < 0 || to < 0) return [...all];
	next.splice(from, 1);
	next.splice(to, 0, id);
	const visible = new Set(shown);
	let i = 0;
	return all.map((a) => (visible.has(a) ? next[i++]! : a));
}
