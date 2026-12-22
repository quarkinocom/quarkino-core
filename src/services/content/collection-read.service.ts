import { prisma } from "../../database/prisma.js";
import { NotFoundError } from "../../utils/app-error.js";
import { resolvePublicActors, type ActorRef } from "../actor/actor.js";
import { entitlementSql } from "../membership/content-gate.js";
import { resolveEntitlements } from "../membership/entitlement.service.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import { whereForOrg } from "../authz/scope.js";
import { Prisma } from "../../generated/prisma/client.js";
import {
  findCollectionByKey,
  type CollectionWithCount,
} from "../../repositories/content/collection.repository.js";
import {
  listVisibleCollectionMembers,
  type MemberVisibility,
  type VisibleMemberRow,
} from "../../repositories/content/collection-read.repository.js";
import { findAssetsByIdsForOrg } from "../../repositories/media/asset.repository.js";
import { withPosters } from "../media/posters.js";
import { toAssetDto, type AssetDto } from "../../models/media/media-view.js";
import { declaredCanonicalPathOf } from "../seo/canonical-url.js";
import { validateSeo } from "./seo/seo-validation.js";
import type { CollectionMemberType } from "../../models/content/collection.schemas.js";

/**
 * The public read of a curated collection (M52 T52.6, #553 AC 7).
 *
 * ## What this surface refuses to answer
 *
 * "How many things are in here that you cannot see." A filter that removes the
 * members but leaves the shape of the answer describing them has not refused
 * it — the total, the page count and a gap in the rendered order each state the
 * number in a different way. So the visibility filter runs inside the query,
 * the total is computed over the same filtered set, and the order the caller
 * sees is a 1-based ordinal over the visible members rather than the stored
 * `position`.
 *
 * ## What the projection deliberately omits, and why
 *
 * - **The stored `position`.** It is the gap. Two members rendered at 1 and 2
 *   say nothing; the same two at 3 and 7 say four members were removed from
 *   view between them.
 * - **The `CollectionItem` id.** It is the handle the admin reorder addresses a
 *   member by and has no meaning on a storefront. A public id is a public
 *   surface for as long as anybody uses it.
 * - **`createdAt`.** When an editor added something to a rail is editorial
 *   process, not content.
 * - **Anything about a member the reader cannot see.** Not its type, not its
 *   existence, not a placeholder in its place.
 * - **For a user member, anything beyond {@link ActorRef}.** The projection
 *   delegates to `resolvePublicActors`, which is the one public representation
 *   of a person in this codebase, so the fields are not chosen here and cannot
 *   drift from what a public profile already exposes. `personal-data.ts`
 *   classifies `CollectionItem` as holding personal data linked by `userId`;
 *   that link is the datum, and this is the only shape it is rendered in.
 *
 * ## The locale a member renders in (T52.7, D52.1)
 *
 * A `CollectionItem` stores ONE entry — the anchor — and the read resolves it
 * to the sister for the requested locale. The alternative D52.1 rejected was
 * storing a `translationGroupId` with no foreign key: it renders the same, and
 * it gives up the database's referential integrity for the whole rail, so a
 * group whose last entry is deleted leaves a member pointing at nothing with
 * no constraint to say so. (`ProductUnit` argues the opposite for its own case
 * and was decided separately; a reader meeting both should know that.)
 *
 * **The declared fallback: no sister in the requested locale OMITS the
 * member.** The three candidates were the anchor, the instance default locale,
 * and omitting; the deciding argument is that the storefront already answers
 * this question everywhere else. `GET /content/page/:url?locale=de` on an entry
 * with no German sister is a **404**, not the English original — so a rail that
 * rendered the anchor would be the single place in this codebase that shows a
 * reader content in a language they did not ask for. The default locale is the
 * anchor by another name in almost every case that differs.
 *
 * 🔴 **The cost, stated rather than discovered.** An editor's rail is shorter in
 * an untranslated locale and nothing tells them so. The admin surface's
 * `visible` mark (T52.6 AC 9) is where that belongs, and it currently answers
 * for the anchor's locale only — a per-locale badge needs a locale picker
 * beside it, which is a panel decision rather than this one.
 *
 * A sister that EXISTS but is not published is the same answer by a different
 * route: the lateral finds it, the publication check then fails, and the member
 * is absent from that locale's rail rather than falling back to the original.
 *
 * ## Not a 403, and not a 404
 *
 * A collection whose members are all invisible reads as an empty collection,
 * indistinguishable from one that is genuinely empty (AC 4), and an empty
 * collection is an empty ordered set rather than a 404 (AC 5, #553 AC 10). A
 * missing collection is still a 404 — the key is an operator's handle, not a
 * secret.
 */

