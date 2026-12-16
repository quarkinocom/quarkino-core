import { composedDerived } from "../modules/composed.js";
import { buildCatalogueTable, type MessageCatalogue } from "./catalogue.js";
import { FALLBACK_LOCALE } from "./locales.js";
import { interpolate } from "./interpolate.js";
import { isActivePseudoLocale, pseudoize } from "./pseudo.js";

/**
 * The message-key catalog engine (M27 T27.3) — the single primitive every
 * human-facing string resolves through. Keys are stable `domain.reason` strings
 * (e.g. `user.not_found`); the coarse ERROR_CODES double as keys for the generic
 * handler messages (back-compat with `resolveErrorMessage`).
 *
 * `resolveMessage` never throws on a key it lacks and never returns blank: it walks
 *   requested locale → the `en` baseline → the caller's `fallback` → the key
 * itself, then interpolates `{param}` placeholders. `en` is the authoring
 * baseline (always complete); a parity test (T27.12) guarantees every other
 * first-party locale has the same key set, unit by unit.
 *
 * What it resolves against is the composition's (M72 T72.6): the kernel's
 * catalogues, each enabled module's, and the operator's directory. A disabled
 * module's messages are not in it, so nothing can resolve one. The kernel
 * keeps no list of the catalogues (M76 D76.4): where nothing is composed a
 * message is refused by name, not resolved to its key, so a caller that runs
 * outside its process's composition is found rather than shown a key.
 */

const table = composedDerived<MessageCatalogue, ReturnType<typeof buildCatalogueTable>>(
  "messages",
  buildCatalogueTable,
);

/**
 * Messages registered at run time over whatever is composed: by tests, and by
 * any future runtime-override layer (IDEA-27.10). Every composition answers
 * with them.
 */
const overlay = new Map<string, Readonly<Record<string, string>>>();

function lookup(locale: string, key: string): string | undefined {
  return overlay.get(locale)?.[key] ?? table().byLocale.get(locale)?.[key];
}

export interface ResolveOptions {
  params?: Record<string, string | number>;
  /** English default (e.g. an AppError's own message) used before the key literal. */
  fallback?: string;
}

/**
 * Resolve `key` in `locale`. Fallback chain: locale → `en` baseline → `fallback`
 * → the key literal. The chosen template is then interpolated with `params`.
 */
export function resolveMessage(key: string, locale: string, options: ResolveOptions = {}): string {
  // Pseudo-locale (en-XA, T27.12): render the en template bracketed + accented so
  // a QA pass spots any un-keyed leak. Pseudoize BEFORE interpolation so `{param}`
  // placeholders survive; param VALUES stay plain (they're data, not copy).
  if (isActivePseudoLocale(locale)) {
    const base = lookup(FALLBACK_LOCALE, key) ?? options.fallback ?? key;
    return interpolate(pseudoize(base), options.params);
  }
  const template = lookup(locale, key) ?? lookup(FALLBACK_LOCALE, key) ?? options.fallback ?? key;
  return interpolate(template, options.params);
}

/**
 * Register (or extend) a locale's catalog at runtime — used by tests and by any
 * future runtime-override layer (IDEA-27.10). Merges over the existing entries.
 */
export function registerCatalog(locale: string, messages: Readonly<Record<string, string>>): void {
  overlay.set(locale, { ...overlay.get(locale), ...messages });
}

/** The unit that owns each message namespace (the part of a key before its first dot). */
export function messageNamespaceOwners(): ReadonlyMap<string, string> {
  return table().namespaces;
}

/** Whether a key is present in a locale (dev-mode "unmapped key" checks). */
export function keyExists(key: string, locale: string = FALLBACK_LOCALE): boolean {
  return lookup(locale, key) !== undefined;
}

/** All keys registered for a locale (parity tooling). */
export function catalogKeys(locale: string): string[] {
  return [
    ...new Set([
      ...Object.keys(table().byLocale.get(locale) ?? {}),
      ...Object.keys(overlay.get(locale) ?? {}),
    ]),
  ];
}

/** The union of keys across every registered locale (parity tooling). */
export function allCatalogKeys(): string[] {
  const set = new Set<string>();
  for (const locale of catalogLocales()) for (const key of catalogKeys(locale)) set.add(key);
  return [...set];
}

/** The locales that currently have a catalog registered. */
export function catalogLocales(): string[] {
  return [...new Set([...table().byLocale.keys(), ...overlay.keys()])];
}
