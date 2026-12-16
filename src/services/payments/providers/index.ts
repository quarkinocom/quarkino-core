/**
 * Payment providers (M29 T29.24). The gateways the core ships are the payments
 * module's contribution (`src/modules/payments/domain.ts`, M81 T81.7); since
 * M72 T72.4 nothing registers one by being imported. A new gateway is a new
 * file, listed there.
 */
export * from "./types.js";
export * from "./define.js";
export * from "./registry.js";
