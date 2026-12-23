import { FALLBACK_LOCALE, isLocaleCode } from "./locales.js";

/**
 * One unit's messages in one locale (M72 T72.6).
 *
 * The kernel and each module ship their own catalogues, in their own tree, and
 * contribute them through `contributes.messages`; an operator's
 * `QUARKINO_LOCALES_DIR` adds more, one file per unit per locale. A catalogue
 * names the unit whose messages it translates, which for a directory file is
 * not the contributor: `fr/commerce.json` is commerce's messages in French.
 *
 * Kept free of the registry (`message-catalog.ts`), which imports every
 * first-party catalogue: a unit's index defines its catalogues with this, and
 * importing the registry from there would be a cycle.
 */

export interface MessageCatalogue {
  /** The locale its messages are in. */
  readonly locale: string;
  /** The unit whose messages these are: `kernel`, or a module's id. */
  readonly unit: string;
  readonly messages: Readonly<Record<string, string>>;
}

const UNIT = /^[a-z][a-z0-9_]*$/;
/** `domain.reason` segments; the coarse error codes (`NOT_FOUND`) double as keys. */
const KEY = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*$/;

/** Hold a catalogue to the registry's rules. Registers nothing. */
export function defineCatalogue(catalogue: MessageCatalogue): MessageCatalogue {
  const name = `The "${String(catalogue.unit)}" catalogue in "${String(catalogue.locale)}"`;
  if (!isLocaleCode(catalogue.locale)) {
    throw new Error(
      `${name}: a locale code is a lower-case language subtag, then any subtags (de, pt-br).`,
    );
  }
  if (typeof catalogue.unit !== "string" || !UNIT.test(catalogue.unit)) {
    throw new Error(`${name}: it names its unit by the unit's snake_case id.`);
  }
  const messages = catalogue.messages as unknown;
  if (typeof messages !== "object" || messages === null || Array.isArray(messages)) {
    throw new Error(`${name}: its messages are an object of key to message.`);
  }
  const problems: string[] = [];
  for (const [key, message] of Object.entries(messages)) {
    if (!KEY.test(key)) problems.push(`"${key}" is not a message key (domain.reason)`);
    else if (typeof message !== "string" || !message.trim()) {
      problems.push(`"${key}" is ${typeof message === "string" ? "blank" : `a ${typeof message}`}`);
    }
  }
  if (problems.length > 0) throw new Error(`${name}: ${problems.join("; ")}.`);
  return Object.freeze({
    locale: catalogue.locale,
    unit: catalogue.unit,
    messages: Object.isFrozen(messages)
      ? (messages as Readonly<Record<string, string>>)
      : Object.freeze({ ...(messages as Record<string, string>) }),
  });
}

/** The namespace a key belongs to: the part before its first dot. */
export function namespaceOf(key: string): string {
  const dot = key.indexOf(".");
  return dot === -1 ? key : key.slice(0, dot);
}

export interface CatalogueTable {
  /** Every message of each locale, whichever unit's. */
  readonly byLocale: ReadonlyMap<string, Readonly<Record<string, string>>>;
  /** The unit that owns each namespace. */
  readonly namespaces: ReadonlyMap<string, string>;
}

/**
 * The catalogues merged per locale. Refuses a key two units both declare in
 * one locale, since one would silently shadow the other, and a namespace two
 * units both use: a namespace has one owner, so a module's keys can never be
 * mistaken for the kernel's, and a key cannot move between owners unnoticed.
 */
export function buildCatalogueTable(catalogues: readonly MessageCatalogue[]): CatalogueTable {
  const byLocale = new Map<string, Record<string, string>>();
  const ownerOfKey = new Map<string, string>();
  const namespaces = new Map<string, string>();
  for (const { locale, unit, messages } of catalogues) {
    let merged = byLocale.get(locale);
    if (!merged) {
      merged = {};
      byLocale.set(locale, merged);
    }
    for (const [key, message] of Object.entries(messages)) {
      const namespace = namespaceOf(key);
      const owner = namespaces.get(namespace);
      if (owner !== undefined && owner !== unit) {
        throw new Error(
          `The message namespace "${namespace}" is used by "${owner}" and by "${unit}" ` +
            `("${key}"). A namespace has one owner: prefix a unit's keys with its own.`,
        );
      }
      namespaces.set(namespace, unit);
      const at = `${locale}\u0000${key}`;
      const first = ownerOfKey.get(at);
      if (first !== undefined) {
        throw new Error(
          `The message "${key}" is declared twice in "${locale}": by "${first}" and by "${unit}".`,
        );
      }
      ownerOfKey.set(at, unit);
      merged[key] = message;
    }
  }
  for (const merged of byLocale.values()) Object.freeze(merged);
  return { byLocale, namespaces };
}

