import { composedMap } from "../modules/composed.js";

/**
 * The locales an instance KNOWS how to render (M27; a registry since M72
 * T72.6). Which known locales are *enabled*, and which is the *default*, is an
 * install-time choice stored in Settings and gated to the developer tier — see
 * `src/services/i18n/locale-settings.ts`.
 *
 * Known is what the composition holds: the kernel's `en` and `fa`, each
 * enabled module's `contributes.locales`, and the operator's
 * `QUARKINO_LOCALES_DIR` (`src/i18n/locales-directory.ts`). Adding a language
 * is catalogue files plus configuration, with no code: the directory gives the
 * locale's metadata beside its catalogues.
 *
 * Synchronous and without I/O: the enabled-locale settings, the message
 * catalogue and every response that carries a text direction (a profile, the
 * admin session, a content read) read it on the hot path. Where nothing is
 * composed (a script, a unit test) it answers with the first-party locales.
 */

export type LocaleDirection = "ltr" | "rtl";

export interface LocaleMeta {
  /** BCP-47-ish code, lower-case (e.g. "en", "fa", "pt-br"). */
  readonly code: string;
  /** English name, for admin listings. */
  readonly name: string;
  /** Endonym — the language's own name (e.g. "فارسی"). */
  readonly nativeName: string;
  /** Text direction; drives the storefront `dir` + RTL handling. */
  readonly direction: LocaleDirection;
}

/**
 * A language subtag, then any region or variant subtags, lower-case. The
 * negotiation chain lower-cases what a client sends (`accept-language.ts`), so
 * an upper-case code here could never be asked for.
 */
const CODE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/;
const DIRECTIONS: readonly LocaleDirection[] = ["ltr", "rtl"];
const FIELDS: ReadonlySet<string> = new Set(["code", "name", "nativeName", "direction"]);

/** Whether a string is written the way a locale code must be. */
export function isLocaleCode(code: unknown): boolean {
  return typeof code === "string" && CODE.test(code);
}

/** Hold a locale to the registry's rules. Registers nothing. */
export function defineLocale(meta: LocaleMeta): LocaleMeta {
  const name = `Locale "${String(meta.code)}"`;
  if (!isLocaleCode(meta.code)) {
    throw new Error(
      `${name}: a locale code is a lower-case language subtag, then any subtags (de, pt-br).`,
    );
  }
  const unknown = Object.keys(meta).filter((field) => !FIELDS.has(field));
  if (unknown.length > 0) {
    throw new Error(
      `${name} declares ${unknown.map((f) => `"${f}"`).join(", ")}, which a locale does not ` +
        `have (${[...FIELDS].join(", ")}).`,
    );
  }
  for (const field of ["name", "nativeName"] as const) {
    if (typeof meta[field] !== "string" || !meta[field].trim()) {
      throw new Error(`${name} needs a ${field}: it is what the panel lists the language by.`);
    }
  }
  if (!DIRECTIONS.includes(meta.direction)) {
    throw new Error(
      `${name} has the direction ${JSON.stringify(meta.direction)}; it is "ltr" or "rtl".`,
    );
  }
  return Object.freeze({
    code: meta.code,
    name: meta.name,
    nativeName: meta.nativeName,
    direction: meta.direction,
  });
}

/**
 * The hard floor. If every configured locale is somehow invalid, resolution
 * still returns this, and it is the authoring baseline every catalogue is
 * complete in. The kernel contributes it, so it is known wherever the core runs.
 */
export const FALLBACK_LOCALE = "en";

/** The kernel's: English (the baseline) and Persian (RTL). */
export const KERNEL_LOCALES: readonly LocaleMeta[] = Object.freeze([
  defineLocale({ code: "en", name: "English", nativeName: "English", direction: "ltr" }),
  defineLocale({ code: "fa", name: "Persian", nativeName: "فارسی", direction: "rtl" }),
]);

function buildRegistry(locales: readonly LocaleMeta[]): ReadonlyMap<string, LocaleMeta> {
  const map = new Map<string, LocaleMeta>();
  for (const locale of locales) {
    if (map.has(locale.code)) throw new Error(`Locale "${locale.code}" is declared twice.`);
    map.set(locale.code, locale);
  }
  return map;
}

const REGISTRY = composedMap("locales", KERNEL_LOCALES, buildRegistry);

/** Every locale known here, the kernel's first. */
export function knownLocales(): readonly LocaleMeta[] {
  return REGISTRY.values();
}

/** Every known locale code, in the same order. */
export function knownLocaleCodes(): readonly string[] {
  return REGISTRY.keys();
}

/** Whether the instance has metadata (and thus can render) for this code. */
export function isKnownLocale(code: string): boolean {
  return typeof code === "string" && REGISTRY.has(code);
}

/** Metadata for a known locale, or undefined. */
export function localeMeta(code: string): LocaleMeta | undefined {
  return REGISTRY.get(code);
}

/** Text direction for a locale; unknown codes default to `ltr` (never throws). */
export function localeDirection(code: string): LocaleDirection {
  return REGISTRY.get(code)?.direction ?? "ltr";
}

/**
 * Test seam: a locale every composition knows as well, the way a test once
 * wrote a line into the literal registry. An app test reaches a language
 * through the operator's directory instead (`buildApp({ localesDir })`).
 */
export function addLocaleForTests(meta: LocaleMeta): void {
  REGISTRY.addForTests([defineLocale(meta)], (locale) => locale.code);
}

export function removeLocaleForTests(code: string): void {
  REGISTRY.removeForTests([code]);
}
