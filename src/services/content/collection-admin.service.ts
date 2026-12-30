import {
  appendCollectionItem,
  collectionHoldsMember,
  collectionKeyTaken,
  findCollectionItem,
  isPositionCollision,
  listCollectionItems,
  removeCollectionItem,
  reorderCollectionItems,
  CollectionArrangementInvalid,
  CollectionVersionConflict,
  createCollection,
  deleteCollection,
  findCollectionById,
  listCollections,
  updateCollectionScalars,
  type CollectionScope,
  type MemberRef,
  type CollectionWithCount,
} from "../../repositories/content/collection.repository.js";
import { visibleMemberIds } from "../../repositories/content/collection-read.repository.js";
import { visitorVisibility } from "./collection-read.service.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../../utils/app-error.js";
import { findEntryInOrganization } from "../../repositories/content/entry.repository.js";
import type { Viewer } from "../authz/visibility.js";
import { findTermWithTaxonomyActivity } from "../../repositories/taxonomy/taxonomy.repository.js";
import { findUserById } from "../../repositories/user/user.repository.js";
import type { CollectionMemberType } from "../../models/content/collection.schemas.js";
import type { CollectionItem } from "../../generated/prisma/client.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { isUniqueViolation } from "../../database/unique-violation.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * Administering curated collections (M52 T52.3).
 *
 * ## Why a foreign organisation's collection is NOT FOUND rather than forbidden
 *
 * The existing convention, and it is the reason a key cannot be probed: a 403
 * tells the caller the row exists, which for a collection means learning that
 * another tenant has a rail called `black-friday` before it runs. Every read
 * here narrows by organisation FIRST and treats the empty result as absence.
 *
 * That is a different rule from the one T52.6 applies to a collection's
 * MEMBERS, and the two must not be collapsed (R52.2). This one is about the
 * collection: it is absent. That one is about the items inside a collection the
 * caller may legitimately read: they are omitted, and the collection reads as
 * empty rather than as forbidden.
 */

export interface CollectionActor extends CollectionScope {
  id: string;
  /**
   * The actor's record visibility (#867).
   *
   * Curating an entry into a rail is a decision about what the PUBLIC sees, and
   * the entry it resolves may be restricted to roles this operator does not
   * hold. Resolving it on the organisation axis alone let an operator put a row
   * they cannot read onto a public surface — and the restriction exists to hide
   * the row from people, so publishing it is the one thing that must not be
   * reachable without seeing it first.
   */
  viewer: Viewer;
}

/** The house shape (`term-admin.service.ts`): a Prisma unique-constraint failure. */
/**
 * One collection, or a 404.
 *
 * Shared by every write below rather than each re-reading: a write that skipped
 * this would be a write with no organisation narrowing, which is the shape #692
 * shipped four times over.
 */
export async function requireCollection(
  id: string,
  scope: CollectionScope,
): Promise<CollectionWithCount> {
  const collection = await findCollectionById(id, scope);
  if (!collection) throw new NotFoundError({ messageKey: "collection.not_found" });
  return collection;
}

export function getCollection(id: string, scope: CollectionScope): Promise<CollectionWithCount> {
  return requireCollection(id, scope);
}

export async function listCollectionsForAdmin(query: ListQueryInput, scope: CollectionScope) {
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  return listCollections(query, scope, dateContext);
}

export async function createCollectionForAdmin(
  actor: CollectionActor,
  body: { key: string; title: string; purpose?: string | null },
): Promise<CollectionWithCount> {
  // Ahead of the constraint rather than behind it, so a duplicate key is a
  // translated refusal naming the problem instead of a 500 from the index.
  if (await collectionKeyTaken(body.key, actor.organizationId)) {
    throw new ConflictError({ messageKey: "collection.key_exists" });
  }
  let collection: CollectionWithCount;
  try {
    collection = await createCollection({ ...body, organizationId: actor.organizationId });
  } catch (error) {
    // Two concurrent creates both pass the check above; the index refuses the
    // second, and the caller gets the same answer either way.
    if (isUniqueViolation(error)) throw new ConflictError({ messageKey: "collection.key_exists" });
    throw error;
  }
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.CollectionCreated,
    targetType: AuditTargetType.Collection,
    targetId: collection.id,
    metadata: { key: collection.key },
    organizationId: actor.organizationId,
  });
  return collection;
}

export async function updateCollectionForAdmin(
  actor: CollectionActor,
  id: string,
  body: { title?: string; purpose?: string | null },
): Promise<CollectionWithCount> {
  const existing = await requireCollection(id, actor);
  const updated = await updateCollectionScalars(existing.id, body);
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.CollectionUpdated,
    targetType: AuditTargetType.Collection,
    targetId: existing.id,
    metadata: { key: existing.key },
    organizationId: actor.organizationId,
  });
  return updated;
}

/**
 * Delete a collection.
 *
 * Its items go with it by foreign key, and the entries, terms and users they
 * pointed at do not: a rail is an arrangement OF things, never an owner of
 * them. The count is recorded so the audit answers "how much curation was
 * discarded" without needing the rows back.
 */
