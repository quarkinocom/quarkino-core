import { SYSTEM_VIEWER } from "../authz/visibility.js";
import { randomBytes, createHash } from "node:crypto";
import type { Prisma } from "../../generated/prisma/client.js";
import { logger } from "../../lib/logger.js";
import { findEntryById } from "../../repositories/content/entry.repository.js";
import {
  issueOrderGrant,
  revokeOrderGrants,
} from "../../repositories/content/download-grant.repository.js";
import { findContentTypeById } from "../../repositories/content/content-type.repository.js";
import { findOrderById } from "../../repositories/order/order.repository.js";
import { resolveFields } from "../content/entry-mappers.js";
import { resolveSaleRules } from "../commerce/sale-rules/resolve.js";
import { requireLineKind } from "../catalog/product-kind.js";
import { albumItemAssetId } from "../../utils/album-item.js";
import { PRODUCT_TYPE_KEY } from "../catalog/catalog-read.service.js";

/**
 * Download delivery for a purchased file (M29 T29.15) — the hook the owner's
 * next product step hangs on.
 *
 * The GRANT is the deliverable. M18 already had the hard part: a 256-bit token
 * stored only as its SHA-256 hash, an expiry, and an atomic single-use consume.
 * A purchase reuses exactly that machinery, changing only who issued it (an
 * order line, not a lead form) and how many downloads it is worth (the
 * `digital` panel's `download_limit`, not one).
 *
 * ⚠️ Scope: the model, the tax path and this hook are what T29.15 ships. The
 * storefront's file library, licence display and re-send UX are a later
 * milestone — the grants exist and are correct, but nothing renders them yet.
 */

/** One file a digital line entitles its buyer to. */
export interface DigitalDeliverable {
  fieldKey: string;
  itemIndex: number;
  /** The file at that position now, which the grant keeps if the album is reordered (F-186). */
  assetId: string | null;
}

/**
 * The files an entry actually delivers: every item of every ALBUM field it has.
 * An entry marked DIGITAL with no album yields nothing, which is a
 * configuration mistake rather than an error — it is logged and the order
 * proceeds, because refusing to finish a paid order over a missing file helps
 * nobody.
 */
export async function resolveDigitalDeliverables(entryId: string): Promise<DigitalDeliverable[]> {
  const entry = await findEntryById(entryId, { viewer: SYSTEM_VIEWER });
  if (!entry) return [];
  const type = await findContentTypeById(entry.contentTypeId);
  if (!type) return [];

  const data = (entry.data ?? {}) as Record<string, unknown>;
  const deliverables: DigitalDeliverable[] = [];
  for (const field of resolveFields(type)) {
    if (field.type !== "ALBUM") continue;
    const items = data[field.key];
    if (!Array.isArray(items)) continue;
    for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
      deliverables.push({
        fieldKey: field.key,
        itemIndex,
        assetId: albumItemAssetId(items[itemIndex]),
      });
    }
  }
  return deliverables;
}

export interface IssuedGrant extends DigitalDeliverable {
  entryId: string;
  orderLineId: string;
  /** The raw token — returned ONCE, to be emailed. Never stored, never logged. */
  token: string;
  expiresAt: Date;
  maxUses: number;
}

/**
 * Issue every grant this order's digital lines have earned (AC4).
 *
 * Idempotent by construction: the unique index on
 * `(order_line_id, field_key, item_index)` means a retried webhook or a
 * transition run twice re-enters here and produces NO new grants. Only newly
 * created ones come back with a token, because only they have one to deliver —
 * an already-issued grant's token exists solely in the buyer's inbox.
 */
export async function grantDownloadsForOrder(orderId: string): Promise<IssuedGrant[]> {
  const order = await findOrderById(orderId);
  if (!order) return [];

  const { values } = await resolveSaleRules(PRODUCT_TYPE_KEY);
  const maxUses = Math.max(1, Number(values.download_limit ?? 5));
  const windowHours = Math.max(1, Number(values.download_window_hours ?? 720));
  const expiresAt = new Date(Date.now() + windowHours * 60 * 60 * 1000);

  const issued: IssuedGrant[] = [];
  for (const line of order.lines) {
    if (!requireLineKind(line.kind).deliversDownloads) continue;
    if (!line.productEntryId) continue;

    const deliverables = await resolveDigitalDeliverables(line.productEntryId);
    if (deliverables.length === 0) {
      logger.warn(
        { orderId, lineId: line.id, entryId: line.productEntryId },
        "digital order line has no album items to deliver",
      );
      continue;
    }

    for (const deliverable of deliverables) {
      // 256 bits of randomness; only the hash is ever persisted.
      const token = randomBytes(32).toString("base64url");
      const { created } = await issueOrderGrant({
        entryId: line.productEntryId,
        fieldKey: deliverable.fieldKey,
        itemIndex: deliverable.itemIndex,
        assetId: deliverable.assetId,
        email: order.email,
        tokenHash: createHash("sha256").update(token).digest("hex"),
        expiresAt,
        maxUses,
        orderId: order.id,
        orderLineId: line.id,
      });
      if (created) {
        issued.push({
          ...deliverable,
          entryId: line.productEntryId,
          orderLineId: line.id,
          token,
          expiresAt,
          maxUses,
        });
      }
    }
  }
  return issued;
}

/**
 * Revoke everything this order granted (AC5) and record how many died. Called
 * from the workflow when a sale is undone; safe to call for an order that never
 * had a digital line, which simply revokes nothing.
 */
export async function revokeDownloadsForOrder(
  orderId: string,
  reason: string,
  tx?: Prisma.TransactionClient,
  /** Only these lines' grants, for a return of part of the order (#9: F-195). */
  orderLineIds?: readonly string[],
): Promise<number> {
  const revoked = await revokeOrderGrants(orderId, reason, tx, orderLineIds);
  if (revoked > 0) {
    logger.info({ orderId, reason, revoked }, "download grants revoked");
  }
  return revoked;
}
