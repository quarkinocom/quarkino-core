import {
  ANONYMOUS_READER,
  findReadableEntry,
  type EntryReader,
} from "../content/content-read.service.js";
import type { SpecForm, SpecKeyType } from "../../generated/prisma/client.js";
import {
  findContentTypeByKey,
  findContentTypeById,
} from "../../repositories/content/content-type.repository.js";
import { termsForEntries } from "../../repositories/taxonomy/taxonomy.repository.js";
import {
  findAssembledFormByKey,
  findEntrySpec,
  findFormByKey,
  findFormById,
  valuesForEntry,
} from "../../repositories/spec/spec.repository.js";
import { readContentTypeConfig } from "../../models/content/content-relations.config.js";
import { readSpecOptions } from "../../models/spec/spec.mappers.js";
import { getCachedSpecForm, setCachedSpecForm } from "../../lib/cache/spec-cache.js";
import { loadEntityTranslations } from "../i18n/translation-store.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { resolveField, resolveOptionLabels } from "../../i18n/translatable.js";
import { NotFoundError } from "../../utils/app-error.js";
import { specDisableFilter } from "./effective-keys.js";
import { localeOrDefault } from "../i18n/locale-settings.js";

/**
 * Public spec-sheet assembly (M15 T15.5): the entry's resolved form structure
 * (Redis-cached per form key) minus its per-entry disabled groups/keys, with
 * values filled. Published-only. `resolveEntrySpecForm` lives here (a leaf of
 * the import graph) so both the public read and the authoring service share it
 * without a cycle.
 */

/**
 * Resolve the spec form that applies to an entry. Precedence (owner's decision):
 * **(1) a category** — the first of the entry's assigned terms (deterministic
 * order) whose `specFormId` points at an ACTIVE form; **(2) else the type
 * default** — the content type's `config.specFormKey` (active). `null` when none.
 */
export async function resolveEntrySpecForm(
  entryId: string,
  contentTypeId: string,
): Promise<SpecForm | null> {
  const entryTerms = await termsForEntries([entryId]);
  const ordered = entryTerms
    .map((et) => et.term)
    .sort(
      (a, b) =>
        a.sortOrder - b.sortOrder ||
        a.createdAt.getTime() - b.createdAt.getTime() ||
        a.id.localeCompare(b.id),
    );
  const seen = new Set<string>();
  for (const term of ordered) {
    if (!term.specFormId || seen.has(term.specFormId)) continue;
    seen.add(term.specFormId);
    const form = await findFormById(term.specFormId);
    if (form?.isActive) return form;
  }

  const type = await findContentTypeById(contentTypeId);
  const specFormKey = readContentTypeConfig(type?.config).specFormKey;
  if (specFormKey) {
    const form = await findFormByKey(specFormKey);
    if (form?.isActive) return form;
  }
  return null;
}

// The cached, per-entry-independent structure of a form (ids kept for filtering).
export interface SpecStructureKey {
  id: string;
  key: string;
  label: string;
  type: SpecKeyType;
  unit: string | null;
  /** SELECT/MULTISELECT option VALUES (locale-independent; labels layered on). */
  options: string[];
}
export interface SpecStructureGroup {
  id: string;
  name: string;
  keys: SpecStructureKey[];
}
export interface SpecFormStructure {
  /** The form's row id — what its own translations are keyed on (#886). */
  formId: string;
  formKey: string;
  name: string;
  description: string | null;
  groups: SpecStructureGroup[];
}

// The public sheet (ids dropped; per-entry disabled removed; values filled).
export interface SpecSheetKey {
  key: string;
  label: string;
  type: SpecKeyType;
  unit: string | null;
  value: unknown;
}
export interface SpecSheetGroup {
  name: string;
  keys: SpecSheetKey[];
}
export interface SpecSheet {
  formKey: string | null;
  /**
   * The form's own name and description, in the requested locale (#886).
   *
   * They were stored by `PUT /admin/spec-forms/{id}/translations/{locale}` and
   * read by nothing — the sheet did not carry the form's name in ANY language,
   * so the endpoint's 200 described a round trip that had no return leg.
   */
  name: string | null;
  description: string | null;
  groups: SpecSheetGroup[];
}

