import type { Prisma, Term } from "../../generated/prisma/client.js";
import { findInstanceAsset } from "../organization/instance-references.js";
import { findFormById } from "../../repositories/spec/spec.repository.js";
import {
  childPathDepth,
  countTermsInTaxonomy,
  createTerm,
  deleteTerm,
  descendantsOf,
  findTaxonomyById,
  findTermById,
  listTerms,
  listTermsPage,
  reorderTerms,
  updateTermInTree,
  type TermScalarData,
  type findTermsOfEntry,
} from "../../repositories/taxonomy/taxonomy.repository.js";
import {
  buildTermTree,
  toTaxonomyDetail,
  toTermNode,
  type TaxonomyDetail,
  type TermNode,
} from "../../models/taxonomy/taxonomy.mappers.js";
import { termListContract } from "../../models/taxonomy/taxonomy.schemas.js";
import { resolveField } from "../../i18n/translatable.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { loadEntityTranslations } from "../i18n/translation-store.js";
import { listDateContext } from "../settings/report-settings.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { pageMeta } from "../../utils/pagination.js";
import { bustTaxonomy } from "../../lib/cache/taxonomy-cache.js";
import { writeTranslation } from "../i18n/translate.service.js";
import { bustPageDependency } from "../content/content-page.service.js";
import { BadRequestError, ConflictError, NotFoundError } from "../../utils/app-error.js";
import {
  assertDepth,
  assertHierarchy,
  assertIconChoice,
  assertSameTaxonomy,
  assertWithinMaxTerms,
  isWithinSubtree,
  MAX_TERM_DEPTH,
} from "./term-validation.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { assertSpeaksForTheInstance, type OrgReach } from "../authz/org-reach.js";

/**
 * A vocabulary, and each term in it, has no organisation: one row serves every organisation of the
 * instance, so only the instance changes it (#1448, #1449, F-041). That is
 * acting in the root organisation, or holding the permission with `:all_orgs`.
 */
const VOCABULARIES_ARE_THE_INSTANCES = "taxonomy.vocabularies_are_the_instances";

export interface CreateTermInput {
  parentId?: string | null;
  name: string;
  slug: string;
  description?: string | null;
  iconSlug?: string | null;
  imageAssetId?: string | null;
  specFormId?: string | null;
  metadata?: Record<string, unknown>;
  isActive?: boolean;
}

export type UpdateTermInput = Partial<CreateTermInput>;

export interface ListTermsQuery extends ListQueryInput {
  taxonomyId?: string;
  isActive?: boolean;
}

/**
 * The terms of every vocabulary in one list (#222): what a picker searches when
 * a collection's member or a campaign's target may be a term of any of them.
 * The tree of one vocabulary is its own read; this is flat and paged.
 *
 * `isActive` asks for both flags, as every reader of a term does: a term of a
 * retired vocabulary is as unusable as a retired term.
 */
export async function listTermsForAdmin(query: ListTermsQuery, locale: string) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = termListContract.resolve(query, dateContext);
  const inUse: Prisma.TermWhereInput = { isActive: true, taxonomy: { isActive: true } };
  const { rows, total } = await listTermsPage({
    where: {
      AND: [
        where,
        query.taxonomyId === undefined ? {} : { taxonomyId: query.taxonomyId },
        query.isActive === undefined ? {} : query.isActive ? inUse : { NOT: inUse },
      ],
    },
    orderBy,
    skip: page.skip,
    take: page.take,
  });
  return { terms: await termRows(rows, locale), ...pageMeta(total, page) };
}

/** Terms of any vocabulary as a list names them, each in the reader's language. */
export async function termRows(rows: Awaited<ReturnType<typeof findTermsOfEntry>>, locale: string) {
  const [translations, defaultLocale] = await Promise.all([
    loadEntityTranslations(
      "term",
      rows.map((row) => row.id),
    ),
    getDefaultLocale(),
  ]);
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    displayName: resolveField(
      row.name,
      translations.get(row.id) ?? {},
      "name",
      locale,
      defaultLocale,
    ),
    slug: row.slug,
    parentId: row.parentId,
    depth: row.depth,
    isActive: row.isActive,
    taxonomy: row.taxonomy,
  }));
}

async function loadTaxonomy(taxonomyId: string) {
  const taxonomy = await findTaxonomyById(taxonomyId);
  if (!taxonomy) throw new NotFoundError({ messageKey: "taxonomy.not_found" });
  return taxonomy;
}

async function loadTermInTaxonomy(taxonomyId: string, termId: string) {
  const term = await findTermById(termId);
  if (!term || term.taxonomyId !== taxonomyId)
    throw new NotFoundError({ messageKey: "term.not_found" });
  return term;
}

/** A term's image must be the instance's (#1112) — a shared taxonomy's term, a company's file otherwise. */
async function assertAssetExists(imageAssetId: string | null | undefined): Promise<void> {
  if (imageAssetId && !(await findInstanceAsset(imageAssetId))) {
    throw new BadRequestError({ messageKey: "term.image_asset_unknown" });
  }
}