/** One member of a collection, as a public caller sees it. */
export interface PublicCollectionItem {
  /** Place in the visible order, 1-based and contiguous across pages. */
  ordinal: number;
  memberType: CollectionMemberType;
  entry?: {
    id: string;
    title: string;
    slug: string;
    locale: string;
    /** The content type's key, so a client can ask for the entry or route by type (F-432). */
    typeKey: string;
    /** Where the entry lives on the site: its declared canonical path, else `/{slug}`. */
    path: string;
    /** The entry's own picture (its social image), or null when it has none. */
    image: AssetDto | null;
  };
  term?: { id: string; name: string; slug: string; taxonomyKey: string };
  user?: ActorRef;
}

/**
 * `purpose` is the editor's note and is NOT here (F-433): it is written for the
 * people who curate the shelf and was published to everybody.
 */
export interface PublicCollection {
  key: string;
  title: string;
}

export interface PublicCollectionRead {
  collection: PublicCollection;
  items: PublicCollectionItem[];
  total: number;
}

/**
 * The gate this reader is subject to.
 *
 * A tokenless caller holds nothing and `resolveEntitlements` answers that
 * without a query, which matters because the storefront's commonest reader is
 * anonymous.
 */
export async function visibilityFor(
  collection: { organizationId: string },
  userId: string | null,
  locale: string | null,
): Promise<MemberVisibility> {
  const entitlements = await resolveEntitlements(userId, {
    // 🔒 Always narrowed to the collection's organisation: a membership bought
    // from another tenant must not unlock this one's gated entries.
    organizationId: collection.organizationId,
  });
  return {
    organizationId: collection.organizationId,
    entitlement: entitlementSql(entitlements, Prisma.raw(`ren."requires_entitlement"`)),
    locale,
  };
}

/**
 * The gate a VISITOR is subject to — what the admin surface marks against.
 *
 * Separate from {@link visibilityFor} only in that it resolves nothing: a
 * signed-in editor's own entitlements are not what makes a member visible on
 * the storefront, and marking against them would badge a rail differently for
 * two editors looking at the same thing.
 */
export function visitorVisibility(collection: { organizationId: string }): MemberVisibility {
  return {
    organizationId: collection.organizationId,
    entitlement: entitlementSql(
      { keys: new Set(), graceBoundary: null, inGrace: false },
      Prisma.raw(`ren."requires_entitlement"`),
    ),
    // No locale preference, so the anchor renders: the badge answers "can a
    // visitor see this member at all", and a per-locale answer would need a
    // locale picker beside it to mean anything.
    locale: null,
  };
}

