import { SYSTEM_VIEWER } from "../authz/visibility.js";
import { prisma } from "../../database/prisma.js";
import type { AdminAccess } from "../authz/admin-access.js";
import { Prisma } from "../../generated/prisma/client.js";
import {
  findEntryById,
  findEntryInOrganization,
  type EntryWithComposition,
} from "../../repositories/content/entry.repository.js";
import {
  copyEntryFieldOrigins,
  copyEntryLayout,
  copyEntryPrices,
  copyEntrySpec,
  copyEntryTerms,
  findInheritedChildIds,
} from "../../repositories/content/entry-copy.repository.js";
import {
  findContentTypeById,
  type ContentTypeWithFields,
} from "../../repositories/content/content-type.repository.js";
import { readContentTypeConfig } from "../../models/content/content-relations.config.js";
import { buildUrlKey } from "../../lib/url-key.js";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../../utils/app-error.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { syncEntryReferences } from "./reference.service.js";
import { syncEntryAttachments } from "./attachment-mirror.js";
import { syncEntryTerms } from "../taxonomy/entry-term.service.js";
import { snapshotEntry } from "./entry-version.service.js";
import { bustContentPagesForEntry } from "./content-page.service.js";
import { getEntryForAdmin } from "./entry-admin.service.js";
import { resolveSlugTransliteration, slugify, type SlugTransliteration } from "./entry-slug.js";
import { resolveFields } from "./entry-mappers.js";
import { copyEntryData, remapReferences } from "./duplicate/field-copy.js";
import { AuditAction, recordAudit } from "../audit/audit.service.js";
import { captureChange } from "../history/capture.js";
import { HistoryTargetType } from "../history/constants.js";
import type { EntryDTO } from "../../models/content/content-entry.types.js";
import { DEFAULT_COPY_SCOPE, resolveCopyScope, type CopyScope } from "./duplicate/scope.js";

/**
 * Duplicating an entry (M45 T45.1a).
 *
 * The machinery mostly existed and was reachable only through translation:
 * `entry-translation.service.ts` clones blocks, spec values, references, terms
 * and url keys as a side effect of creating a sister, and there was no way to
 * copy a piece within one locale at all. This is that operation, named, scoped
 * and callable — and T45.1c then puts the translation path on top of it, so
 * there is one copier rather than two that drift.
 *
 * ## Three properties, each of them a decision
 *
 * **All of it, or none of it.** The whole copy runs in one transaction, as the
 * Quark precedent's `DB::transaction` does. A half-written duplicate is worse
 * than a failure: it appears in the list looking finished.
 *
 * **Always a draft.** Regardless of the source's status, and enforced here
 * rather than by the caller — a published copy is a second live URL nobody
 * asked for, and on a storefront that is a duplicate-content penalty at best.
 *
 * **The copy is a different thing.** It takes a fresh slug and url key, it
 * starts a translation group of its own, and it claims none of the source's
 * shared unique values (a reference code identifies ONE product). Everything
 * else is carried, because the failure that matters is the silent one: D45.2
 * settles children the same way, for the same reason.
 */

/**
 * How deep a subtree a single duplication will carry.
 *
 * `MAX_INHERIT_DEPTH` is five, so a chain longer than this could not be
 * resolved as content anyway. A tree deeper than the bound is REFUSED naming
 * the depth (D45.2) — never truncated, because a truncated copy is the
 * looks-complete-and-is-not failure this milestone exists to prevent.
 */
export const MAX_COPY_DEPTH = 5;

/**
 * How many copies one request may mint.
 *
 * The precedent's `copier($sourcePost, $count, $only)` has the parameter and it
 * is genuinely used — an operator seeding a range makes ten at once. Bounded
 * because the whole batch shares one transaction.
 */
export const MAX_COPY_COUNT = 20;

