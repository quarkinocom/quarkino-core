import {
  countTaxonomyDependents,
  createTaxonomy,
  deleteTaxonomy,
  findTaxonomyById,
  listTaxonomiesPage,
  listTerms,
  updateTaxonomy,
  type TaxonomyScalarData,
} from "../../repositories/taxonomy/taxonomy.repository.js";
import { existingContentTypeKeys } from "../../repositories/content/content-type.repository.js";
import {
  toTaxonomyDetail,
  toTaxonomySummary,
  type TaxonomyDetail,
  type TaxonomySummary,
} from "../../models/taxonomy/taxonomy.mappers.js";
import { bustTaxonomy } from "../../lib/cache/taxonomy-cache.js";
import { bustPageDependency } from "../content/content-page.service.js";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../../utils/app-error.js";
import { getTermPathPattern, termPathPatternProblem } from "../settings/term-path-setting.js";
import { pageMeta } from "../../utils/pagination.js";
import { taxonomyListContract } from "../../models/taxonomy/taxonomy.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { listDateContext } from "../settings/report-settings.js";
import { assertSpeaksForTheInstance, type OrgReach } from "../authz/org-reach.js";

/**
 * A vocabulary, and each term in it, has no organisation: one row serves every organisation of the
 * instance, so only the instance changes it (#1448, #1449, F-041). That is
 * acting in the root organisation, or holding the permission with `:all_orgs`.
 */
export const VOCABULARIES_ARE_THE_INSTANCES = "taxonomy.vocabularies_are_the_instances";

async function loadTaxonomy(id: string) {
  const taxonomy = await findTaxonomyById(id);
  if (!taxonomy) throw new NotFoundError({ messageKey: "taxonomy.not_found" });
  return taxonomy;
}

/** Every `contentTypeKeys` entry must reference a real content type. */
async function assertContentTypeKeys(keys: string[] | undefined): Promise<void> {
  if (!keys || keys.length === 0) return;
  const existing = await existingContentTypeKeys(keys);
  const missing = keys.filter((k) => !existing.has(k));
  if (missing.length > 0) {
    throw new BadRequestError({
      messageKey: "taxonomy.unknown_content_type_keys",
      params: { keys: missing.join(", ") },
    });
  }
}

/**
 * A vocabulary's own term-page pattern is held to the instance setting's rule
 * (`term_path_pattern`): a `/`, `{slug}`, `{key}` at most. Null clears it.
 */
function assertPathPattern(value: string | null | undefined): void {
  if (value === undefined || value === null) return;
  const problem = termPathPatternProblem(value);
  if (problem === "settings.term_path_not_a_pattern") {
    throw new ValidationError(
      { pathPattern: "settings.term_path_not_a_pattern" },
      { messageKey: "settings.term_path_not_a_pattern" },
    );
  }
  if (problem === "settings.term_path_needs_slug") {
    throw new ValidationError(
      { pathPattern: "settings.term_path_needs_slug" },
      { messageKey: "settings.term_path_needs_slug" },
    );
  }
  if (problem === "settings.term_path_unknown_placeholder") {
    throw new ValidationError(
      { pathPattern: "settings.term_path_unknown_placeholder" },
      { messageKey: "settings.term_path_unknown_placeholder" },
    );
  }
}

export async function listTaxonomiesForAdmin(
  query: ListQueryInput & { hierarchical?: boolean } = {},
) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = taxonomyListContract.resolve(query, dateContext);
  const { rows, total } = await listTaxonomiesPage({
    filter: {
      AND: [where, query.hierarchical === undefined ? {} : { hierarchical: query.hierarchical }],
    },
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return { taxonomies: rows.map(toTaxonomySummary), ...pageMeta(total, page) };
}

/** A single taxonomy with its fully-assembled term tree (all terms). */
export async function getTaxonomyDetailForAdmin(id: string): Promise<TaxonomyDetail> {
  const taxonomy = await loadTaxonomy(id);
  const terms = await listTerms(id);
  return toTaxonomyDetail(taxonomy, terms);
}

export async function createTaxonomyForAdmin(
  data: TaxonomyScalarData & { key: string; name: string },
  reach: OrgReach,
): Promise<TaxonomySummary> {
  assertSpeaksForTheInstance(reach, VOCABULARIES_ARE_THE_INSTANCES);
  assertPathPattern(data.pathPattern);
  await assertContentTypeKeys(data.contentTypeKeys);
  try {
    const taxonomy = await createTaxonomy(data);
    await bustTaxonomy(taxonomy.key);
    return toTaxonomySummary(taxonomy);
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError({ messageKey: "taxonomy.key_exists" });
    throw error;
  }
}

export async function updateTaxonomyForAdmin(
  id: string,
  { redirectOldAddresses, ...data }: TaxonomyScalarData & { redirectOldAddresses?: boolean },
  reach: OrgReach,
): Promise<TaxonomySummary> {
  assertSpeaksForTheInstance(reach, VOCABULARIES_ARE_THE_INSTANCES);
  await loadTaxonomy(id);
  assertPathPattern(data.pathPattern);
  await assertContentTypeKeys(data.contentTypeKeys);
  const taxonomy = await updateTaxonomy(id, data, {
    instancePattern: await getTermPathPattern(),
    redirectOldAddresses: redirectOldAddresses ?? true,
  });
  await bustTaxonomy(taxonomy.key);
  // F-365: a composed page shows the terms of a vocabulary, and a vocabulary
  // retired or re-scoped changes what it shows (as a term's rename already does).
  await bustPageDependency("taxonomy", taxonomy.key);
  return toTaxonomySummary(taxonomy);
}

export async function deleteTaxonomyForAdmin(id: string, reach: OrgReach): Promise<void> {
  assertSpeaksForTheInstance(reach, VOCABULARIES_ARE_THE_INSTANCES);
  const taxonomy = await loadTaxonomy(id);
  // F-364: a field naming the key and an entry holding its terms are left
  // pointing at nothing, and the damage then surfaces as a 422 on an innocent
  // save. Refused with what is in the way.
  const { fields, entries } = await countTaxonomyDependents(id, taxonomy.key);
  if (fields > 0 || entries > 0) {
    throw new ConflictError({
      messageKey: "taxonomy.in_use",
      params: { key: taxonomy.key, fields, entries },
    });
  }
  await deleteTaxonomy(id);
  await bustTaxonomy(taxonomy.key);
  await bustPageDependency("taxonomy", taxonomy.key);
}
