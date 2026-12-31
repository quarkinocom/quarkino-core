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
 *   requested locale → its parent (`pt-br` → `pt`) → the `en` baseline → the
 * caller's `fallback` → the key itself, then interpolates `{param}`
 * placeholders. At each locale an operator's override wins over the base
 * (ADR D-012 B). `en` is the authoring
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
 * Messages registered at run time over whatever is composed, by tests. Every
 * composition answers with them. They are part of the BASE: an override is
 * checked against them as against a catalogue.
 */
const overlay = new Map<string, Readonly<Record<string, string>>>();

/** An operator's overrides, by locale then key (ADR D-012 C). */
export type MessageOverrideSnapshot = ReadonlyMap<string, ReadonlyMap<string, string>>;

const NO_OVERRIDES: MessageOverrideSnapshot = new Map();

/**
 * The instance's overrides, as this process last loaded them (ADR D-012 E).
 *
 * A snapshot, swapped whole, because `resolveMessage` is synchronous and on
 * every hot path: a lookup never awaits, and never sees half a reload. The
 * loader (`services/i18n/message-override-runtime.ts`) keeps it current; this
 * file never reads the database.
 */
let overrides: MessageOverrideSnapshot = NO_OVERRIDES;

/** Swap in a freshly loaded set of overrides. An empty map restores the base everywhere. */
export function installMessageOverrides(snapshot: MessageOverrideSnapshot): void {
  overrides = snapshot.size === 0 ? NO_OVERRIDES : snapshot;
}

/** The overrides this process answers with now (diagnostics and tests). */
export function installedMessageOverrides(): MessageOverrideSnapshot {
  return overrides;
}

/** The base text of `key` in exactly `locale`: a catalogue's, or a test's, never an override. */
export function baseMessage(locale: string, key: string): string | undefined {
  return overlay.get(locale)?.[key] ?? table().byLocale.get(locale)?.[key];
}

function lookup(locale: string, key: string): string | undefined {
  // With no overrides, which is every instance until an operator writes one,
  // this is one size test before the table, as it was before overrides.
  if (overrides.size !== 0) {
    const override = overrides.get(locale)?.get(key);
    if (override !== undefined) return override;
  }
  return baseMessage(locale, key);
}

/**
 * The parent of a locale by RFC 4647 lookup truncation: the last subtag goes,
 * and a single-letter subtag left at the end goes with it (`zh-hant-x-a` →
 * `zh-hant`). Undefined for a locale with no subtag.
 */
export function parentLocale(locale: string): string | undefined {
  let at = locale.lastIndexOf("-");
  if (at <= 0) return undefined;
  let parent = locale.slice(0, at);
  at = parent.lastIndexOf("-");
  if (at > 0 && parent.length - at === 2) parent = parent.slice(0, at);
  return parent;
}

/** The requested locale, then each parent, then `en`: the first that answers. */
function chain(
  locale: string,
  key: string,
  find: (locale: string, key: string) => string | undefined,
): string | undefined {
  const own = find(locale, key);
  if (own !== undefined) return own;
  // Only on a miss: the common path never reads a parent.
  for (const parent of parentsOf(locale)) {
    const found = find(parent, key);
    if (found !== undefined) return found;
  }
  return locale === FALLBACK_LOCALE ? undefined : find(FALLBACK_LOCALE, key);
}

const NO_PARENTS: readonly string[] = Object.freeze([]);
const parentLists = new Map<string, readonly string[]>();
/** Bounds the memo: a locale tag is negotiated, but a test may pass any string. */
const PARENT_LISTS_HELD = 512;

/**
 * Every parent of `locale`, nearest first, remembered: on a miss this is one
 * map read rather than slicing the tag on every lookup (#20 D14, measured).
 */
function parentsOf(locale: string): readonly string[] {
  let parents = parentLists.get(locale);
  if (parents === undefined) {
    const found: string[] = [];
    for (let parent = parentLocale(locale); parent; parent = parentLocale(parent)) {
      found.push(parent);
    }
    parents = found.length === 0 ? NO_PARENTS : Object.freeze(found);
    if (parentLists.size >= PARENT_LISTS_HELD) parentLists.clear();
    parentLists.set(locale, parents);
  }
  return parents;
}

/**
 * The base text a reader of `locale` would see without any override: the
 * locale's, its parent's, or `en`'s. What an override replaced, and what its
 * digest is taken over.
 */
export function baseMessageFor(locale: string, key: string): string | undefined {
  return chain(locale, key, baseMessage);
}

export interface ResolveOptions {
  params?: Record<string, string | number>;
  /** English default (e.g. an AppError's own message) used before the key literal. */
  fallback?: string;
}

/**
 * Resolve `key` in `locale`. Fallback chain: locale → its parent → `en`
 * baseline → `fallback` → the key literal, an override winning at each locale.
 * The chosen template is then interpolated with `params`.
 */
export function resolveMessage(key: string, locale: string, options: ResolveOptions = {}): string {
  // Pseudo-locale (en-XA, T27.12): render the en template bracketed + accented so
  // a QA pass spots any un-keyed leak. Pseudoize BEFORE interpolation so `{param}`
  // placeholders survive; param VALUES stay plain (they're data, not copy). The
  // `en` text is the effective one, override included, so a QA pass sees what a
  // reader would.
  if (isActivePseudoLocale(locale)) {
    const base = lookup(FALLBACK_LOCALE, key) ?? options.fallback ?? key;
    return interpolate(pseudoize(base), options.params);
  }
  const template = chain(locale, key, lookup) ?? options.fallback ?? key;
  return interpolate(template, options.params);
}

/**
 * Register (or extend) a locale's catalog at runtime, for tests. Merges over
 * the existing entries.
 */
export function registerCatalog(locale: string, messages: Readonly<Record<string, string>>): void {
  overlay.set(locale, { ...overlay.get(locale), ...messages });
}

/** The unit that owns each message namespace (the part of a key before its first dot). */
export function messageNamespaceOwners(): ReadonlyMap<string, string> {
  return table().namespaces;
}

/**
 * The words of a `...search_words` message in each of `locales`: a list apart by
 * commas, shown to nobody and matched by a search. None where there is no such message.
 */
export function searchWordsAt(key: string, locales: readonly string[]): string[] {
  const words = locales.flatMap((locale) =>
    (lookup(locale, key) ?? "").split(/[,،]/).map((word) => word.trim()),
  );
  return [...new Set(words.filter((word) => word !== ""))];
}

/** Whether a key is present in a locale (dev-mode "unmapped key" checks). */
export function keyExists(key: string, locale: string = FALLBACK_LOCALE): boolean {
  return baseMessage(locale, key) !== undefined;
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

const sortedKeys = new Map<string, { table: unknown; overlay: unknown; keys: readonly string[] }>();

/**
 * The keys of a locale, sorted, remembered while the catalogue is the same: the
 * messages screen pages through them on every request (#20 D14). A new table
 * (a recomposition) or a test's `registerCatalog` is a new list.
 */
export function sortedCatalogKeys(locale: string): readonly string[] {
  const current = { table: table(), overlay: overlay.get(locale) };
  const held = sortedKeys.get(locale);
  if (held && held.table === current.table && held.overlay === current.overlay) return held.keys;
  const keys = Object.freeze(catalogKeys(locale).sort());
  sortedKeys.set(locale, { ...current, keys });
  return keys;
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