export async function deleteCollectionForAdmin(actor: CollectionActor, id: string): Promise<void> {
  const existing = await requireCollection(id, actor);
  await deleteCollection(existing.id);
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.CollectionDeleted,
    targetType: AuditTargetType.Collection,
    targetId: existing.id,
    metadata: { key: existing.key, items: existing._count.items },
    organizationId: actor.organizationId,
  });
}

// ---------------------------------------------------------------------------
// Membership (M52 T52.4)
// ---------------------------------------------------------------------------

/** The kind of member in the reader's words. */
const memberTerm = (memberType: CollectionMemberType) => ({
  memberType: `collection.member_kind.${memberType}`,
});

/**
 * Resolve the member a caller named, or refuse indistinguishably.
 *
 * ## The three member types are not scoped alike, and that has to be SAID
 *
 * `Entry` is organisation-scoped. `Term` and `User` are declared `global_()` in
 * `scoped-tables.ts` on purpose — a term is "a term in a shared taxonomy" and a
 * user is "a person, not a tenant's record" — so there is no organisation for
 * either of them to cross. T52.4 AC 5 therefore bites on **one** of the three,
 * and the other two are a stated decision rather than a check somebody forgot:
 * refusing a term for belonging to another organisation would be refusing it
 * for a property it does not have.
 *
 * ## Why absent and forbidden are the same sentence
 *
 * An entry in another organisation must be refused **exactly** as a made-up id
 * is, message included. Anything else is a probe: one id at a time, an operator
 * learns what a competitor tenant has published. So every path lands here and
 * every one of them throws the same `collection.member_not_found`.
 *
 * ## One liveness rule, and it is the READ's rule (#1041)
 *
 * The three types had three different answers to "is this thing still a thing",
 * and only the entry's was written down. A soft-deleted, scrubbed user was
 * **accepted** — `User` is `erase: "scrub"`, so the account row survives erasure
 * as a tombstone and `findUserById` keeps returning it, which meant an operator
 * could create a fresh personal-data row about a person whose erasure had
 * already run, and the erasure will not run again. A term in a **retired
 * taxonomy** was accepted too.
 *
 * They are one rule now, and it is deliberately the same predicate the public
 * read pages by (`visibleMembersFrom`): an entry that is not soft-deleted, a
 * term whose own flag and whose taxonomy's flag are both set, a user with no
 * `deletedAt`. Curating a member the storefront is guaranteed never to render
 * is not a feature, and taking the rule from the read is what stops the write
 * and the storefront drifting apart.
 *
 * 🔴 **Not** the whole read predicate. The read also requires an entry to be
 * PUBLISHED and a user's profile to be public and approved, and those are
 * states that change back — refusing to curate a draft would break the ordinary
 * editorial case of building a rail before publishing its contents. Liveness is
 * the half that does not come back, which is why it is the half the write
 * borrows. The visibility badge already tells the editor about the rest.
 *
 * ## Why 422 and not 404
 *
 * `memberId` is a field in the **request body**, and
 * `docs/api-contract-standards.md` §1 says the status is decided by where the
 * reference came from: a value the caller typed is a `422` naming the field
 * they typed, so a panel can draw the error next to the box. It was a 404, which
 * is the answer the collection id in the PATH gets — and getting both wrong the
 * same way made the two indistinguishable to a client that has to tell "no such
 * rail" from "no such member". The anti-probe property above is untouched,
 * because it is about every reason giving the SAME answer, not about which.
 */
async function resolveMember(
  memberType: CollectionMemberType,
  memberId: string,
  scope: CollectionActor,
): Promise<MemberRef> {
  const missing = () =>
    new ValidationError(
      { memberId: "collection.member_not_found" },
      { messageKey: "collection.member_not_found", terms: memberTerm(memberType) },
    );

  if (memberType === "entry") {
    const entry = await findEntryInOrganization(memberId, {
      organizationId: scope.organizationId,
      orgScope: scope.orgScope,
      viewer: scope.viewer,
    });
    if (!entry) throw missing();
    // 🔒 M52 T52.8 AC 10 — a template may NOT be curated into a rail.
    //
    // The default is no, and the reason is that the alternative is AC 1 defeated
    // through a side door: a rail is a public surface, so a template in one
    // would be rendered on a storefront by a path that never asked the
    // status question. It cannot happen today — the public read filters on
    // PUBLISHED and the constraint keeps a template out of that status — but
    // "the row cannot render" is a different claim from "the row cannot be
    // added", and only the second survives a future rail that renders drafts
    // for a preview. Refused as NOT FOUND rather than as a distinct error: it
    // is the same answer a made-up id gets, and an editor browsing entries to
    // add has no business learning which of them are somebody's templates.
    if (entry.isTemplate) throw missing();
    return { entryId: entry.id };
  }
  if (memberType === "term") {
    const term = await findTermWithTaxonomyActivity(memberId);
    // Both flags, because a term in a retired taxonomy is as unrenderable as a
    // retired term — and the read already asks for both.
    if (!term || !term.isActive || !term.taxonomy.isActive) throw missing();
    return { termId: term.id };
  }
  const user = await findUserById(memberId);
  // The tombstone an erasure leaves behind is not a person who can be curated.
  if (!user || user.deletedAt) throw missing();
  return { userId: user.id };
}

