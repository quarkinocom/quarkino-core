/**
 * Automation providers (M45 T45.2a): translation, generation and vision. The
 * ones the core ships are the kernel's contribution
 * (`src/modules/kernel/providers.ts`); since M72 T72.4 nothing registers one by
 * being imported. A new vendor is a new file, listed there or in a module.
 *
 * Registering a provider does NOT enable it. An `AutomationProvider` row has to
 * name it and be switched on, and that row is where the credentials live.
 */
export * from "./types.js";
export * from "./define.js";
export * from "./registry.js";
export * from "./generation-registry.js";
export * from "./vision-registry.js";