/** A term's attached spec form (M15) must be a real, active form. */
async function assertSpecFormActive(specFormId: string | null | undefined): Promise<void> {
  if (specFormId) {
    const form = await findFormById(specFormId);
    if (!form || !form.isActive) {
      throw new BadRequestError({ messageKey: "term.spec_form_unknown" });
    }
  }
}

function toScalarWrite(input: UpdateTermInput): TermScalarData {
  return {
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.slug !== undefined ? { slug: input.slug } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.iconSlug !== undefined ? { iconSlug: input.iconSlug } : {}),
    ...(input.imageAssetId !== undefined ? { imageAssetId: input.imageAssetId } : {}),
    ...(input.specFormId !== undefined ? { specFormId: input.specFormId } : {}),
    ...(input.metadata !== undefined ? { metadata: input.metadata as Prisma.InputJsonValue } : {}),
    ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
  };
}

/**
 * The term as the admin sees it after a write, with the children it really has
 * (F-611): `children: []` was a statement that a term with a subtree had none.
 */
async function termWithChildren(taxonomyId: string, term: Term): Promise<TermNode> {
  const find = (nodes: TermNode[]): TermNode | null => {
    for (const node of nodes) {
      if (node.id === term.id) return node;
      const inside = find(node.children);
      if (inside) return inside;
    }
    return null;
  };
  return find(buildTermTree(await listTerms(taxonomyId))) ?? toTermNode(term);
}

export async function createTermForAdmin(
  taxonomyId: string,
  input: CreateTermInput,
  reach: OrgReach,
): Promise<TermNode> {
  assertSpeaksForTheInstance(reach, VOCABULARIES_ARE_THE_INSTANCES);
  const taxonomy = await loadTaxonomy(taxonomyId);

  const parent = input.parentId ? await findTermById(input.parentId) : null;
  if (input.parentId && !parent) throw new BadRequestError({ messageKey: "term.parent_unknown" });
  assertHierarchy(taxonomy.hierarchical, input.parentId);
  if (parent) assertSameTaxonomy(parent.taxonomyId, taxonomyId);
  assertDepth(parent ? parent.depth : null);
  // The width bound, beside the depth bound (#730). Counted per create rather
  // than held anywhere: the number is a thousand and the query is an indexed
  // count, and a cached figure would be a second place for the truth to live.
  assertWithinMaxTerms(await countTermsInTaxonomy(taxonomyId));
  assertIconChoice(input.iconSlug, input.imageAssetId);
  await assertAssetExists(input.imageAssetId);
  await assertSpecFormActive(input.specFormId);

  try {
    const term = await createTerm({
      taxonomyId,
      parentId: input.parentId ?? null,
      name: input.name,
      slug: input.slug,
      ...toScalarWrite(input),
    });
    await bustTaxonomy(taxonomy.key);
    return toTermNode(term);
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError({ messageKey: "term.slug_exists" });
    throw error;
  }
}

export async function updateTermForAdmin(
  taxonomyId: string,
  termId: string,
  input: UpdateTermInput,
  reach: OrgReach,
): Promise<TermNode> {
  assertSpeaksForTheInstance(reach, VOCABULARIES_ARE_THE_INSTANCES);
  const taxonomy = await loadTaxonomy(taxonomyId);
  const term = await loadTermInTaxonomy(taxonomyId, termId);

  // Resulting image choice (merge patch over current).
  const iconSlug = input.iconSlug !== undefined ? input.iconSlug : term.iconSlug;
  const imageAssetId = input.imageAssetId !== undefined ? input.imageAssetId : term.imageAssetId;
  assertIconChoice(iconSlug, imageAssetId);
  if (input.imageAssetId !== undefined) await assertAssetExists(input.imageAssetId);
  if (input.specFormId !== undefined) await assertSpecFormActive(input.specFormId);

  // Reparenting (a parentId change) re-validates hierarchy/cycle/depth and
  // rebuilds the whole subtree's materialized path.
  try {
    // F-368, F-369: the move and the other changes are one write, and the move is
    // judged on the tree as it is under the taxonomy's lock, not as it was when
    // this request started.
    const updated = await updateTermInTree(taxonomyId, termId, {
      newParentId: input.parentId,
      scalar: toScalarWrite(input),
      check: ({ taxonomy: locked, term: fresh, newParent, descendants }) => {
        const newParentId = input.parentId ?? null;
        if (newParentId && !newParent) {
          throw new BadRequestError({ messageKey: "term.parent_unknown" });
        }
        assertHierarchy(locked.hierarchical, newParentId);
        if (newParent) {
          assertSameTaxonomy(newParent.taxonomyId, taxonomyId);
          if (isWithinSubtree({ id: newParent.id, path: newParent.path }, fresh)) {
            throw new BadRequestError({ messageKey: "term.move_into_descendant" });
          }
        }
        // The deepest descendant must still fit under MAX_TERM_DEPTH at the new spot.
        const subtreeHeight =
          descendants.reduce((m, d) => Math.max(m, d.depth), fresh.depth) - fresh.depth;
        const newOwnDepth = childPathDepth(newParent).depth;
        if (newOwnDepth + subtreeHeight > MAX_TERM_DEPTH) {
          throw new BadRequestError({
            messageKey: "term.too_deep",
            params: { max: MAX_TERM_DEPTH + 1 },
          });
        }
      },
    });
    if (!updated) throw new NotFoundError({ messageKey: "term.not_found" });
    await bustTaxonomy(taxonomy.key);
    // Pages SHOW a term's name and slug, so renaming one makes every page
    // carrying it wrong (M46 T46.3b AC3). Both addresses are busted because a
    // rename may have changed the slug, and the pages were filed under the old
    // one. The fan-out is returned and reported by the entry point.
    await bustPageDependency("term", `${taxonomy.key}:${term.slug}`);
    if (updated.slug !== term.slug) {
      await bustPageDependency("term", `${taxonomy.key}:${updated.slug}`);
    }
    return await termWithChildren(taxonomyId, updated);
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError({ messageKey: "term.slug_exists" });
    throw error;
  }
}