export async function listCollectionMembers(
  id: string,
  scope: CollectionScope,
  page: { skip: number; pageSize: number },
): Promise<{ items: CollectionItem[]; total: number; visibleIds: Set<string> }> {
  // The collection first, so a member list of a foreign rail is a 404 about the
  // rail rather than an empty page that says it exists and is empty.
  const collection = await requireCollection(id, scope);
  const { items, total } = await listCollectionItems(collection.id, page);
  // 🔒 T52.6 AC 9. The admin list returns EVERY member — the editor has to see
  // what they curated — and marks the ones a visitor cannot. The mark is
  // computed with the same fragment the public read pages by, against a reader
  // holding nothing, so the badge and the storefront cannot disagree. One extra
  // query, bounded by the page.
  const visibleIds = await visibleMemberIds(
    collection.id,
    items.map((item) => item.id),
    visitorVisibility(collection),
  );
  return { items, total, visibleIds };
}

export async function addCollectionMember(
  actor: CollectionActor,
  id: string,
  body: { memberType: CollectionMemberType; memberId: string },
): Promise<{ item: CollectionItem; visible: boolean }> {
  const collection = await requireCollection(id, actor);
  const member = await resolveMember(body.memberType, body.memberId, actor);

  // Ahead of the index so the editor gets a sentence rather than a 500, and
  // caught behind it too because two concurrent adds both pass this.
  if (await collectionHoldsMember(collection.id, member, collection.organizationId)) {
    throw new ConflictError({
      messageKey: "collection.member_exists",
      terms: memberTerm(body.memberType),
    });
  }

  let item: CollectionItem;
  try {
    item = await appendCollectionItem(collection.id, member);
  } catch (error) {
    if (isUniqueViolation(error) && !isPositionCollision(error)) {
      throw new ConflictError({
        messageKey: "collection.member_exists",
        terms: memberTerm(body.memberType),
      });
    }
    throw error;
  }

  await recordAudit({
    actorId: actor.id,
    action: AuditAction.CollectionMemberAdded,
    targetType: AuditTargetType.Collection,
    targetId: collection.id,
    metadata: { key: collection.key, memberType: body.memberType, memberId: body.memberId },
    organizationId: actor.organizationId,
  });
  // The same mark the list carries (T52.6 AC 9), answered at the moment it is
  // most useful: an editor who has just added an unpublished entry to a rail
  // learns it is not on the storefront now, rather than on the next read.
  const visible = await visibleMemberIds(collection.id, [item.id], visitorVisibility(collection));
  return { item, visible: visible.has(item.id) };
}

export async function removeCollectionMember(
  actor: CollectionActor,
  id: string,
  itemId: string,
): Promise<void> {
  const collection = await requireCollection(id, actor);
  const item = await findCollectionItem(collection.id, itemId);
  if (!item) throw new NotFoundError({ messageKey: "collection.item_not_found" });

  await removeCollectionItem(item);
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.CollectionMemberRemoved,
    targetType: AuditTargetType.Collection,
    targetId: collection.id,
    metadata: { key: collection.key, position: item.position },
    organizationId: actor.organizationId,
  });
}

// ---------------------------------------------------------------------------
// Reorder (M52 T52.5)
// ---------------------------------------------------------------------------

/**
 * Apply a whole arrangement, under an optimistic version claim.
 *
 * The caller sends the `version` it read. If the collection moved since, the
 * loser gets a conflict rather than a half-applied order blended with somebody
 * else's — D52.3, and the same shape M46's composition reorder already has.
 */
export async function reorderCollectionForAdmin(
  actor: CollectionActor,
  id: string,
  body: { version: string; itemIds: readonly string[] },
): Promise<CollectionWithCount> {
  const collection = await requireCollection(id, actor);
  const expected = new Date(body.version);
  if (Number.isNaN(expected.getTime())) {
    throw new BadRequestError({ messageKey: "collection.version_invalid" });
  }

  try {
    await reorderCollectionItems(collection.id, body.itemIds, expected);
  } catch (error) {
    if (error instanceof CollectionVersionConflict) {
      throw new ConflictError({ messageKey: "collection.version_conflict" });
    }
    if (error instanceof CollectionArrangementInvalid) {
      // The three reasons are three different editorial mistakes, so they get
      // three sentences: an item left out, an item named twice, and an item
      // that is not in this collection at all.
      throw new BadRequestError({ messageKey: `collection.arrangement_${error.reason}` });
    }
    throw error;
  }

  await recordAudit({
    actorId: actor.id,
    action: AuditAction.CollectionReordered,
    targetType: AuditTargetType.Collection,
    targetId: collection.id,
    metadata: { key: collection.key, items: body.itemIds.length },
    organizationId: actor.organizationId,
  });
  return requireCollection(id, actor);
}
