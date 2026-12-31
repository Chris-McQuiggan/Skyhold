/**
 * The admin operations dispatcher (ADR-031 decision 4, admin remote design "Admin operations").
 * These modules are the whole admin surface: every operation the admin remote can run is in the
 * table below, and nothing else can run one. None is a command, so no exposure entry, grant or
 * plugin request can reach them.
 *
 * Each operation validates its arguments against a JSON Schema, says whether it needs re-auth,
 * and is written to the audit log (without secrets) by the admin host.
 */
import type { AdminServices } from "../services";
import { accountOperations } from "./account";
import type { Internals, Operation, OperationTable } from "./common";
import { configOperations } from "./config";
import { credentialOperations } from "./credentials";
import { panelOperations } from "./panel";
import { satelliteOperations } from "./satellite";
import { signInOperations } from "./sign-in";
import { systemOperations } from "./system";

export type { Internals, OpContext, Operation } from "./common";
export { diagnosticsBundle } from "./system";

export function createOperations(
	services: AdminServices,
	internals: Internals,
): Map<string, Operation> {
	const deps = { services, internals };
	const ops: OperationTable = {
		...accountOperations(deps),
		...configOperations(deps),
		...signInOperations(deps),
		...credentialOperations(deps),
		...panelOperations(deps),
		...systemOperations(deps),
		...satelliteOperations(deps),
	};
	// Each entry is checked against the contract (contract.ts); the host runs them by name, with
	// arguments validated against each one's schema.
	return new Map(Object.entries(ops) as Array<[string, Operation]>);
}