export interface DuplicateEntryInput {
  /** Which concerns the copy carries. An unnamed concern takes its default. */
  scope?: Partial<CopyScope> | null;
  /** The copy's title. Defaults to the source's, suffixed. */
  title?: string;
  /** The copy's slug. Defaults to the source's, suffixed and de-collided. */
  slug?: string;
  /** How many copies to make (1..{@link MAX_COPY_COUNT}). */
  count?: number;
  /** The locale to copy INTO. Defaults to the source's — a duplicate, not a translation. */
  locale?: string;
  /** The sisterhood group the copy joins. Absent = a group of its own. */
  translationGroupId?: string;
  /**
   * Whether to record `content.entry_duplicated`.
   *
   * The translation path passes false: it records `content.translation_created`
   * for the same act, and two audit entries describing one event in different
   * words is how an audit log stops being readable.
   */
  audit?: boolean;
}

/** What a copy did with the source's children (AC7 — the rule is in the response). */
export interface DuplicatedChildren {
  /** D45.2: a duplicate carries its children. Stated rather than implied. */
  rule: "carried" | "excluded";
  /** How many descendants were copied, at every depth. */
  copied: number;
  /** The deepest level reached, 0 when the entry had no children. */
  depth: number;
}

/**
 * How wide this duplication may reach (M33 T33.5b).
 *
 * A default of the root organisation with `own_org` is what a script or a
 * worker gets, and it is the NARROW answer — a caller that genuinely reads
 * every organisation says so, rather than being handed it by omission.
 */
/**
 * Required, with no defaults (#1025) — it IS `AdminAccess`.
 *
 * Per-record visibility travels with it: a restricted source is a 404, not a 403.
 */
export type DuplicateAccess = AdminAccess;

