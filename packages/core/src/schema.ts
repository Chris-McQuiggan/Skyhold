/**
 * The JSON Schema subset validator lives in the SDK, so plugin authors can check their manifests
 * with it (ADR-035); the core re-exports it for its own edges.
 */
export * from "@skyhold/sdk/schema";