/**
 * Persist a new sibling order under one parent (null = roots). Every id must be
 * an existing sibling under that parent in this taxonomy, else the whole call is
 * rejected (400) before any write. Returns the taxonomy with its reassembled tree.
 */
export async function reorderTermsForAdmin(
  taxonomyId: string,
  parentId: string | null,
  orderedTermIds: string[],
  reach: OrgReach,
): Promise<TaxonomyDetail> {
  assertSpeaksForTheInstance(reach, VOCABULARIES_ARE_THE_INSTANCES);
  const taxonomy = await loadTaxonomy(taxonomyId);
  // The membership loop that used to stand here moved into `reorderTerms`,
  // which reads the sibling set in the same transaction that renumbers (#975).
  // It checked membership only: every id had to be a sibling, but no sibling
  // had to appear and no id had to appear once, so a subset silently renumbered
  // part of the level and left the rest at whatever position it held.
  await reorderTerms(taxonomyId, parentId, orderedTermIds);
  await bustTaxonomy(taxonomy.key);
  return toTaxonomyDetail(taxonomy, await listTerms(taxonomyId));
}

export async function deleteTermForAdmin(
  taxonomyId: string,
  termId: string,
  reach: OrgReach,
): Promise<void> {
  assertSpeaksForTheInstance(reach, VOCABULARIES_ARE_THE_INSTANCES);
  const taxonomy = await loadTaxonomy(taxonomyId);
  const term = await loadTermInTaxonomy(taxonomyId, termId);
  // Read before the delete: the cascade takes the descendants with it, and the
  // pages that show any of them are as stale as the ones that show the term.
  const descendants = await descendantsOf(term);
  await deleteTerm(termId); // cascades the subtree + EntryTerm rows
  await bustTaxonomy(taxonomy.key);
  for (const gone of descendants) {
    await bustPageDependency("term", `${taxonomy.key}:${gone.slug}`);
  }
  // …and the composed pages that rendered it, which the RENAME path beside this
  // one already busts (found by W8.4's census). A page holding a term that no
  // longer exists is the same staleness a rename leaves, with less to go on:
  // after a rename the label is merely old, after a delete it names nothing.
  await bustPageDependency("term", `${taxonomy.key}:${term.slug}`);
}

export interface TermTranslationInput {
  name?: string;
  description?: string;
}

/**
 * Write a term's `name`/`description` translation for a locale (M28 T28.6). Each
 * field goes through the validated write-side (registry + enabled-locale +
 * length); the taxonomy cache is busted so the localized read is immediate.
 */
export async function translateTermForAdmin(
  taxonomyId: string,
  termId: string,
  locale: string,
  input: TermTranslationInput,
  reach: OrgReach,
): Promise<TermNode> {
  assertSpeaksForTheInstance(reach, VOCABULARIES_ARE_THE_INSTANCES);
  const taxonomy = await loadTaxonomy(taxonomyId);
  const term = await loadTermInTaxonomy(taxonomyId, termId);

  if (input.name !== undefined) {
    await writeTranslation({
      entityType: "term",
      entityId: termId,
      field: "name",
      locale,
      value: input.name,
    });
  }
  if (input.description !== undefined) {
    await writeTranslation({
      entityType: "term",
      entityId: termId,
      field: "description",
      locale,
      value: input.description,
    });
  }
  await bustTaxonomy(taxonomy.key);
  // F-371: a page shows a term's name, so a translation of it is as much a
  // change to the page as a rename is.
  await bustPageDependency("term", `${taxonomy.key}:${term.slug}`);
  return termWithChildren(taxonomyId, term);
}
