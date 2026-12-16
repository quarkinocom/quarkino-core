/**
 * The shipping providers (M29 T29.23). Only `manual` ships, and it is
 * commerce's contribution (`src/modules/commerce/providers.ts`); since M72
 * T72.4 nothing registers one by being imported. A real carrier is a module
 * contributing a provider, never an edit to the core.
 */
export * from "./types.js";
export * from "./define.js";
export * from "./registry.js";