export interface DuplicateEntryResult {
  entries: EntryDTO[];
  children: DuplicatedChildren;
  /** The scope actually applied, defaults filled in. */
  scope: CopyScope;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * The next free slug for a copy, deterministically.
 *
 * `hat` → `hat-copy` → `hat-copy-2` → `hat-copy-3`. The suffix is appended to
 * the SOURCE's slug rather than to the previous copy's, so duplicating the same
 * entry four times gives a readable series instead of `hat-copy-copy-copy`.
 */
export function nextCopySlug(
  baseSlug: string,
  taken: ReadonlySet<string>,
  standard: SlugTransliteration,
): string {
  const root = slugify(`${baseSlug}-copy`, standard);
  if (!taken.has(root)) return root;
  for (let n = 2; ; n += 1) {
    const candidate = `${root}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** The reference field a type inherits its parent through, or null. */
function inheritFieldKeyOf(type: ContentTypeWithFields): string | null {
  return readContentTypeConfig(type.config).inheritsFrom?.fieldKey ?? null;
}

interface CopyPlanNode {
  entryId: string;
  /** Where this node's parent reference must be re-pointed, once the parent is copied. */
  parentFieldKey: string | null;
  children: CopyPlanNode[];
}

/**
 * Walk the inheritance subtree under `entryId`, refusing one deeper than the
 * bound.
 *
 * Depth is checked while descending rather than after collecting, so a
 * pathological tree is refused before it is read into memory. A cycle is
 * impossible through this edge — inheritance is depth-bounded by the resolver
 * too — but `seen` makes that a property of this code rather than of another.
 */
async function planSubtree(
  entryId: string,
  depth: number,
  seen: Set<string>,
  getType: (id: string) => Promise<ContentTypeWithFields | null>,
  access: DuplicateAccess,
): Promise<CopyPlanNode> {
  if (depth > MAX_COPY_DEPTH) {
    throw new BadRequestError({
      messageKey: "entry.duplicate_too_deep",
      params: { depth: MAX_COPY_DEPTH },
    });
  }
  seen.add(entryId);
  const entry = await findEntryById(entryId, { viewer: SYSTEM_VIEWER });
  const type = entry ? await getType(entry.contentTypeId) : null;
  const fieldKey = type ? inheritFieldKeyOf(type) : null;
  const node: CopyPlanNode = { entryId, parentFieldKey: null, children: [] };
  if (!fieldKey) return node;

  for (const childId of await findInheritedChildIds(entryId, fieldKey)) {
    if (seen.has(childId)) continue;
    // Read as the caller (F-049): a child restricted to roles they lack, or in
    // another organisation, is not copied into a draft they own, and neither is
    // anything under it.
    if (!(await findEntryInOrganization(childId, access))) continue;
    const child = await planSubtree(childId, depth + 1, seen, getType, access);
    child.parentFieldKey = fieldKey;
    node.children.push(child);
  }
  return node;
}

function subtreeDepth(node: CopyPlanNode, level = 0): number {
  return node.children.reduce((max, child) => Math.max(max, subtreeDepth(child, level + 1)), level);
}

function countDescendants(node: CopyPlanNode): number {
  return node.children.reduce((sum, child) => sum + 1 + countDescendants(child), 0);
}

async function copyOne(
  tx: Prisma.TransactionClient,
  args: {
    /**
     * The row being copied, ALREADY authorised by the caller.
     *
     * Passed rather than re-read inside the transaction: a second read by id
     * would be an unnarrowed read of a scoped model, and the narrowing that
     * matters — the acting organisation — was applied once, at the top of
     * `duplicateEntry`, where it can be refused with a 404.
     */
    source: { id: string } & Pick<
      EntryWithComposition,
      | "organizationId"
      | "contentTypeId"
      | "data"
      | "seo"
      | "sortOrder"
      | "visibleToRoleIds"
      | "translationGroupId"
    >;
    type: ContentTypeWithFields;
    scope: CopyScope;
    title: string;
    slug: string;
    urlEncode: string;
    locale: string;
    translationGroupId?: string;
    actorId: string;
    /** Source id → copy id, so a reference to something copied here re-points. */
    remap?: ReadonlyMap<string, string>;
  },
): Promise<{ id: string }> {
  const source = args.source;
  const data = copyEntryData(resolveFields(args.type), asRecord(source.data), {
    scope: args.scope,
    remap: args.remap,
    // The same thing in another language keeps its identifying values; a new
    // thing does not. Derived, never passed in.
    keepsIdentity: args.translationGroupId === source.translationGroupId,
  });

  const created = await tx.entry.create({
    data: {
      organizationId: source.organizationId,
      contentTypeId: source.contentTypeId,
      title: args.title,
      slug: args.slug,
      urlEncode: args.urlEncode,
      locale: args.locale,
      // Never the source's status (AC4). Publishing a copy is a human act.
      status: "DRAFT",
      // …and never the source's template-ness (M52 T52.8 AC 5). The flag says
      // "this is a starting point", which is a claim about THIS row; carrying
      // it would make every instantiation another template and the editor would
      // end up with a tree of them, none of which can be published.
      isTemplate: false,
      data: data as Prisma.InputJsonValue,
      seo:
        args.scope.fields && source.seo != null
          ? (source.seo as Prisma.InputJsonValue)
          : Prisma.DbNull,
      sortOrder: source.sortOrder,
      authorId: args.actorId,
      visibleToRoleIds: source.visibleToRoleIds,
      // Provenance (T45.1d): recorded values, so the copy survives the origin's
      // deletion with "made from an entry that no longer exists" rather than a
      // dangling key.
      duplicatedFromEntryId: source.id,
      duplicatedByUserId: args.actorId,
      ...(args.translationGroupId ? { translationGroupId: args.translationGroupId } : {}),
    },
  });

  // The history row lives or dies with the copy it describes, because it is
  // written on the SAME transaction client (M37). A duplication that rolled
  // back leaving "this entry was created" behind would be a history nothing in
  // the data could falsify.
  await captureChange(tx, HistoryTargetType.Entry, { before: null, after: created });

  const target = { sourceEntryId: source.id, targetEntryId: created.id };
  if (args.scope.blocks) await copyEntryLayout(tx, target);
  if (args.scope.terms) await copyEntryTerms(tx, target);
  if (args.scope.specs) await copyEntrySpec(tx, target);
  if (args.scope.prices) await copyEntryPrices(tx, target);
  // Gated on `fields`, because the markers describe the field VALUES: a copy
  // that took no field values has nothing for them to be about.
  if (args.scope.fields) await copyEntryFieldOrigins(tx, target);

  return { id: created.id };
}

/**
 * Reconcile the derived mirrors for a freshly written copy.
 *
 * Outside the transaction, exactly where `createEntryForAdmin` puts them: the
 * three mirrors reconcile the whole set from `data` on every write, so running
 * them again is a no-op and running them late is self-correcting. The rows they
 * write are declared `clone`/`share` in `model-copy.ts` in the sense that the
 * copy ENDS UP with them — never by inserting edges directly, which would make
 * a mirror and its source disagree.
 */
async function reconcileMirrors(entryId: string): Promise<void> {
  await syncEntryReferences(entryId);
  await syncEntryAttachments(entryId);
  await syncEntryTerms(entryId);
}

/**
 * Duplicate an entry, carrying the concerns the scope names.
 *
 * Returns one DTO per copy, plus what happened to the source's children — the
 * rule is in the response because "did it take the sub-pages?" is the question
 * an operator asks immediately afterwards, and answering it in a document is
 * answering it in the wrong place.
 */
/**
 * Every slug and url key already spoken for, per (content type, locale), read
 * ONCE per call and through the TRANSACTION (#996).
 *
 * ## The defect this exists to remove
 *
 * `POST /admin/entries/{id}/duplicate` answered **500** whenever two copies
 * wanted the same url key — and with a subtree it always did, because the root
 * and the children de-collided from two different sources and only one of them
 * could see what this call had already written:
 *
 *   · the ROOT loaded the url keys once before the transaction and appended to
 *     the array as it minted, so the roots agreed among themselves;
 *   · each CHILD rebuilt the list from scratch through the module-level
 *     `prisma` client rather than `tx`, so inside the transaction it could see
 *     neither the root's rows nor its own siblings'.
 *
 * The asymmetry that hid it: the slug on the adjacent line already read through
 * `tx`, so the slug was right and the url key was wrong on the same node, and
 * the failure looked like a url-key bug rather than a visibility one.
 *
 * ## Why one object rather than two reads at the call site
 *
 * Because "the set of names taken" is one fact with two spellings, and the two
 * spellings drifting apart is exactly what #996 is. A caller asks this; it
 * cannot ask half of it, and it cannot ask it through the wrong client.
 *
 * Reads are memoised per (type, locale) — AC6: a 50-node subtree issues two
 * queries for each DISTINCT namespace it touches, not two per node.
 */
interface TakenNames {
  slugs: Set<string>;
  urlKeys: string[];
}

function takenNamesIn(tx: Prisma.TransactionClient) {
  const cache = new Map<string, TakenNames>();
  return async function namesFor(contentTypeId: string, locale: string): Promise<TakenNames> {
    const key = `${contentTypeId}\u0000${locale}`;
    const held = cache.get(key);
    if (held) return held;
    const rows = await tx.entry.findMany({
      where: { contentTypeId, locale },
      select: { slug: true, urlEncode: true },
    });
    const names: TakenNames = {
      slugs: new Set(rows.map((r) => r.slug)),
      urlKeys: rows.map((r) => r.urlEncode),
    };
    cache.set(key, names);
    return names;
  };
}

/**
 * Everything a duplicate reads and refuses BEFORE it writes: the source, the
 * count, the scope, the type and the planned subtree. The real call and a bulk
 * rehearsal (F-296) both run it.
 */
async function planDuplicate(
  source: NonNullable<Awaited<ReturnType<typeof findEntryInOrganization>>>,
  input: DuplicateEntryInput,
  access: DuplicateAccess,
) {
  const sourceId = source.id;
  const count = input.count ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > MAX_COPY_COUNT) {
    throw new ValidationError(
      { count: "entry.duplicate_count_out_of_range" },
      {
        messageKey: "entry.duplicate_count_out_of_range",
        params: { max: MAX_COPY_COUNT },
      },
    );
  }

  const scope = resolveCopyScope(input.scope);
  const locale = input.locale ?? source.locale;

  const typeCache = new Map<string, ContentTypeWithFields | null>();
  const getType = async (id: string): Promise<ContentTypeWithFields | null> => {
    if (!typeCache.has(id)) typeCache.set(id, await findContentTypeById(id));
    return typeCache.get(id) ?? null;
  };
  const sourceType = await getType(source.contentTypeId);
  if (!sourceType) throw new NotFoundError({ messageKey: "content.type_not_found" });

  // The subtree is planned BEFORE the transaction opens: reading it inside
  // would hold the write locks for the length of a tree walk, and refusing a
  // too-deep tree after writing the root is a rollback nobody needed.
  const plan = scope.children
    ? await planSubtree(sourceId, 0, new Set(), getType, access)
    : { entryId: sourceId, parentFieldKey: null, children: [] as CopyPlanNode[] };
  return { count, scope, locale, getType, sourceType, plan };
}

/** Every refusal of a duplicate, without the write. */
export async function checkDuplicateEntry(
  sourceId: string,
  input: DuplicateEntryInput,
  access: DuplicateAccess,
): Promise<void> {
  const source = await findEntryInOrganization(sourceId, access);
  if (!source) throw new NotFoundError({ messageKey: "entry.not_found" });
  await planDuplicate(source, input, access);
}

export async function duplicateEntry(
  sourceId: string,
  input: DuplicateEntryInput,
  actorId: string,
  access: DuplicateAccess,
): Promise<DuplicateEntryResult> {
  // The organisation narrowing is applied ONCE, here, and everything below
  // works from the row it returned. A source in another organisation is a 404
  // rather than a 403, on the T33.3b convention: a caller must not learn that
  // it exists.
  const source = await findEntryInOrganization(sourceId, access);
  if (!source) throw new NotFoundError({ messageKey: "entry.not_found" });
  const { count, scope, locale, getType, sourceType, plan } = await planDuplicate(
    source,
    input,
    access,
  );

  const slugStandard = await resolveSlugTransliteration();

  const written: string[] = [];
  const roots: string[] = [];
  /** Source entry id → its copy. Filled as the copies are written, then used to
   * re-point every reference that names something copied in this operation. */
  const remap = new Map<string, string>();

  // 🔴 The index decides (the wave-6 rule, AC5). Within ONE call nothing can
  // collide any more — `namesFor` is the single view every node mints from —
  // but two duplicates of the same source running at once each read their own
  // snapshot, mint the same next name, and one loses at the unique index. That
  // is a real conflict and it answers 409: a retry loop would paper over a
  // genuine race, and a 500 tells the caller nothing, when "somebody else just
  // took that name, try again" is exactly what they can act on.
  try {
    await prisma.$transaction(
      async (tx) => {
        // 🔴 Read INSIDE the transaction, and through `tx` (#996, AC4). The two
        // reads this replaces ran before it opened, so a root minted from a view
        // that predated its own writes while its children read a third view
        // again, through a different client.
        const namesFor = takenNamesIn(tx);
        const { slugs: taken, urlKeys: existingUrlKeys } = await namesFor(
          source.contentTypeId,
          locale,
        );

        for (let n = 0; n < count; n += 1) {
          const title = input.title ?? `${source.title} (copy)`;
          // A supplied slug names ONE copy. Asking for several and a slug is a
          // contradiction, so the series wins and the slug is only honoured for a
          // single copy — the alternative is minting `my-slug-2` from a value the
          // caller chose precisely because they wanted that exact string.
          const chosenSlug =
            input.slug && count === 1
              ? slugify(input.slug, slugStandard)
              : nextCopySlug(source.slug, taken, slugStandard);
          taken.add(chosenSlug);
          const urlEncode = buildUrlKey(title, { existing: existingUrlKeys });
          existingUrlKeys.push(urlEncode);

          // One `remap` PER COPY, not one for the whole call. Asking for three
          // copies of a subtree means three independent subtrees; sharing the map
          // would re-point the second copy's children at the first copy's parent.
          const localRemap = new Map<string, string>();
          const copy = await copyOne(tx, {
            source,
            type: sourceType,
            scope,
            title,
            slug: chosenSlug,
            urlEncode,
            locale,
            ...(input.translationGroupId ? { translationGroupId: input.translationGroupId } : {}),
            actorId,
            remap: localRemap,
          });
          localRemap.set(sourceId, copy.id);
          roots.push(copy.id);
          written.push(copy.id);

          // Descendants, breadth-first. Each one's references are re-pointed
          // through the map as it is written, and every copy is swept again after
          // the transaction so a reference to a SIBLING copied later resolves too.
          const queue: CopyPlanNode[] = [...plan.children];
          while (queue.length > 0) {
            const node = queue.shift()!;
            const childEntry = await findEntryById(node.entryId, { viewer: SYSTEM_VIEWER });
            const childType = childEntry ? await getType(childEntry.contentTypeId) : null;
            if (!childEntry || !childType) continue;
            // One namespace, both spellings, memoised — so a child sees the
            // root's rows AND its siblings', and a 50-node subtree does not
            // issue 100 queries (AC6). A child in another (type, locale) gets
            // its own set, which is the namespace the unique index is on.
            const childNames = await namesFor(childEntry.contentTypeId, childEntry.locale);
            const childTitle = `${childEntry.title} (copy)`;
            const childSlug = nextCopySlug(childEntry.slug, childNames.slugs, slugStandard);
            childNames.slugs.add(childSlug);
            const childUrlKey = buildUrlKey(childTitle, { existing: childNames.urlKeys });
            childNames.urlKeys.push(childUrlKey);

            const childCopy = await copyOne(tx, {
              source: childEntry,
              type: childType,
              scope,
              title: childTitle,
              slug: childSlug,
              urlEncode: childUrlKey,
              locale: childEntry.locale,
              actorId,
              remap: localRemap,
            });
            localRemap.set(node.entryId, childCopy.id);
            written.push(childCopy.id);
            queue.push(...node.children);
          }
          for (const [from, to] of localRemap) remap.set(from, to);
        }

        // The second pass (T45.1b AC4). A reference to a target copied LATER in
        // the same operation could not resolve while it was being written, so
        // every copy is swept once the whole set exists.
        for (const id of written) {
          const row = await tx.entry.findUnique({ where: { id } });
          const type = row ? await getType(row.contentTypeId) : null;
          if (!row || !type) continue;
          const next = remapReferences(resolveFields(type), asRecord(row.data), remap);
          if (next) {
            await tx.entry.update({ where: { id }, data: { data: next as Prisma.InputJsonValue } });
          }
        }
      },
      // A subtree copy is many small writes; the default five seconds is a
      // timeout on the SIZE of the tree rather than on anything going wrong.
      { timeout: 30_000 },
    );
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError({ messageKey: "entry.duplicate_name_taken_concurrently" });
    }
    throw error;
  }

  for (const id of written) {
    await reconcileMirrors(id);
    const row = await findEntryById(id, { viewer: SYSTEM_VIEWER });
    if (row) await snapshotEntry(row, "SAVE", actorId);
    await bustContentPagesForEntry(id);
  }

  if (input.audit !== false) {
    await recordAudit({
      actorId,
      action: AuditAction.EntryDuplicated,
      targetType: "entry",
      targetId: sourceId,
      metadata: {
        copies: roots,
        descendants: written.length - roots.length,
        scope: { ...scope },
      },
    });
  }

  return {
    entries: await Promise.all(roots.map((id) => getEntryForAdmin(id, access))),
    children: {
      rule: scope.children ? "carried" : "excluded",
      copied: scope.children ? countDescendants(plan) * roots.length : 0,
      depth: subtreeDepth(plan),
    },
    scope,
  };
}

export { DEFAULT_COPY_SCOPE };