export interface ParityGap {
  readonly unit: string;
  readonly locale: string;
  /** In the unit's baseline and not in this locale: resolved through the fallback chain. */
  readonly missing: readonly string[];
  /** In this locale and not in the unit's baseline: never looked up. */
  readonly extra: readonly string[];
}

/**
 * Each unit's catalogue in every locale held to its baseline (`en`), key for
 * key. A locale with no catalogue for a unit is missing every one of its keys.
 * What is missing still resolves, in the baseline; this says so before a
 * reader meets it.
 */
export function catalogueParity(
  catalogues: readonly MessageCatalogue[],
  locales: readonly string[],
  baseline: string = FALLBACK_LOCALE,
): ParityGap[] {
  const keys = new Map<string, Map<string, Set<string>>>();
  for (const { unit, locale, messages } of catalogues) {
    let byLocale = keys.get(unit);
    if (!byLocale) {
      byLocale = new Map();
      keys.set(unit, byLocale);
    }
    const set = byLocale.get(locale) ?? new Set<string>();
    for (const key of Object.keys(messages)) set.add(key);
    byLocale.set(locale, set);
  }
  const gaps: ParityGap[] = [];
  for (const [unit, byLocale] of keys) {
    const base = byLocale.get(baseline) ?? new Set<string>();
    const others = new Set([...locales, ...byLocale.keys()]);
    others.delete(baseline);
    for (const locale of others) {
      const present = byLocale.get(locale) ?? new Set<string>();
      const missing = [...base].filter((key) => !present.has(key)).sort();
      const extra = [...present].filter((key) => !base.has(key)).sort();
      if (missing.length > 0 || extra.length > 0) gaps.push({ unit, locale, missing, extra });
    }
  }
  return gaps.sort((a, b) => a.locale.localeCompare(b.locale) || a.unit.localeCompare(b.unit));
}

/** One line per gap, naming the unit, the locale and the first keys, for a log or a terminal. */
export function describeParityGaps(gaps: readonly ParityGap[], shown = 5): string[] {
  const list = (keys: readonly string[]) =>
    keys.slice(0, shown).join(", ") +
    (keys.length > shown ? `, and ${keys.length - shown} more` : "");
  return gaps.map(({ unit, locale, missing, extra }) =>
    [
      `${locale}/${unit}:`,
      missing.length > 0 ? `${missing.length} missing (${list(missing)})` : "",
      extra.length > 0 ? `${extra.length} not in the baseline (${list(extra)})` : "",
    ]
      .filter(Boolean)
      .join(" "),
  );
}

export interface UnitCoverage {
  readonly unit: string;
  /** Keys the unit's baseline has. */
  readonly keys: number;
  /** Of those, the keys this locale has a message for. */
  readonly translated: number;
}

export interface LocaleCoverage {
  readonly locale: string;
  readonly keys: number;
  readonly translated: number;
  /** Per unit, in unit order; a unit with no baseline catalogue is not counted. */
  readonly units: readonly UnitCoverage[];
}

/**
 * How much of the baseline each locale translates, unit by unit (D-012 A): what
 * the language list answers, so an operator sees "82 %" before enabling one.
 * A key the locale has and the baseline does not is not counted: it is never
 * looked up. The baseline itself is complete by construction.
 */
export function catalogueCoverage(
  catalogues: readonly MessageCatalogue[],
  locales: readonly string[],
  baseline: string = FALLBACK_LOCALE,
): LocaleCoverage[] {
  const keys = new Map<string, Map<string, Set<string>>>();
  for (const { unit, locale, messages } of catalogues) {
    const byLocale = keys.get(unit) ?? new Map<string, Set<string>>();
    keys.set(unit, byLocale);
    const set = byLocale.get(locale) ?? new Set<string>();
    for (const key of Object.keys(messages)) set.add(key);
    byLocale.set(locale, set);
  }
  const units = [...keys.keys()].sort();
  return locales.map((locale) => {
    const perUnit: UnitCoverage[] = [];
    for (const unit of units) {
      const byLocale = keys.get(unit)!;
      const base = byLocale.get(baseline);
      if (!base || base.size === 0) continue;
      const present = byLocale.get(locale) ?? new Set<string>();
      let translated = 0;
      for (const key of base) if (present.has(key)) translated += 1;
      perUnit.push({ unit, keys: base.size, translated });
    }
    return {
      locale,
      keys: perUnit.reduce((sum, u) => sum + u.keys, 0),
      translated: perUnit.reduce((sum, u) => sum + u.translated, 0),
      units: perUnit,
    };
  });
}
