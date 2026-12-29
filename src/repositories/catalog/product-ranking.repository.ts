import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";

/**
 * Works out what the `best_selling` and `popular` sorts read, for every product
 * (#65), and writes the rows whose figures moved. Returns how many did.
 *
 * All three figures are the translation group's, within its organisation: a
 * product sold on its Persian page is the same product on its English one.
 *
 * - **Units**: the lines of orders paid since `since`, less the units a claim
 *   accepted back. The same cohort as the best-sellers report
 *   (`loadBestSellers`): a return is taken from the sale it undoes, whenever it
 *   comes. An order cancelled or refunded whole sold nothing, a claim or not. A
 *   refund of part of the money that names no unit takes none away.
 * - **Favourites**: people, once each, whose account is active.
 * - **Rating**: the reviews the public average counts (`ratingSummary`), and
 *   none at all where the shop does not show reviews.
 */
export async function refreshProductRankings(
  since: Date,
  /** Whether the product type shows its reviews: hidden stars must not order the shop. */
  withRatings: boolean,
): Promise<number> {
  return prisma.$executeRaw(Prisma.sql`
    WITH product AS (
      SELECT id, translation_group_id AS grp, organization_id AS org
      FROM entries
      WHERE content_type_id = (SELECT id FROM content_types WHERE key = 'product')
    ),
    sold AS (
      SELECT p.grp, p.org,
             SUM(GREATEST(ol.quantity - COALESCE(ret.qty, 0), 0))::int AS units
      FROM orders o
      JOIN order_lines ol ON ol.order_id = o.id
      JOIN product p ON p.id = ol.product_entry_id
      LEFT JOIN (
        SELECT order_line_id, SUM(accepted_qty) AS qty
        FROM claim_items
        WHERE outcome = 'ACCEPTED'
        GROUP BY order_line_id
      ) ret ON ret.order_line_id = ol.id
      WHERE o.paid_at >= ${since}
        AND o.cancelled_at IS NULL
        AND o.payment_status <> 'REFUNDED'
        AND NOT (o.total_cents > 0 AND o.refunded_cents >= o.total_cents)
      GROUP BY p.grp, p.org
    ),
    kept AS (
      SELECT p.grp, p.org, COUNT(DISTINCT r.user_id)::int AS people
      FROM user_relations r
      JOIN product p ON p.id = r.target_id
      JOIN users u ON u.id = r.user_id AND u.status = 'ACTIVE' AND u.deleted_at IS NULL
      WHERE r.type = 'favourite' AND r.target_type = 'entry'
      GROUP BY p.grp, p.org
    ),
    rated AS (
      SELECT p.grp, p.org, ROUND(AVG(post.rating) * 100)::int AS hundredths
      FROM ugc_posts post
      JOIN product p ON p.id = post.entry_id
      LEFT JOIN users u ON u.id = post.user_id
      WHERE ${withRatings}
        AND post.kind = 'REVIEW' AND post.rating IS NOT NULL
        AND post.status = 'APPROVED' AND NOT post.is_private AND post.deleted_at IS NULL
        AND (post.user_id IS NULL OR (u.status = 'ACTIVE' AND u.deleted_at IS NULL))
      GROUP BY p.grp, p.org
    )
    UPDATE entries e
    SET units_sold = now.units, favourite_count = now.people, rating_hundredths = now.hundredths
    FROM (
      SELECT p.id, COALESCE(s.units, 0) AS units, COALESCE(k.people, 0) AS people, r.hundredths
      FROM product p
      LEFT JOIN sold s ON s.grp = p.grp AND s.org = p.org
      LEFT JOIN kept k ON k.grp = p.grp AND k.org = p.org
      LEFT JOIN rated r ON r.grp = p.grp AND r.org = p.org
    ) now
    WHERE now.id = e.id
      AND (e.units_sold, e.favourite_count, e.rating_hundredths)
        IS DISTINCT FROM (now.units, now.people, now.hundredths)
  `);
}
