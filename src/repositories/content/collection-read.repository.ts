import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { PUBLIC_VIEWER, sqlFor } from "../../services/authz/visibility.js";

/**
 * Reading the members of a curated collection that a given reader may SEE
 * (M52 T52.6).
 *
 * A separate file from `collection.repository.ts` rather than a section in it,
 * and the reason is not tidiness: the admin surface and the public read are
 * different bundles owned by different lanes (T30.180 `L5`, T30.181 `L1`), and
 * the bundle map refuses one file claimed by two lanes because they then cannot
 * run concurrently. The split follows the ownership.
 */

/**
 * What decides whether a member is visible to the reader asking.
 *
 * Passed in rather than resolved here: the repository must not know how a
 * reader's entitlements are obtained, and a caller that has to supply the gate
 * cannot forget that one exists. Both fields narrow only — neither can widen
 * the set — which is what makes it safe to AND them in unconditionally.
 */
export interface MemberVisibility {
  /**
   * The collection's own organisation.
   *
   * An entry belonging to a different tenant is not a member the public sees,
   * even though T52.4 already refuses to add one. Restated here because this
   * query is built from scratch and inherits nothing from the write path's
   * checks — the same reason `search.repository.ts` restates the visibility
   * rule rather than trusting the read path to have applied it.
   */
  organizationId: string;
  /** The reader's entitlement narrowing (M48 T48.2b), for entry members. */
  entitlement: Prisma.Sql;
  /**
   * The locale to render entry members in, or `null` for "whatever was
   * curated" (M52 T52.7).
   *
   * The item stores ONE entry as its anchor (D52.1) and the read resolves it to
   * the sister for this locale. `null` is what the admin marking passes: the
   * badge asks whether a visitor can see the member at all, and a per-locale
   * badge would need a locale picker the panel does not have.
   */
  locale: string | null;
}

/**
 * The `FROM … WHERE …` every visible-member query shares — the page, the total
 * and the admin's hidden-marking all use this one text.
 *
 * ## Why one fragment and not three predicates
 *
 * #531: a total computed over a different `where` than the page is the defect
 * that produces "3 results" above two rows. Here it would be worse than a
 * miscount — the total is the answer to "how many things are in here that you
 * cannot see", which is the question T52.6 exists to refuse. Sharing the text
 * makes the two impossible to disagree.
 *
 * ## The three member rules are COMPOSED, not restated
 *
 * An entry is visible on the terms `entry.repository.ts` already sets —
 * not deleted, `PUBLISHED`, unrestricted by `sqlFor`, and past the entitlement
 * gate. A term is visible when it is active AND its taxonomy is, which is the
 * pair `taxonomy-read.service.ts` and `search.repository.ts` both apply. A user
 * is visible when their profile is `isPublic AND APPROVED`, the pair
 * `findPublicProfileByHandle` and `resolvePublicActors` gate on.
 *
 * A member whose profile is not both is OMITTED, not rendered anonymously.
 * `resolvePublicActors` falls back to "Member" because a name is needed beside
 * content the person already published; here, appearing in a curated rail IS
 * the disclosure, so the fallback would publish the fact of membership for
 * somebody whose `isPublic` is false.
 *
 * ## The locale resolution is part of the FILTER, not applied after it
 *
 * The `LATERAL` picks the sister for the requested locale, and every entry
 * predicate below is applied to `ren` — the row that will actually be rendered
 * — rather than to `e`, the row that was stored. Doing it the other way round
 * is not a smaller version of this: it would gate an English rail on whether
 * the PERSIAN original is published, and it would put the resolution after the
 * page cut, which is the defect AC 8 forbids.
 *
 * **No sister in the requested locale means the member is OMITTED** — see
 * `collection-read.service.ts` for the decision and the two alternatives it
 * rejected. With `locale` null the lateral selects the anchor itself, which is
 * the admin marking's "whatever was curated".
 *
 * `ORDER BY r."id" ASC LIMIT 1` makes the choice total, so two sisters in one
 * locale — which `entry-translation.service.ts` refuses to create — could not
 * make the rendered row depend on the query plan.
 *
 * ## What is deliberately NOT here
 *
 * The early-access window and D48.2's grace boundary. `content-gate.ts` says
 * the list paths apply those to the page they fetched, and on this surface that
 * would put a filter AFTER the page cut — the exact defect AC 8 forbids, and it
 * would also make the total wrong. `search.repository.ts`, the other raw public
 * list, composes `entitlementSql` and nothing else for the same reason.
 */
