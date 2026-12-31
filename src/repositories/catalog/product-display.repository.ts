import { prisma } from "../../database/prisma.js";
import { Prisma } from "../../generated/prisma/client.js";
import type { PicturedAsset } from "../../models/media/media-view.js";
import { PUBLIC_VIEWER, sqlFor } from "../../services/authz/visibility.js";

/** What a list of products shows of one, beside its price: what its picture and its address are made of. */
export interface ProductDisplayRow {
  id: string;
  translationGroupId: string;
  locale: string;
  slug: string;
  seo: Prisma.JsonValue | null;
  path: string;
  contentTypeId: string;
  contentType: { key: string; config: Prisma.JsonValue | null };
  /** The two keys of the product's data a picture is read from. */
  data: Prisma.JsonValue;
  /** The featured image's asset, while it exists. */
  picture: PicturedAsset | null;
}

/** The three rows such an answer is made of, in ONE statement: the cart pays it on every read. */
const display = (where: Prisma.Sql) =>
  prisma.$queryRaw<ProductDisplayRow[]>(Prisma.sql`
  SELECT e.id, e.translation_group_id AS "translationGroupId", e.locale, e.slug, e.seo, e.path,
         e.content_type_id AS "contentTypeId",
         jsonb_build_object('key', ct.key, 'config', ct.config) AS "contentType",
         jsonb_build_object('featured_image', e.data -> 'featured_image',
                            'product_media', e.data -> 'product_media') AS data,
         CASE WHEN a.id IS NOT NULL THEN jsonb_build_object(
           'id', a.id, 'kind', a.kind, 'isPrivate', a.is_private, 'variants', a.variants,
           'originalName', a.original_name, 'title', a.title, 'width', a.width,
           'height', a.height, 'focalX', a.focal_x, 'focalY', a.focal_y) END AS picture
    FROM entries e
    JOIN content_types ct ON ct.id = e.content_type_id
    LEFT JOIN assets a ON a.id = e.data #>> '{featured_image,assetId}'
   WHERE ${where}
   ORDER BY e.created_at ASC, e.id ASC`);

/** These products, by id, whatever state they are in: for lines a cart already holds. */
export function findProductsForDisplay(ids: readonly string[]): Promise<ProductDisplayRow[]> {
  if (ids.length === 0) return Promise.resolve([]);
  return display(Prisma.sql`e.id = ANY(${[...new Set(ids)]}::text[])`);
}

/**
 * The published languages of these translation groups that a reader may open.
 * `readable` is the reader's gate over `e` (`EntryReaderGate.sql("e")`).
 */
export function findReadableProductsForDisplay(
  translationGroupIds: readonly string[],
  readable: Prisma.Sql,
): Promise<ProductDisplayRow[]> {
  if (translationGroupIds.length === 0) return Promise.resolve([]);
  return display(Prisma.sql`e.translation_group_id = ANY(${[...translationGroupIds]}::text[])
     AND e.deleted_at IS NULL AND e.status = 'PUBLISHED' AND e.is_template = false
     AND ${sqlFor(PUBLIC_VIEWER, Prisma.raw('e."visible_to_role_ids"'))}
     AND ${readable}`);
}
