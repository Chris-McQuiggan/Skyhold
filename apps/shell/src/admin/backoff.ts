/**
 * Sign-in backoff (admin remote design "Storage and checks"): after 5 failed sign-ins from one
 * address, each further try from it waits 30 seconds, doubling up to 15 minutes. After 20
 * failures in an hour from any address, every sign-in waits the same way. A success from an
 * address clears that address only.
 */
export const FREE_TRIES = 5;
export const GLOBAL_LIMIT = 20;
export const BASE_MS = 30_000;
export const MAX_MS = 15 * 60_000;
const HOUR = 60 * 60_000;

interface AddressState {
	failures: number;
	last: number;
}

const delay = (excess: number) =>
	excess <= 0 ? 0 : Math.min(MAX_MS, BASE_MS * 2 ** (excess - 1));

export class SignInBackoff {
	private readonly byAddress = new Map<string, AddressState>();
	private recent: number[] = [];

	constructor(private readonly now: () => number = Date.now) {}

	/** Milliseconds until a sign-in from this address may be tried; 0 when allowed. */
	waitMs(address: string): number {
		const at = this.now();
		this.recent = this.recent.filter((t) => at - t < HOUR);
		let until = 0;
		const a = this.byAddress.get(address);
		if (a) until = a.last + delay(a.failures - FREE_TRIES + 1);
		if (this.recent.length >= GLOBAL_LIMIT) {
			const last = this.recent[this.recent.length - 1]!;
			until = Math.max(
				until,
				last + delay(this.recent.length - GLOBAL_LIMIT + 1),
			);
		}
		return Math.max(0, until - at);
	}

	fail(address: string): void {
		const at = this.now();
		const a = this.byAddress.get(address) ?? { failures: 0, last: 0 };
		a.failures++;
		a.last = at;
		this.byAddress.set(address, a);
		this.recent.push(at);
		// Bound memory: forget addresses quiet for a day.
		if (this.byAddress.size > 1000)
			for (const [k, v] of this.byAddress)
				if (at - v.last > 24 * HOUR) this.byAddress.delete(k);
	}

	succeed(address: string): void {
		this.byAddress.delete(address);
	}
}
