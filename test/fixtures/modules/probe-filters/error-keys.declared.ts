import type { DeclaredErrorKeys } from "../../../../src/modules/error-key-seams.js";

/**
 * The keys this module's value filters return as refusals, which the core
 * throws (#1419). `npm run gen:error-keys` cannot read them at the throw, so
 * they are listed here and join `error-keys.generated.ts` with the status and
 * code the core throws them with.
 */
export const DECLARED_ERROR_KEYS: DeclaredErrorKeys = {
  "commerce.cartLine.validate": ["probe_filters.one_per_cart"],
  "content.entry.beforePublish": ["probe_filters.needs_summary"],
};
