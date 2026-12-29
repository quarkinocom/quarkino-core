import { findContentTypeByKey } from "../../repositories/content/content-type.repository.js";
import { activeCategoryTerms } from "../../repositories/taxonomy/taxonomy.repository.js";
import { mergeRecord } from "../../i18n/translatable.js";
import { termTranslatable } from "../content/content.translatables.js";
import { allowedFilterFieldKeys } from "../content/filters/allowed-fields.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { loadEntityTranslations } from "../i18n/translation-store.js";

/**
 * The categories of a content type, as the product list filters by them and
 * the facets count them (#64). Commerce reads it through content's public entry.
 *
 * A category is a term of a vocabulary that classifies the type: active,
 * hierarchical (a flat one is tags), and either named by one of the type's own
 * TAXONOMY fields or applicable to the type, which is what lets a term be put on
 * its entries by hand. No setting names it, so a shop that already files its
 * products has its categories.
 *
 * A term counts only while its whole chain is active, as on its own page
 * (F-370): a category under a retired one is neither matched nor counted, and
 * the entries filed under it are not found from the parents above.
 *
 * Read from the database on each call, and only by a request that names a
 * category or misses the facets cache. A vocabulary holds at most
 * `MAX_TERMS_PER_TAXONOMY` terms.
 */
export interface CategoryTerm {
  id: string;
  slug: string;
  name: string;
  /** The vocabulary's key: a slug is unique within one, not across them. */
  taxonomyKey: string;
  parentId: string | null;
  depth: number;
}

export interface CategoryTree {
  /** Every live category, each parent before its children. */
  terms: CategoryTerm[];
  /** What each category is made of: itself and every live descendant. */
  covers: { categoryId: string; termId: string }[];
}

/**
 * The vocabularies the type's own TAXONOMY fields name. One that only withheld
 * fields name is no category: a filter over it would tell a visitor what the
 * response keeps from them.
 */
async function fieldVocabularies(typeKey: string) {
  const type = await findContentTypeByKey(typeKey);
  const readable = type ? allowedFilterFieldKeys(type) : new Set<string>();
  const named = (type?.fields ?? []).flatMap(({ field }) => {
    const key = (field.config as { taxonomyKey?: unknown } | null)?.taxonomyKey;
    return field.type === "TAXONOMY" && field.isActive && typeof key === "string"
      ? [{ key, open: readable.has(field.key) }]
      : [];
  });
  const open = new Set(named.filter((n) => n.open).map((n) => n.key));
  return { open, withheld: new Set(named.map((n) => n.key).filter((key) => !open.has(key))) };
}

export async function categoryTree(typeKey: string): Promise<CategoryTree> {
  const { open, withheld } = await fieldVocabularies(typeKey);
  const rows = await activeCategoryTerms(typeKey, [...open]);
  const childrenOf = new Map<string | null, typeof rows>();
  for (const row of rows) {
    if (withheld.has(row.taxonomy.key)) continue;
    const siblings = childrenOf.get(row.parentId);
    if (siblings) siblings.push(row);
    else childrenOf.set(row.parentId, [row]);
  }
  const tree: CategoryTree = { terms: [], covers: [] };
  // From the roots down, so a term whose parent is retired is never reached.
  const walk = (parentId: string | null, ancestors: readonly string[]) => {
    for (const { taxonomy, ...term } of childrenOf.get(parentId) ?? []) {
      const chain = [...ancestors, term.id];
      tree.terms.push({ ...term, taxonomyKey: taxonomy.key });
      for (const categoryId of chain) tree.covers.push({ categoryId, termId: term.id });
      walk(term.id, chain);
    }
  };
  walk(null, []);
  return tree;
}

/**
 * The live terms these slugs cover. A slug two vocabularies use is both; one
 * that names no live category covers nothing.
 */
export function termsUnder(tree: CategoryTree, slugs: readonly string[]): string[] {
  const wanted = new Set(slugs);
  const chosen = new Set(tree.terms.filter((t) => wanted.has(t.slug)).map((t) => t.id));
  return [...new Set(tree.covers.filter((c) => chosen.has(c.categoryId)).map((c) => c.termId))];
}

/** The categories' names in the reader's language, by id. The stored ones for no locale. */
export async function categoryNames(
  terms: readonly CategoryTerm[],
  locale: string | null,
): Promise<Map<string, string>> {
  if (!locale || terms.length === 0) return new Map(terms.map((t) => [t.id, t.name]));
  const [translations, defaultLocale] = await Promise.all([
    loadEntityTranslations(
      "term",
      terms.map((t) => t.id),
    ),
    getDefaultLocale(),
  ]);
  return new Map(
    terms.map((t) => [
      t.id,
      mergeRecord(
        { ...t },
        translations.get(t.id) ?? {},
        termTranslatable.fields,
        locale,
        defaultLocale,
      ).name,
    ]),
  );
}