/** Hydrate a page of member rows into their public shapes, one query per type. */
async function hydrate(
  rows: readonly VisibleMemberRow[],
  organizationId: string,
  baseUrl: string,
): Promise<PublicCollectionItem[]> {
  const entryIds = rows.map((r) => r.entryId).filter((id): id is string => id !== null);
  const termIds = rows.map((r) => r.termId).filter((id): id is string => id !== null);
  const userIds = rows.map((r) => r.userId).filter((id): id is string => id !== null);

  // Three queries for a page of any size, never one per row (#531). Each is
  // skipped entirely when the page holds none of that type.
  const [entries, terms, actors] = await Promise.all([
    entryIds.length === 0
      ? []
      : prisma.entry.findMany({
          // Narrowed again, even though the ids came from a query that already
          // narrowed: this is a second read of an organisation-scoped model and
          // "the ids are safe because of where they came from" is an argument
          // that survives exactly until somebody changes where they come from.
          where: { id: { in: entryIds }, ...whereForOrg("own_org", organizationId) },
          select: {
            id: true,
            title: true,
            slug: true,
            locale: true,
            seo: true,
            contentType: { select: { key: true } },
          },
        }),
    termIds.length === 0
      ? []
      : prisma.term.findMany({
          where: { id: { in: termIds } },
          select: { id: true, name: true, slug: true, taxonomy: { select: { key: true } } },
        }),
    userIds.length === 0 ? new Map<string, ActorRef>() : resolvePublicActors(userIds),
  ]);

  const imageIds = [
    ...new Set(
      entries
        .map((e) => validateSeo(e.seo).value?.ogImage)
        .filter((id): id is string => typeof id === "string" && id !== ""),
    ),
  ];
  const images = new Map(
    (await withPosters(await findAssetsByIdsForOrg(imageIds, organizationId))).map((asset) => [
      asset.id,
      toAssetDto(asset, baseUrl),
    ]),
  );
  const entryById = new Map(
    entries.map((e) => {
      const imageId = validateSeo(e.seo).value?.ogImage;
      return [
        e.id,
        {
          id: e.id,
          title: e.title,
          slug: e.slug,
          locale: e.locale,
          typeKey: e.contentType.key,
          path: declaredCanonicalPathOf(e),
          image: (imageId ? images.get(imageId) : undefined) ?? null,
        },
      ] as const;
    }),
  );
  const termById = new Map(terms.map((t) => [t.id, t]));

  const items: PublicCollectionItem[] = [];
  for (const row of rows) {
    if (row.entryId) {
      const entry = entryById.get(row.entryId);
      // The visibility query already proved the row exists and is readable, so
      // a miss here is a row deleted between the two statements. Skipped rather
      // than rendered empty — a member the reader cannot see is absent, and
      // that is the same answer whichever way it became unreadable.
      if (entry) items.push({ ordinal: row.ordinal, memberType: "entry", entry });
      continue;
    }
    if (row.termId) {
      const term = termById.get(row.termId);
      if (term) {
        items.push({
          ordinal: row.ordinal,
          memberType: "term",
          term: { id: term.id, name: term.name, slug: term.slug, taxonomyKey: term.taxonomy.key },
        });
      }
      continue;
    }
    if (row.userId) {
      const actor = actors.get(row.userId);
      if (actor) items.push({ ordinal: row.ordinal, memberType: "user", user: actor });
    }
  }
  return items;
}

/**
 * Read a collection by its handle, as the public sees it.
 *
 * The organisation is the instance's root, which is what a tokenless request
 * means everywhere else in this codebase — entries, orders and pages all
 * default to it. `key` is unique per organisation, so the pair is the lookup.
 */
export async function readPublicCollection(
  key: string,
  page: { skip: number; pageSize: number },
  userId: string | null = null,
  locale: string | null = null,
  /**
   * The storefront's organisation (#1106). A key is unique per organisation, so
   * a shop reads its own rail by it; with no storefront, the root's, as before.
   */
  storefront: string | null = null,
  /** The origin asset URLs are made absolute against (F-432). */
  baseUrl = "",
): Promise<PublicCollectionRead> {
  const collection = await findCollectionByKey(key, {
    organizationId: storefront ?? ROOT_ORGANIZATION_ID,
    orgScope: "own_org",
  });
  if (!collection) {
    throw new NotFoundError({ messageKey: "collection.not_found" });
  }

  const gate = await visibilityFor(collection, userId, locale);
  const { rows, total } = await listVisibleCollectionMembers(collection.id, gate, page);

  return {
    collection: toPublicCollection(collection),
    items: await hydrate(rows, collection.organizationId, baseUrl),
    total,
  };
}

function toPublicCollection(collection: CollectionWithCount): PublicCollection {
  // `itemCount` is NOT carried over from the admin shape: it counts every
  // member, which is precisely the number this surface must not disclose. The
  // caller's count is the `total` beside the page, over the visible set.
  return { key: collection.key, title: collection.title };
}