/** Load a form's active structure, from cache or freshly assembled (then cached). */
export async function loadFormStructure(formKey: string): Promise<SpecFormStructure | null> {
  const cached = await getCachedSpecForm(formKey);
  if (cached) return JSON.parse(cached) as SpecFormStructure;

  const form = await findAssembledFormByKey(formKey, true);
  if (!form) return null;
  const structure: SpecFormStructure = {
    formId: form.id,
    formKey: form.key,
    name: form.name,
    description: form.description,
    groups: form.groups.map((g) => ({
      id: g.id,
      name: g.name,
      keys: g.keys.map((k) => ({
        id: k.id,
        key: k.key,
        label: k.label,
        type: k.type,
        unit: k.unit,
        options: readSpecOptions(k.options),
      })),
    })),
  };
  await setCachedSpecForm(formKey, JSON.stringify(structure));
  return structure;
}

// A form's structure with every label/name/unit resolved for one locale and each
// optioned key's `value → localized label` map precomputed (M28 T28.7).
export interface LocalizedSpecKey {
  id: string;
  key: string;
  label: string;
  type: SpecKeyType;
  unit: string | null;
  /** value → localized label (empty for non-optioned keys). */
  optionLabels: Record<string, string>;
}
export interface LocalizedSpecGroup {
  id: string;
  name: string;
  keys: LocalizedSpecKey[];
}
export interface LocalizedSpecStructure {
  formKey: string;
  name: string;
  description: string | null;
  groups: LocalizedSpecGroup[];
}

/**
 * Resolve a form's own name/description, its group names, key labels/units and
 * option labels for a locale in exactly ONE batched translation load per entity
 * type (`specForm`, `specGroup`, `specKey`) — no per-cell query (AC3/perf).
 * Text falls back requested → default → base; option labels default to the
 * value itself, so a newly added (untranslated) option never breaks a cell.
 *
 * 🔴 `specForm` is the third type and it was missing (#886). The write endpoint
 * stored under it and no reader ever passed it here, so the only evidence the
 * translation existed was the row. A translation with a writer and no reader is
 * not a half-built feature — it is a 200 that says the opposite of what
 * happened.
 */
/**
 * `resolveField` for a column that may be null.
 *
 * The base is the last resort rather than a precondition: a translation exists
 * independently of whether the base column was ever filled in.
 */
function resolveNullableField(
  base: string | null,
  translations: Parameters<typeof resolveField>[1],
  field: string,
  locale: string,
  defaultLocale: string,
): string | null {
  const resolved = resolveField(base ?? "", translations, field, locale, defaultLocale);
  return resolved === "" ? null : resolved;
}

export async function hydrateSpecStructure(
  structure: SpecFormStructure,
  locale: string,
): Promise<LocalizedSpecStructure> {
  const groupIds = structure.groups.map((g) => g.id);
  const keyIds = structure.groups.flatMap((g) => g.keys.map((k) => k.id));
  const [formBundle, groupBundle, keyBundle, defaultLocale] = await Promise.all([
    loadEntityTranslations("specForm", [structure.formId]),
    loadEntityTranslations("specGroup", groupIds),
    loadEntityTranslations("specKey", keyIds),
    getDefaultLocale(),
  ]);
  const ft = formBundle.get(structure.formId) ?? {};

  return {
    formKey: structure.formKey,
    name: resolveField(structure.name, ft, "name", locale, defaultLocale),
    // 🔴 NOT `structure.description === null ? null : resolve(...)`. That reads
    // as careful and is wrong: the write endpoint accepts a `fa` description for
    // a form whose base description is null, so guarding on the base throws away
    // exactly the translation this repair exists to serve. Resolve first, and
    // let the base — null and all — be the fallback.
    description: resolveNullableField(
      structure.description,
      ft,
      "description",
      locale,
      defaultLocale,
    ),
    groups: structure.groups.map((group) => {
      const gt = groupBundle.get(group.id) ?? {};
      return {
        id: group.id,
        name: resolveField(group.name, gt, "name", locale, defaultLocale),
        keys: group.keys.map((k) => {
          const kt = keyBundle.get(k.id) ?? {};
          const sourceLabels = Object.fromEntries(k.options.map((v) => [v, v]));
          return {
            id: k.id,
            key: k.key,
            label: resolveField(k.label, kt, "label", locale, defaultLocale),
            type: k.type,
            // F-362: resolved like the form's description, so a translation of the
            // unit shows even when the base unit is empty.
            unit: resolveNullableField(k.unit, kt, "unit", locale, defaultLocale),
            optionLabels: resolveOptionLabels(sourceLabels, kt, "options", locale, defaultLocale),
          };
        }),
      };
    }),
  };
}

