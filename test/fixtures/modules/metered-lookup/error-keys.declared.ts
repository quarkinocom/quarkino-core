import type { DeclaredErrorKeys } from "../../../../src/modules/error-key-seams.js";

/**
 * The keys this module hands the core to throw (#1419). `npm run gen:error-keys`
 * cannot read them at the throw, which is the core's, so they are listed here
 * and join `error-keys.generated.ts` with the status and code the core throws
 * them with.
 */
export const DECLARED_ERROR_KEYS: DeclaredErrorKeys = {
  // The 429 of a lookup started too often (`startLookup`, M81 T81.18).
  tooManyRequests: ["metered_lookup.too_many"],
};
