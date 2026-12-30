import type { MessageCatalogue } from "../../i18n/catalogue.js";
import { catalogueCoverage, type UnitCoverage } from "../../i18n/catalogue.js";
import { LOCALES_DIR_VARIABLE } from "../../i18n/locales-directory.js";
import {
  FALLBACK_LOCALE,
  isKnownLocale,
  knownLocales,
  type LocaleDirection,
  type LocaleMeta,
} from "../../i18n/locales.js";
import { currentComposition } from "../../modules/composed.js";
import { writeSettingValues } from "../../repositories/settings/setting.repository.js";
import { ValidationError } from "../../utils/app-error.js";
import { bustSettingGroupCaches, invalidateSetting } from "../settings/setting-invalidation.js";
import { settingSpecs } from "../settings/setting-specs.js";
import {
  getLocaleConfig,
  I18N_ACTIVE_LOCALES_KEY,
  I18N_DEFAULT_LOCALE_KEY,
} from "./locale-settings.js";
import { localePairProblem } from "./locale-rules.js";
import { rowTranslatedTypes } from "./translatable-registry.js";

/**
 * The instance's languages, as the panel manages them (D-012 D).
 *
 * The storage stays the two settings of the `locales` group, so their history,
 * their audit and the locale cache keep working as they did. What this adds is
 * a read that says what each known language is (where it comes from, its
 * direction, how much of the catalogue it translates) and ONE write that
 * changes the enabled set and the default together, in one transaction, held
 * to each other by the rule the settings PATCH asks as well.
 *
 * The languages are the instance's: who may call this is decided by the
 * controller (`locales:manage`, and a caller that speaks for the instance).
 */

/** The public brand setting that mirrors the default for the storefront's `/config`. */
export const BRANDING_DEFAULT_LOCALE_KEY = "default_locale";

export interface CatalogueCoverageView {
  /** Keys of the `en` baseline, over every composed unit. */
  keys: number;
  /** Of those, how many this language has a message for; the rest answer in English. */
  translated: number;
  units: UnitCoverage[];
}

export interface LocaleView {
  code: string;
  name: string;
  nativeName: string;
  direction: LocaleDirection;
  /** `kernel`, the id of the module that brings it, or `directory` (`QUARKINO_LOCALES_DIR`). */
  source: string;
  enabled: boolean;
  default: boolean;
  catalogueCoverage: CatalogueCoverageView;
}

export interface LocalesView {
  /** The enabled codes, in their stored order. */
  enabled: string[];
  default: string;
  /** The language every gap falls back to, whatever is enabled (D-012 B). */
  fallback: string;
  locales: LocaleView[];
}

function sourceOf(owner: string): string {
  return owner === LOCALES_DIR_VARIABLE ? "directory" : owner;
}

/** Every known language with its owner, the kernel's first. */
function ownedLocales(): { meta: LocaleMeta; source: string }[] {
  const owned = currentComposition()?.slot<LocaleMeta>("locales").owned;
  if (!owned) return knownLocales().map((meta) => ({ meta, source: "kernel" }));
  return owned.map(({ owner, entry }) => ({ meta: entry, source: sourceOf(owner) }));
}

function composedCatalogues(): readonly MessageCatalogue[] {
  return currentComposition()?.slot<MessageCatalogue>("messages").entries ?? [];
}

export async function listLocalesForAdmin(): Promise<LocalesView> {
  const config = await getLocaleConfig();
  const owned = ownedLocales();
  const coverage = new Map(
    catalogueCoverage(
      composedCatalogues(),
      owned.map(({ meta }) => meta.code),
    ).map((entry) => [entry.locale, entry]),
  );
  return {
    enabled: [...config.enabled],
    default: config.default,
    fallback: FALLBACK_LOCALE,
    locales: owned.map(({ meta, source }) => {
      const covered = coverage.get(meta.code);
      return {
        code: meta.code,
        name: meta.name,
        nativeName: meta.nativeName,
        direction: meta.direction,
        source,
        enabled: config.enabled.includes(meta.code),
        default: config.default === meta.code,
        catalogueCoverage: {
          keys: covered?.keys ?? 0,
          translated: covered?.translated ?? 0,
          units: [...(covered?.units ?? [])],
        },
      };
    }),
  };
}

/** An enabled language, as a list of languages to write in names it. */
export interface EnabledLocaleView {
  code: string;
  name: string;
  nativeName: string;
  direction: LocaleDirection;
  default: boolean;
}

