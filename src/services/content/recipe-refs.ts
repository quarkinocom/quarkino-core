import { prisma } from "../../database/prisma.js";
import { assetIdOf, RecipeStepError } from "../../recipes/refs.js";
import { whereForOrg } from "../authz/scope.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";

/**
 * Content's recipe references (M71 T71.8, D71.3; M76 D76.9): from the natural
 * keys a recipe writes to the ids content's services take. An entry is
 * `<type>/<slug>`, a term `<taxonomy>/<slug>`. Every look-up is a read, and a
 * key that names nothing is a `RecipeStepError` saying which. Recipes write
 * into the root organisation, so an entry is read there.
 */

export async function contentTypeIdOf(key: string): Promise<string> {
  const type = await prisma.contentType.findUnique({ where: { key }, select: { id: true } });
  if (!type) throw new RecipeStepError(`no content type "${key}"`);
  return type.id;
}

export async function contentFieldIdOf(key: string): Promise<string> {
  const field = await prisma.contentFieldDefinition.findUnique({
    where: { key },
    select: { id: true },
  });
  if (!field) throw new RecipeStepError(`no content field "${key}"`);
  return field.id;
}

export async function taxonomyIdOf(key: string): Promise<string> {
  const taxonomy = await prisma.taxonomy.findUnique({ where: { key }, select: { id: true } });
  if (!taxonomy) throw new RecipeStepError(`no taxonomy "${key}"`);
  return taxonomy.id;
}

/** A live entry by `<type>/<slug>`, in `locale` when it has one there, else in any. */
export async function findEntryByRef(ref: string, locale?: string): Promise<{ id: string } | null> {
  const [typeKey, slug] = ref.split("/") as [string, string];
  const rows = await prisma.entry.findMany({
    where: {
      contentType: { key: typeKey },
      slug,
      deletedAt: null,
      ...whereForOrg("own_org", ROOT_ORGANIZATION_ID),
    },
    select: { id: true, locale: true },
    orderBy: { createdAt: "asc" },
  });
  return rows.find((row) => row.locale === locale) ?? rows[0] ?? null;
}

/**
 * The entry holding `<type>/<slug>` in `locale`, wherever it is: another
 * organisation's, or in the trash. That is what the unique index
 * `(contentTypeId, locale, slug)` spans, so it is what a create collides with.
 */
export function findEntryHolding(
  typeKey: string,
  slug: string,
  locale: string,
): Promise<{ id: string } | null> {
  return prisma.entry.findFirst({
    where: { contentType: { key: typeKey }, locale, slug },
    select: { id: true },
  });
}

export async function entryIdOf(ref: string, locale?: string): Promise<string> {
  const entry = await findEntryByRef(ref, locale);
  if (!entry) throw new RecipeStepError(`no entry "${ref}"`);
  return entry.id;
}

export async function findTermByRef(
  ref: string,
): Promise<{ id: string; taxonomyId: string } | null> {
  const [taxonomyKey, slug] = ref.split("/") as [string, string];
  return prisma.term.findFirst({
    where: { taxonomy: { key: taxonomyKey }, slug },
    select: { id: true, taxonomyId: true },
  });
}

export async function termIdOf(ref: string): Promise<string> {
  const term = await findTermByRef(ref);
  if (!term) throw new RecipeStepError(`no term "${ref}"`);
  return term.id;
}

/**
 * The spec keys of the sheet a content type names (`config.specFormKey`), by
 * key: the entry spec service takes ids, and a recipe names keys.
 */
export async function specKeyIdsFor(typeKey: string): Promise<Map<string, string>> {
  const type = await prisma.contentType.findUnique({
    where: { key: typeKey },
    select: { config: true },
  });
  const formKey = (type?.config as { specFormKey?: unknown } | null)?.specFormKey;
  if (typeof formKey !== "string") {
    throw new RecipeStepError(`the content type "${typeKey}" names no spec sheet`);
  }
  const form = await prisma.specForm.findUnique({ where: { key: formKey }, select: { id: true } });
  if (!form) throw new RecipeStepError(`no spec sheet "${formKey}"`);
  const keys = await prisma.specKey.findMany({
    where: { formId: form.id },
    select: { id: true, key: true },
  });
  return new Map(keys.map((key) => [key.key, key.id]));
}

/**
 * An entry's `data` with every reference made an id, recursively:
 *
 * - `{"entry": "<type>/<slug>"}` → the entry's id, as a REFERENCE field holds it;
 * - `{"term": "<taxonomy>/<slug>"}` → the term's id, as a TAXONOMY field does;
 * - `{"asset": "<key>", …}` → `{"assetId": …, …}`, as an IMAGE field does, keeping
 *   `alt` and whatever else sits beside it.
 *
 * Anything else is left as it is, for the entry service to validate.
 */
export async function resolveDataRefs(value: unknown, locale?: string): Promise<unknown> {
  if (Array.isArray(value)) {
    return Promise.all(value.map((item) => resolveDataRefs(item, locale)));
  }
  if (!isObject(value)) return value;
  const keys = Object.keys(value);
  if (keys.length === 1 && typeof value.entry === "string") return entryIdOf(value.entry, locale);
  if (keys.length === 1 && typeof value.term === "string") return termIdOf(value.term);
  if (typeof value.asset === "string") {
    const { asset, ...rest } = value;
    return { assetId: await assetIdOf(asset), ...rest };
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) out[key] = await resolveDataRefs(item, locale);
  return out;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
