import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import { logger } from "../../lib/logger.js";
import { PUBLIC_VIEWER, whereFor } from "../authz/visibility.js";
import { isVisible } from "../membership/content-gate.js";
import { resolveEntitlements } from "../membership/entitlement.service.js";
import { findSisterInLocale } from "../../repositories/content/entry.repository.js";

/**
 * "People who saved this also saved" (M66 T66.3, #430).
 *
 * ## 🔒 The support floor is a PRIVACY control, and it is a constant
 *
 * A pair is related only when at least `RELATED_SUPPORT_FLOOR` **distinct
 * users** have saved both. Below that it does not exist as far as any reader is
 * concerned: not shown weaker, not shown with a caveat — **absent**.
 *
 * 🔴 **It is not a setting, and that is deliberate** (D66.2). The reasoning is
 * worth keeping because the first person asked to "make recommendations show up
 * on the demo instance" will reach for this number:
 *
 * A pair supported by one user is not a weak recommendation. It is a **public
 * statement about one identifiable person's list**, printed on the page of
 * something they saved — "whoever saved this also saved that" — and on a small
 * instance the reader often knows exactly who that is. At two or three it is
 * the same statement with slightly more work to invert.
 *
 * Elsewhere in this codebase configurability wins: the costing method is a
 * setting because two real businesses have two genuinely correct answers.
 * **Nothing equivalent is true here. No business wants less privacy as a real
 * requirement.** The only thing anybody actually wants is recommendations on an
 * instance with four users — and made settable, the floor gets lowered for that
 * reason, by somebody who did not know what the number was for.
 *
 * **That real problem has its own right answer**, and it is not this one:
 * IDEA-66.4, content-based related items from shared terms and specs. It works
 * on an empty instance *by construction*, because it looks at no behaviour at
 * all. The two compose — behaviour where there is enough of it, content where
 * there is not.
 *
 * ## 🔴 Only `favourite` feeds this
 *
 * D66.2a. `RELATION_TYPES` holds three verbs and they mean three different
 * things. `watch` is the one that would poison the signal: two people both
 * waiting for a price drop on two expensive items **share no taste — they are
 * both merely waiting**, and a recommender built on that recommends "other
 * things that are expensive". `follow` is closer to taste but weaker, and
 * merging the three by default would be a choice nobody made. Adding one later
 * is one line in the query; unpicking a signal readers have already been shown
 * is not.
 */

/**
 * 🔒 Five distinct users. See the module comment for why this is a constant.
 *
 * The database carries the same floor as a CHECK constraint, so lowering it
 * needs a migration and a conversation rather than an edit here.
 */
export const RELATED_SUPPORT_FLOOR = 5;

/**
 * The most related entries kept per entry.
 *
 * The precomputation is bounded (AC 5) because co-occurrence over a popular
 * entry produces a long tail of pairs that share one or two readers each and
 * nobody will ever scroll to. Storing them would make the table grow with the
 * square of the catalogue for rows no reader sees.
 */
export const MAX_RELATED_PER_ENTRY = 20;

/** The relation verb the signal is built from. See the module comment. */
const SIGNAL_RELATION = "favourite";

/**
 * Recompute every entry's related list.
 *
 * 🔴 **The whole table is replaced inside one transaction** (AC 9). A run that
 * fails part-way must leave the previous results in place: emptying the table
 * and refilling it would mean every reader between the two statements sees a
 * site with no recommendations at all, and a run that dies in the middle would
 * leave it that way until the next schedule.
 *
 * The pairing is generated with a self-join on `user_relations` and
 * `a.target_id < b.target_id`, so each unordered pair is produced once and then
 * written in both directions — "related" is symmetric, and computing it twice
 * would double the work to get the same answer.
 */
export async function recomputeRelatedEntries(): Promise<number> {
  const pairs = await prisma.$queryRaw<{ entryId: string; relatedId: string; support: number }[]>(
    Prisma.sql`
      WITH pairs AS (
        SELECT
          a.target_id AS left_id,
          b.target_id AS right_id,
          COUNT(DISTINCT a.user_id)::int AS support
        FROM user_relations a
        JOIN user_relations b
          ON b.user_id = a.user_id
         AND b.target_type = a.target_type
         AND b.type = a.type
         -- Each unordered pair once. Without this the same two entries appear
         -- twice with identical support, and the floor would be applied to
         -- each half as if they were separate findings.
         AND a.target_id < b.target_id
        WHERE a.target_type = 'entry'
          AND a.type = ${SIGNAL_RELATION}
        GROUP BY a.target_id, b.target_id
        HAVING COUNT(DISTINCT a.user_id) >= ${RELATED_SUPPORT_FLOOR}
      ),
      -- Both directions, from one computed pair.
      directed AS (
        SELECT left_id AS entry_id, right_id AS related_id, support FROM pairs
        UNION ALL
        SELECT right_id AS entry_id, left_id AS related_id, support FROM pairs
      ),
      ranked AS (
        SELECT
          entry_id, related_id, support,
          ROW_NUMBER() OVER (PARTITION BY entry_id ORDER BY support DESC, related_id) AS rank
        FROM directed
      )
      SELECT entry_id AS "entryId", related_id AS "relatedId", support
      FROM ranked
      WHERE rank <= ${MAX_RELATED_PER_ENTRY}
    `,
  );

  await prisma.$transaction(async (tx) => {
    await tx.entryRelatedEntry.deleteMany({});
    if (pairs.length > 0) {
      await tx.entryRelatedEntry.createMany({ data: pairs });
    }
  });

  logger.info({ pairs: pairs.length }, "recomputed related entries");
  return pairs.length;
}

