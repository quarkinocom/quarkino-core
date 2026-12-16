import { findContentTypeByKey } from "../../repositories/content/content-type.repository.js";
import { resolveFields } from "../content/entry-mappers.js";
import { allowedFilterFieldKeys } from "../content/filters/allowed-fields.js";
import { loadEntityTranslations } from "../i18n/translation-store.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { resolveField, resolveOptionLabels } from "../../i18n/translatable.js";
import { PRODUCT_TYPE_KEY } from "./product-type-key.js";

/**
 * The product type's fields the public catalogue filters on and counts (#1286).
 *
 * A field is one when its definition says `facet: true` (a single choice at the
 * top level, which the config validator is what enforces), it is active, and
 * the PUBLIC reader may read it. The last is the boundary: a filter on a field
 * with a read permission is an oracle for the value the response withholds,
 * one request at a time. It is `allowedFilterFieldKeys`' answer, the one the
 * content list's filter asks, rather than a second reading of the permission.
 *
 * Read from the database on each call rather than held in the process: a
 * content type is DATA, and a field an operator marks now is a filter now.
 * The listing reads it only when a request names an attribute, and the facets
 * endpoint only on a cache miss — so a newly marked field reaches the sidebar
 * within the facets cache's TTL, the bound every write that busts nothing has.
 */

export interface CatalogFacetField {
  key: string;
  label: string;
  /** Also a variant option: a product sold by variant keeps its value on its variants. */
  variantOption: boolean;
  /** In the definition's order, with a label for each (the value when it has none). */
  options: { value: string; label: string }[];
}

/** A key a JSON column can be read under, as `jsonb_to_record` writes it. */
const FACET_KEY = /^[a-z][a-z0-9_]*$/;

/**
 * The facet fields, in the product form's order.
 *
 * With a `locale`, each label and option label is the translation for it,
 * falling back to the default locale and then to the stored text, which is
 * `resolveField`'s rule everywhere else. Without one, the stored text.
 */
export async function catalogFacetFields(locale?: string): Promise<CatalogFacetField[]> {
  const type = await findContentTypeByKey(PRODUCT_TYPE_KEY);
  if (!type) return [];
  const resolved = resolveFields(type);
  const filterable = allowedFilterFieldKeys(type);

  const facets = type.fields
    .map((assignment, index) => ({ assignment, field: resolved[index]! }))
    .filter(
      ({ assignment, field }) =>
        assignment.field.isActive &&
        field.type === "SELECT" &&
        field.config?.facet === true &&
        FACET_KEY.test(field.key) &&
        filterable.has(field.key),
    );
  if (facets.length === 0) return [];

  const translations = locale
    ? await loadEntityTranslations(
        "contentField",
        facets.map(({ assignment }) => assignment.field.id),
      )
    : null;
  const defaultLocale = locale ? await getDefaultLocale() : "";

  return facets.map(({ assignment, field }) => {
    const source: Record<string, string> = {};
    for (const option of field.config?.options ?? []) {
      source[option.value] = option.label ?? option.value;
    }
    const own = translations?.get(assignment.field.id) ?? {};
    const optionLabels = locale
      ? resolveOptionLabels(source, own, "options", locale, defaultLocale)
      : source;
    return {
      key: field.key,
      label: locale ? resolveField(field.label, own, "label", locale, defaultLocale) : field.label,
      variantOption: field.config?.variantOption === true,
      options: Object.keys(source).map((value) => ({
        value,
        label: optionLabels[value] ?? value,
      })),
    };
  });
}

/** Just the keys: the allow-list the `attribute` filter compiles against, and which are axes. */
export async function catalogFacetKeys(): Promise<{
  facetFieldKeys: ReadonlySet<string>;
  variantFieldKeys: ReadonlySet<string>;
}> {
  return facetKeysOf(await catalogFacetFields());
}

export function facetKeysOf(fields: readonly CatalogFacetField[]): {
  facetFieldKeys: ReadonlySet<string>;
  variantFieldKeys: ReadonlySet<string>;
} {
  return {
    facetFieldKeys: new Set(fields.map((field) => field.key)),
    variantFieldKeys: new Set(
      fields.filter((field) => field.variantOption).map((field) => field.key),
    ),
  };
}
