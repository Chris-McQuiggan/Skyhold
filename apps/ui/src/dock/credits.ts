/** Credits that providers' terms require (ADR-034), each once, in the order first met. */
import { instanceEntry } from "../capabilities";

const CAPABILITIES = ["transit.status", "transit.departures"];

export function dataCredits(byInstance: Record<string, unknown>): string[] {
	const out = new Set<string>();
	for (const id of Object.keys(byInstance))
		for (const capability of CAPABILITIES) {
			const data = instanceEntry<{ attribution?: string[] }>(
				byInstance,
				id,
				capability,
			)?.data;
			for (const credit of data?.attribution ?? []) out.add(credit);
		}
	return [...out];
}
