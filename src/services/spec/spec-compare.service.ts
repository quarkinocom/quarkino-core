import {
  ANONYMOUS_READER,
  findReadableEntry,
  type EntryReader,
} from "../content/content-read.service.js";
import type { SpecKeyType } from "../../generated/prisma/client.js";
import { findContentTypeByKey } from "../../repositories/content/content-type.repository.js";
import { entrySpecsForEntries, valuesForEntries } from "../../repositories/spec/spec.repository.js";
import {
  hydrateSpecStructure,
  loadFormStructure,
  localizeSpecValue,
  resolveEntrySpecForm,
} from "./spec-read.service.js";
import { BadRequestError, NotFoundError } from "../../utils/app-error.js";
import { specDisableFilter, type SpecDisableFilter } from "./effective-keys.js";
import { localeOrDefault } from "../i18n/locale-settings.js";

/**
 * Comparison matrix (M15 T15.6): the Amazon/Digikala "compare products" table.
 * Built within the PRIMARY (first) entry's form; every requested published entry
 * becomes a column. A key/group disabled for one entry shows `null` in its
 * column (still present as a row for the others). Values for all entries load in
 * one batched query. `diff` flags rows whose values aren't all equal.
 */

const MAX_COMPARE_ENTRIES = 5;

export interface CompareRow {
  key: string;
  label: string;
  type: SpecKeyType;
  unit: string | null;
  values: unknown[];
  differs?: boolean;
}
export interface CompareGroup {
  name: string;
  keys: CompareRow[];
}
export interface CompareColumn {
  slug: string;
  title: string;
}
export interface SpecComparison {
  formKey: string | null;
  diff: boolean;
  entries: CompareColumn[];
  groups: CompareGroup[];
}

/** Order-insensitive equality signature for diff detection. */
function signature(value: unknown): string {
  if (Array.isArray(value)) {
    return JSON.stringify((value as unknown[]).map((v) => String(v)).sort());
  }
  return JSON.stringify(value ?? null);
}

export async function compareEntrySpecs(
  typeKey: string,
  slugsCsv: string | undefined,
  opts: { diff?: boolean; locale?: string; reader?: EntryReader } = {},
): Promise<SpecComparison> {
  const slugs = [
    ...new Set(
      (slugsCsv ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  if (slugs.length === 0)
    throw new BadRequestError({ messageKey: "spec.provide_at_least_one_slug_to" });
  if (slugs.length > MAX_COMPARE_ENTRIES) {
    throw new BadRequestError({
      messageKey: "spec.compare_too_many",
      params: { max: MAX_COMPARE_ENTRIES },
    });
  }

  const type = await findContentTypeByKey(typeKey);
  if (!type) throw new NotFoundError({ messageKey: "content.not_found" });

  // Resolve the requested slugs to PUBLISHED entries, preserving order; a
  // draft/unknown slug is simply omitted (documented — no draft values leak).
  const locale = await localeOrDefault(opts.locale);
  const columns: { slug: string; id: string; contentTypeId: string; title: string }[] = [];
  for (const slug of slugs) {
    // 🔒 A slug the reader may not read is omitted like a draft (F-054).
    const entry = await findReadableEntry(type.id, slug, locale, opts.reader ?? ANONYMOUS_READER);
    if (entry) {
      columns.push({ slug, id: entry.id, contentTypeId: entry.contentTypeId, title: entry.title });
    }
  }
  if (columns.length === 0)
    throw new NotFoundError({ messageKey: "spec.no_comparable_published_entries_found" });

  const diff = opts.diff ?? false;
  const entriesOut: CompareColumn[] = columns.map((c) => ({ slug: c.slug, title: c.title }));

  // The matrix is the PRIMARY entry's form (compare-within-primary).
  const primary = columns[0]!;
  const form = await resolveEntrySpecForm(primary.id, primary.contentTypeId);
  if (!form) return { formKey: null, diff, entries: entriesOut, groups: [] };
  const structure = await loadFormStructure(form.key);
  if (!structure) return { formKey: null, diff, entries: entriesOut, groups: [] };
  // Localize row headers, units, and option labels in ONE batched load per
  // entity type (specGroup, specKey) — no per-cell query (AC3/perf).
  const localized = await hydrateSpecStructure(structure, locale);

  const entryIds = columns.map((c) => c.id);
  // One batched value load + one batched entry-spec load — no N+1.
  const [valueRows, specRows] = await Promise.all([
    valuesForEntries(entryIds),
    entrySpecsForEntries(entryIds),
  ]);
  const valueByEntryKey = new Map<string, unknown>();
  for (const row of valueRows) valueByEntryKey.set(`${row.entryId}:${row.specKeyId}`, row.value);
  // The same predicate the write and the public sheet use (#869): three surfaces
  // reading two `String[]` columns agreed by coincidence rather than by
  // construction, and one of them did not read them at all.
  const disabledByEntry = new Map<string, SpecDisableFilter>();
  for (const spec of specRows) {
    disabledByEntry.set(spec.entryId, specDisableFilter(spec));
  }

  const groups: CompareGroup[] = localized.groups.map((group) => ({
    name: group.name,
    keys: group.keys.map((k) => {
      // Raw canonical values drive diff detection (the value is the join key);
      // the rendered cell shows the localized option label (D2, AC2).
      const rawValues = columns.map((c) => {
        const disabled = disabledByEntry.get(c.id);
        if (disabled && !disabled.keyEnabled(group.id, k.id)) return null;
        return valueByEntryKey.get(`${c.id}:${k.id}`) ?? null;
      });
      const values = rawValues.map((v) => localizeSpecValue(v, k.type, k.optionLabels));
      const row: CompareRow = { key: k.key, label: k.label, type: k.type, unit: k.unit, values };
      if (diff) row.differs = new Set(rawValues.map(signature)).size > 1;
      return row;
    }),
  }));

  return { formKey: localized.formKey, diff, entries: entriesOut, groups };
}