function visibleMembersFrom(
  collectionId: string,
  gate: MemberVisibility,
  extra: Prisma.Sql = Prisma.empty,
): Prisma.Sql {
  return Prisma.sql`
    FROM "collection_items" ci
    LEFT JOIN "entries" e ON e."id" = ci."entry_id"
    LEFT JOIN LATERAL (
      SELECT r."id", r."locale", r."status", r."organization_id",
             r."visible_to_role_ids", r."data", r."requires_entitlement"
        FROM "entries" r
       WHERE r."translation_group_id" = e."translation_group_id"
         AND r."deleted_at" IS NULL
         AND ${
           gate.locale === null
             ? Prisma.sql`r."id" = e."id"`
             : Prisma.sql`r."locale" = ${gate.locale}`
         }
       ORDER BY r."id" ASC
       LIMIT 1
    ) ren ON true
    ${
      gate.locale === null
        ? Prisma.empty
        : Prisma.sql`LEFT JOIN (
      SELECT e3."translation_group_id" AS "group_id", MIN(ci3."position") AS "position"
        FROM "collection_items" ci3
        JOIN "entries" e3 ON e3."id" = ci3."entry_id" AND e3."deleted_at" IS NULL
       WHERE ci3."collection_id" = ${collectionId}
       GROUP BY e3."translation_group_id"
    ) first_of_piece ON first_of_piece."group_id" = e."translation_group_id"`
    }
    LEFT JOIN "terms" t ON t."id" = ci."term_id"
    LEFT JOIN "taxonomies" tax ON tax."id" = t."taxonomy_id"
    LEFT JOIN "users" u ON u."id" = ci."user_id"
    LEFT JOIN "public_profiles" pp ON pp."user_id" = ci."user_id"
    WHERE ci."collection_id" = ${collectionId}
      AND (
        (
          ci."entry_id" IS NOT NULL
          -- The STORED anchor must be live, as well as the row that renders.
          -- Without this the lateral would find a live sister for a
          -- soft-deleted anchor and the member would stay on the storefront by
          -- accident — which reads exactly like the re-anchor working, and
          -- would leave T52.7 AC 4's test green with nothing behind it.
          AND e."deleted_at" IS NULL
          AND ren."id" IS NOT NULL
          AND ren."status" = 'PUBLISHED'
          AND ren."organization_id" = ${gate.organizationId}
          AND ${sqlFor(PUBLIC_VIEWER, Prisma.raw(`ren."visible_to_role_ids"`))}
          AND ${gate.entitlement}
          ${
            gate.locale === null
              ? Prisma.empty
              : // One piece shows once (F-434): only the member stored first of its
                // sisters renders, since they all resolve to the same row.
                Prisma.sql`AND ci."position" = first_of_piece."position"`
          }
        )
        OR (ci."term_id" IS NOT NULL AND t."is_active" = true AND tax."is_active" = true)
        OR (
          ci."user_id" IS NOT NULL
          AND u."deleted_at" IS NULL
          AND pp."is_public" = true
          AND pp."profile_status" = 'APPROVED'
        )
      )
      ${extra}`;
}

/** One visible member, as the public read returns it before hydration. */
export interface VisibleMemberRow {
  id: string;
  entryId: string | null;
  termId: string | null;
  userId: string | null;
  /**
   * The member's place in the VISIBLE order, 1-based and contiguous across
   * pages (#553 AC 7, T52.6 AC 3).
   *
   * "No gap in the rendered order" and "filter before the page cut" read as two
   * requirements and are ONE. Measured, not assumed: an implementation that
   * cuts the page first and filters afterwards numbers the members the reader
   * cannot see, so the ordinals come back `[2, 4]` — the stored position
   * leaking straight back in through `ROW_NUMBER()`. Either test catches the
   * other's defect, and splitting them apart later would weaken both.
   *
   * `ROW_NUMBER()` rather than the stored `position`, and it is a window
   * function so Postgres computes it over the whole filtered set BEFORE
   * `LIMIT`/`OFFSET` — page 2 therefore begins at `pageSize + 1` rather than
   * restarting at 1. The stored position is never exposed: a gap in it is a
   * count of what the reader was not allowed to see.
   */
  ordinal: number;
}

/**
 * A page of the members this reader may see, with the total over the same set.
 *
 * 🔒 The filter is in the QUERY, ahead of `LIMIT`/`OFFSET`. Fetching a page and
 * filtering it afterwards is what an ORM makes easy and it produces short
 * pages, repeated rows and skipped rows at every page boundary — T52.6 AC 8 is
 * that defect and it has its own test.
 */
export async function listVisibleCollectionMembers(
  collectionId: string,
  gate: MemberVisibility,
  page: { skip: number; pageSize: number },
): Promise<{ rows: VisibleMemberRow[]; total: number }> {
  const from = visibleMembersFrom(collectionId, gate);
  // `position` is unique within a collection, so it is already a total order.
  // `id` is appended anyway: the tiebreaker AC 8 asks for costs nothing, and it
  // keeps the order total even if a later migration relaxes that uniqueness.
  const order = Prisma.sql`ORDER BY ci."position" ASC, ci."id" ASC`;

  const [rows, totals] = await Promise.all([
    prisma.$queryRaw<VisibleMemberRow[]>(Prisma.sql`
      SELECT ci."id",
             ren."id" AS "entryId",
             ci."term_id"  AS "termId",
             ci."user_id"  AS "userId",
             (ROW_NUMBER() OVER (${order}))::int AS "ordinal"
      ${from}
      ${order}
      LIMIT ${page.pageSize} OFFSET ${page.skip}`),
    prisma.$queryRaw<{ total: number }[]>(Prisma.sql`
      SELECT COUNT(*)::int AS "total" ${from}`),
  ]);

  return { rows, total: totals[0]?.total ?? 0 };
}

/**
 * Which of these items the public can see — the admin surface's marking (AC 9).
 *
 * The editor has to see what they curated, including the members nobody else
 * can, so the admin list returns everything and flags the rest. The flag is
 * computed with the SAME fragment the public read pages by, against a reader
 * holding nothing: "hidden" on this surface means hidden from a visitor, and
 * deriving it from a second predicate is how the badge and the storefront come
 * to disagree.
 */
export async function visibleMemberIds(
  collectionId: string,
  itemIds: readonly string[],
  gate: MemberVisibility,
): Promise<Set<string>> {
  if (itemIds.length === 0) return new Set();
  const from = visibleMembersFrom(
    collectionId,
    gate,
    Prisma.sql`AND ci."id" IN (${Prisma.join([...itemIds])})`,
  );
  const rows = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT ci."id" ${from}`);
  return new Set(rows.map((row) => row.id));
}
