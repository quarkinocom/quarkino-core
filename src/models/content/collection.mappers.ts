import type { CollectionItem } from "../../generated/prisma/client.js";
import type { CollectionWithCount } from "../../repositories/content/collection.repository.js";
import type { CollectionMemberType } from "./collection.schemas.js";

/**
 * Which of the three typed columns this row actually carries.
 *
 * Read from the row rather than stored beside it: a `memberType` column would
 * be a second source of truth that the check constraint cannot police, and the
 * one thing the constraint guarantees is that exactly one of the three is set.
 */
export function memberOf(item: CollectionItem): { type: CollectionMemberType; id: string } {
  if (item.entryId) return { type: "entry", id: item.entryId };
  if (item.termId) return { type: "term", id: item.termId };
  if (item.userId) return { type: "user", id: item.userId };
  // Unreachable while `collection_items_exactly_one_member` stands. Thrown
  // rather than defaulted, because a row with no member is corruption and a
  // fallback would render it as a member the caller cannot identify.
  throw new Error(`collection item ${item.id} carries no member reference`);
}

/**
 * One member, as the ADMIN member list returns it (M52 T52.4, T52.6 AC 9).
 *
 * `visible` is what a visitor would see, not what this editor can: the whole
 * point of the mark is that the editor sees what they curated INCLUDING the
 * members nobody else can, and a flag derived from the reader would badge the
 * same rail differently for two operators. `position` is the stored one, which
 * is right here and wrong on the public read — see `collection-read.service.ts`
 * for why that surface exposes an ordinal instead.
 */
export function toCollectionItemDTO(item: CollectionItem, visible: boolean, name: string | null) {
  const member = memberOf(item);
  return {
    id: item.id,
    position: item.position,
    memberType: member.type,
    memberId: member.id,
    name,
    visible,
    createdAt: item.createdAt.toISOString(),
  };
}

/** The admin wire shape of a collection (M52 T52.3). */
export function toCollectionDTO(collection: CollectionWithCount) {
  return {
    id: collection.id,
    key: collection.key,
    title: collection.title,
    purpose: collection.purpose,
    itemCount: collection._count.items,
    // The reorder's optimistic version claim (D52.3). It is `updatedAt`, and
    // it is named `version` on the wire so a client treats it as an opaque
    // token to send back rather than as a timestamp to reason about.
    version: collection.updatedAt.toISOString(),
    createdAt: collection.createdAt.toISOString(),
    updatedAt: collection.updatedAt.toISOString(),
  };
}
