import { FALLBACK_LOCALE } from "./locales.js";
import { registerCatalog, resolveMessage } from "./message-catalog.js";

/**
 * The default locale every request falls back to when nothing else resolves.
 * (Locale NEGOTIATION — which language to answer in — is `request-locale.ts`;
 * this constant is the catalog's baseline, always a complete authoring locale.)
 */
export const DEFAULT_LOCALE = FALLBACK_LOCALE;

/**
 * Resolve the human-readable message for an error `code` in a `locale`. Kept as
 * the back-compat façade over the M27 message-key engine (`resolveMessage`): the
 * coarse `code` is used as the catalog key, and the caller's `fallback` (the
 * error's own English string) is used before the key literal — so any code not
 * yet migrated keeps its current wording exactly.
 */
export function resolveErrorMessage(code: string, locale: string, fallback: string): string {
  return resolveMessage(code, locale, { fallback });
}

// Re-export so existing callers/tests keep importing `registerCatalog` from here.
export { registerCatalog };