export interface RelatedEntry {
  id: string;
  title: string;
  slug: string;
  urlEncode: string;
  locale: string;
  typeKey: string;
}

/**
 * What to show beside this entry, for THIS reader.
 *
 * 🔒 The stored rows are precomputed from everybody's behaviour; what a given
 * reader may SEE is decided here, at read time (AC 6). An entry that was
 * published when the run happened and has since been unpublished — or that is
 * gated behind an entitlement this reader lacks — never appears because
 * somebody once favourited it.
 *
 * An entry with no qualifying pairs returns an **empty list** (AC 7). Not a
 * 404, and deliberately not a fallback to "popular": a silent substitution
 * makes the feature's own coverage unmeasurable, and it means an editor
 * checking whether recommendations work is shown something that looks like they
 * do.
 */
export async function relatedEntriesFor(
  entryId: string,
  userId: string | null,
  limit = MAX_RELATED_PER_ENTRY,
  /**
   * The storefront's organisation, or null for the whole instance (#1106).
   * A pair is computed from what the instance's readers read together, so it
   * crosses shops; a shop recommends only its own entries.
   */
  storefront: string | null = null,
  /**
   * The reader's language (F-391). An entry related in another language is shown as its
   * sister in this one when a published sister exists, and the other-language row is
   * dropped; where there is no sister it stays, in its own language. Unset: as stored.
   */
  locale?: string,
): Promise<RelatedEntry[]> {
  const rows = await prisma.entryRelatedEntry.findMany({
    where: {
      entryId,
      related: {
        status: "PUBLISHED",
        deletedAt: null,
        // 🔒 …and not restricted to a role, which was not asked (#336).
        ...whereFor(PUBLIC_VIEWER),
        ...(storefront ? { organizationId: storefront } : {}),
      },
    },
    orderBy: [{ support: "desc" }, { relatedId: "asc" }],
    take: Math.min(Math.max(limit, 1), MAX_RELATED_PER_ENTRY),
    include: {
      related: {
        include: { contentType: { select: { key: true } } },
      },
    },
  });
  if (rows.length === 0) return [];

  // 🔒 Each row is judged with the entitlements of ITS organisation (F-392): the list can cross
  // shops, and the first row's organisation says nothing of the others'.
  const held = new Map<string, Awaited<ReturnType<typeof resolveEntitlements>>>();
  const entitlementsOf = async (organizationId: string) => {
    if (!held.has(organizationId)) {
      held.set(organizationId, await resolveEntitlements(userId, { organizationId }));
    }
    return held.get(organizationId)!;
  };

  type Related = (typeof rows)[number]["related"];
  const shown: Related[] = [];
  for (const row of rows) {
    if (!isVisible(row.related, await entitlementsOf(row.related.organizationId))) continue;
    shown.push(row.related);
  }

  let chosen = shown;
  if (locale) {
    const elsewhere = shown.filter((entry) => entry.locale !== locale);
    const sisters: Related[] = [];
    for (const entry of elsewhere) {
      const sister = await findSisterInLocale(entry.translationGroupId, locale, {
        publishedOnly: true,
      });
      if (sister && (!storefront || sister.organizationId === storefront)) {
        // A sister has its group's content type, which the entry it stands in for names.
        sisters.push({ ...sister, contentType: entry.contentType });
      }
    }
    const sisterOf = new Map<string, Related>();
    for (const sister of sisters) {
      if (isVisible(sister, await entitlementsOf(sister.organizationId))) {
        sisterOf.set(sister.translationGroupId, sister);
      }
    }
    const seen = new Set<string>();
    chosen = [];
    for (const entry of shown) {
      const pick =
        entry.locale === locale ? entry : (sisterOf.get(entry.translationGroupId) ?? entry);
      if (seen.has(pick.id)) continue;
      seen.add(pick.id);
      chosen.push(pick);
    }
  }

  return chosen.map((entry) => ({
    id: entry.id,
    title: entry.title,
    slug: entry.slug,
    urlEncode: entry.urlEncode,
    locale: entry.locale,
    typeKey: entry.contentType.key,
  }));
}