/**
 * The languages that are on, in their stored order (#368), for whoever writes in
 * them. It says nothing `GET /config/` does not tell a visitor's page, so it asks
 * for no permission of its own; what the instance could enable, and the write,
 * stay `locales:manage`'s.
 */
export async function listEnabledLocales(): Promise<EnabledLocaleView[]> {
  const config = await getLocaleConfig();
  const known = new Map(knownLocales().map((meta) => [meta.code, meta]));
  return config.enabled.flatMap((code) => {
    const meta = known.get(code);
    if (!meta) return [];
    const { name, nativeName, direction } = meta;
    return [{ code, name, nativeName, direction, default: code === config.default }];
  });
}

export interface UpdateLocalesInput {
  enabled: string[];
  default: string;
}

export interface UpdateLocalesResult {
  view: LocalesView;
  /** The settings keys this write changed; empty when it changed nothing. */
  changed: string[];
}

function specOf(key: string) {
  const spec = settingSpecs().find((candidate) => candidate.key === key);
  if (!spec) throw new Error(`The setting "${key}" is not declared.`);
  return {
    group: spec.group,
    label: spec.label,
    type: spec.type,
    ...(spec.config ? { config: spec.config as never } : {}),
    isPublic: spec.isPublic ?? false,
    sortOrder: spec.sortOrder,
  };
}

/**
 * Replace the enabled set and the default together. Duplicates are dropped and
 * the order kept: the order is the panel's tab order. The instance's brand
 * default (`default_locale`, which the storefront reads from `/config`) is
 * moved with the default, at the instance's level only; an organisation's own
 * brand value stays the organisation's.
 */
export async function updateLocalesForAdmin(
  input: UpdateLocalesInput,
): Promise<UpdateLocalesResult> {
  const enabled = [...new Set(input.enabled)];
  const problem = localePairProblem(enabled, input.default);
  if (problem) {
    throw new ValidationError(
      { [problem.field]: problem.messageKey },
      { messageKey: problem.messageKey, ...(problem.params ? { params: problem.params } : {}) },
    );
  }
  const before = await getLocaleConfig();
  const changed = await writeSettingValues([
    {
      key: I18N_ACTIVE_LOCALES_KEY,
      value: JSON.stringify(enabled),
      create: specOf(I18N_ACTIVE_LOCALES_KEY),
    },
    { key: I18N_DEFAULT_LOCALE_KEY, value: input.default, create: specOf(I18N_DEFAULT_LOCALE_KEY) },
    ...(before.default !== input.default
      ? [
          {
            key: BRANDING_DEFAULT_LOCALE_KEY,
            value: input.default,
            create: specOf(BRANDING_DEFAULT_LOCALE_KEY),
          },
        ]
      : []),
  ]);
  if (changed.length > 0) {
    await bustSettingGroupCaches("locales", "branding");
    for (const key of changed) await invalidateSetting({ key, level: "instance" });
  }
  return { view: await listLocalesForAdmin(), changed };
}

export interface DefaultImpactRow {
  /** The translatable type, as `/admin/i18n/translatable/{entityType}` names it. */
  entityType: string;
  /** Live translation groups across the instance; null where the type does not count. */
  groups: number | null;
  /** Of those, the groups with no row in the language: they would have no default to fall back to. */
  withoutLocale: number | null;
}

export interface DefaultImpactView {
  locale: string;
  /** Whether the language is the default already: then nothing changes. */
  isDefault: boolean;
  enabled: boolean;
  types: DefaultImpactRow[];
}

/**
 * What making `locale` the default would leave without a fallback (D-012 D):
 * a content read with no sister in the requested language falls back to the
 * default's sister, so a group with none in the new default falls back to
 * nothing. Advisory: the write does not refuse on it.
 */
export async function defaultLocaleImpact(locale: string): Promise<DefaultImpactView> {
  if (!isKnownLocale(locale)) {
    throw new ValidationError(
      { default: "settings.locales_unknown" },
      { messageKey: "settings.locales_unknown", params: { codes: locale } },
    );
  }
  const config = await getLocaleConfig();
  const types = await Promise.all(
    rowTranslatedTypes().map(async ({ type, surface }) => {
      if (!surface.countWithout) return { entityType: type, groups: null, withoutLocale: null };
      const counted = await surface.countWithout(locale);
      return { entityType: type, groups: counted.groups, withoutLocale: counted.without };
    }),
  );
  return {
    locale,
    isDefault: config.default === locale,
    enabled: config.enabled.includes(locale),
    types,
  };
}