/**
 * Localize an entry's stored spec VALUE for display: a SELECT value is swapped
 * for its localized option label, a MULTISELECT array is mapped element-wise;
 * every other type (text/number/boolean) is author data and passes through
 * untouched. The stored value stays the canonical value — this only shapes the
 * rendered cell (D2 attribute-level localization).
 */
export function localizeSpecValue(
  value: unknown,
  type: SpecKeyType,
  optionLabels: Record<string, string>,
): unknown {
  if (value === null || value === undefined) return value;
  if (type === "SELECT" && typeof value === "string") return optionLabels[value] ?? value;
  if (type === "MULTISELECT" && Array.isArray(value)) {
    return (value as unknown[]).map((v) => (typeof v === "string" ? (optionLabels[v] ?? v) : v));
  }
  return value;
}

/** The assembled sheet for one entry (empty when no form resolves), localized. */
export async function getSpecSheetForEntry(
  entryId: string,
  contentTypeId: string,
  requestedLocale?: string,
): Promise<SpecSheet> {
  const locale = await localeOrDefault(requestedLocale);
  const form = await resolveEntrySpecForm(entryId, contentTypeId);
  if (!form) return { formKey: null, name: null, description: null, groups: [] };

  const structure = await loadFormStructure(form.key);
  if (!structure) return { formKey: null, name: null, description: null, groups: [] };

  const [localized, spec, rows] = await Promise.all([
    hydrateSpecStructure(structure, locale),
    findEntrySpec(entryId),
    valuesForEntry(entryId),
  ]);
  // The same predicate the WRITE uses (#869). Read and write disagreeing about
  // which keys an entry answers is how a sheet comes to render a key the editor
  // turned off, or refuse to save one it did not.
  const disabled = specDisableFilter({
    disabledGroupIds: spec?.disabledGroupIds ?? [],
    disabledKeyIds: spec?.disabledKeyIds ?? [],
  });
  const values = new Map(rows.map((r) => [r.specKeyId, r.value]));

  const groups: SpecSheetGroup[] = [];
  for (const group of localized.groups) {
    if (!disabled.groupEnabled(group.id)) continue; // a disabled group hides all its keys
    const keys: SpecSheetKey[] = [];
    for (const k of group.keys) {
      if (!disabled.keyEnabled(group.id, k.id)) continue;
      const raw = values.has(k.id) ? (values.get(k.id) ?? null) : null;
      keys.push({
        key: k.key,
        label: k.label,
        type: k.type,
        unit: k.unit,
        value: localizeSpecValue(raw, k.type, k.optionLabels),
      });
    }
    if (keys.length > 0) groups.push({ name: group.name, keys });
  }
  return {
    formKey: localized.formKey,
    name: localized.name,
    description: localized.description,
    groups,
  };
}

/** Public spec sheet for a PUBLISHED entry addressed by type/slug (404 for a draft). */
export async function getEntrySpecSheet(
  typeKey: string,
  slug: string,
  opts: { locale?: string; reader?: EntryReader } = {},
): Promise<SpecSheet> {
  const locale = await localeOrDefault(opts.locale);
  const type = await findContentTypeByKey(typeKey);
  if (!type) throw new NotFoundError({ messageKey: "content.not_found" });
  // 🔒 Through the reader's gate (F-054); a caller that names no reader is
  // the narrowest one — a guest on no storefront.
  const entry = await findReadableEntry(type.id, slug, locale, opts.reader ?? ANONYMOUS_READER);
  if (!entry) throw new NotFoundError({ messageKey: "content.not_found" });
  return getSpecSheetForEntry(entry.id, entry.contentTypeId, locale);
}
