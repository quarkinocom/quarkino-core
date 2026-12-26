import { prisma } from "../../database/prisma.js";
import type { DownloadGrant, Prisma } from "../../generated/prisma/client.js";
import { isUniqueViolation } from "../../database/unique-violation.js";

/** Persist a new lead download grant (M18). */
export function createDownloadGrant(data: {
  entryId: string;
  fieldKey: string;
  itemIndex: number;
  assetId?: string | null;
  email: string;
  name?: string | null;
  formData?: Prisma.InputJsonValue | null;
  tokenHash: string;
  requestIp?: string | null;
  expiresAt: Date;
}): Promise<DownloadGrant> {
  return prisma.downloadGrant.create({
    data: {
      entryId: data.entryId,
      fieldKey: data.fieldKey,
      itemIndex: data.itemIndex,
      assetId: data.assetId ?? null,
      email: data.email,
      name: data.name ?? null,
      ...(data.formData !== undefined && data.formData !== null ? { formData: data.formData } : {}),
      tokenHash: data.tokenHash,
      requestIp: data.requestIp ?? null,
      expiresAt: data.expiresAt,
    },
  });
}

export function findGrantByTokenHash(tokenHash: string): Promise<DownloadGrant | null> {
  return prisma.downloadGrant.findUnique({ where: { tokenHash } });
}

/**
 * Atomically spend one of a grant's downloads. Returns true only for a caller
 * that finds the grant unrevoked with uses left — a concurrent double-click on
 * a single-use grant still yields exactly one success, because the `usedAt IS
 * NULL` predicate and the increment happen in one statement.
 *
 * `usedAt` is stamped on the download that EXHAUSTS the grant, which is what
 * keeps M18's single-use lead grants (`maxUses` 1) reading exactly as before
 * while a purchased file (M29 T29.15) may be fetched its configured number of
 * times.
 */
export async function consumeGrant(id: string, usedIp: string | null): Promise<boolean> {
  const res = await prisma.$executeRaw`
    UPDATE "download_grants"
       SET "used_count" = "used_count" + 1,
           "used_ip"    = ${usedIp},
           "used_at"    = CASE WHEN "used_count" + 1 >= "max_uses" THEN NOW() ELSE "used_at" END
     WHERE "id" = ${id}
       AND "revoked_at" IS NULL
       AND "used_count" < "max_uses"`;
  return res === 1;
}

/**
 * Issue the grant a PAID order line has earned (M29 T29.15 AC4), or return the
 * one already issued.
 *
 * Idempotency is the unique index on `(order_line_id, field_key, item_index)`
 * rather than a read-then-write: a retried Stripe webhook and a transition run
 * twice both reach this at once, and only the database can settle that. The
 * loser of the race gets the winner's grant back, so the caller cannot tell the
 * difference — but it must NOT re-email the token, which is why the return
 * value says whether the row is new.
 */
export async function issueOrderGrant(data: {
  entryId: string;
  fieldKey: string;
  itemIndex: number;
  assetId?: string | null;
  /** The order's, or null where it has only a phone (#68). */
  email: string | null;
  tokenHash: string;
  expiresAt: Date;
  /** When the purchase's window closes; a link asked for later never passes it (F-134). */
  availableUntil: Date;
  maxUses: number;
  orderId: string;
  orderLineId: string;
}): Promise<{ grant: DownloadGrant; created: boolean }> {
  const existing = await prisma.downloadGrant.findUnique({
    where: {
      orderLineId_fieldKey_itemIndex: {
        orderLineId: data.orderLineId,
        fieldKey: data.fieldKey,
        itemIndex: data.itemIndex,
      },
    },
  });
  if (existing) return { grant: existing, created: false };

  try {
    const grant = await prisma.downloadGrant.create({ data });
    return { grant, created: true };
  } catch (error) {
    // P2002 — someone else won the race between the read and the write.
    if (!isUniqueViolation(error)) throw error;
    const won = await prisma.downloadGrant.findUnique({
      where: {
        orderLineId_fieldKey_itemIndex: {
          orderLineId: data.orderLineId,
          fieldKey: data.fieldKey,
          itemIndex: data.itemIndex,
        },
      },
    });
    if (!won) throw error;
    return { grant: won, created: false };
  }
}

/**
 * Kill every grant an order issued (AC5). Already-revoked grants are left
 * alone so the FIRST reason — the one that actually ended the sale — survives,
 * and the count returned is what the audit entry records.
 */
export async function revokeOrderGrants(
  orderId: string,
  reason: string,
  tx?: Prisma.TransactionClient,
  /** Only the grants these lines delivered (#9: F-195); every one when omitted. */
  orderLineIds?: readonly string[],
): Promise<number> {
  const res = await (tx ?? prisma).downloadGrant.updateMany({
    where: {
      orderId,
      revokedAt: null,
      ...(orderLineIds ? { orderLineId: { in: [...orderLineIds] } } : {}),
    },
    data: { revokedAt: new Date(), revokeReason: reason },
  });
  return res.count;
}

/** How many grants name an entry, in any state (M71 T71.8: an entry with any is not purged). */
export function countGrantsForEntry(entryId: string): Promise<number> {
  return prisma.downloadGrant.count({ where: { entryId } });
}

export function listGrantsForOrder(orderId: string): Promise<DownloadGrant[]> {
  return prisma.downloadGrant.findMany({ where: { orderId }, orderBy: { createdAt: "asc" } });
}

/**
 * Everything the library needs about one entitlement, in one query: the file
 * lives in the entry's album JSON, and the public download URL is built from
 * the type key, the slug and the locale.
 */
const ENTITLEMENT_INCLUDE = {
  entry: {
    select: {
      id: true,
      title: true,
      slug: true,
      locale: true,
      data: true,
      contentType: { select: { key: true } },
    },
  },
  order: { select: { id: true, orderNumber: true, createdAt: true } },
} as const;

export type EntitlementRow = DownloadGrant & {
  entry: {
    id: string;
    title: string;
    slug: string;
    locale: string;
    data: Prisma.JsonValue;
    contentType: { key: string };
  };
  order: { id: string; orderNumber: string; createdAt: Date } | null;
};

/**
 * The grants a signed-in buyer's own orders have earned (M62b T62.8).
 *
 * 🔒 Scoped by `order.userId`, and deliberately NOT by the email snapshot on
 * the grant. Matching on email would hand a stranger's files to anybody who
 * registers with the address a guest once ordered under — an account-takeover
 * shape wearing a convenience feature's clothes. A guest's emailed link still
 * works; what they do not get is a library, because there is no account to hang
 * one on.
 *
 * Revoked grants are excluded rather than shown as dead: a refunded order's
 * file is not part of what the buyer owns.
 */
export function listUserEntitlements(
  userId: string,
  page: { skip: number; take: number },
): Promise<EntitlementRow[]> {
  return prisma.downloadGrant.findMany({
    where: entitlementWhere(userId),
    include: ENTITLEMENT_INCLUDE,
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    skip: page.skip,
    take: page.take,
  });
}

/** The count for the SAME set the page describes, never the page's own length. */
export function countUserEntitlements(userId: string): Promise<number> {
  return prisma.downloadGrant.count({ where: entitlementWhere(userId) });
}

/**
 * One entitlement, by id, IF it is this buyer's.
 *
 * 🔒 The ownership predicate is in the WHERE rather than in a check after the
 * read, so there is no branch where the row is in hand and the comparison is
 * skipped. A stranger's id and an invented id return the same `null`, which is
 * what lets the caller answer both with one 404 (AC2).
 */
export function findUserEntitlement(userId: string, id: string): Promise<EntitlementRow | null> {
  return prisma.downloadGrant.findFirst({
    where: { id, ...entitlementWhere(userId) },
    include: ENTITLEMENT_INCLUDE,
  });
}

/**
 * Replace a grant's token with a fresh one (M62b T62.8 AC3/AC5).
 *
 * The row keeps its identity, its order and its `usedCount`; only the secret,
 * the expiry and the issue record move. Three consequences, all intended:
 *
 *   - the PREVIOUS token stops working at this instant, so an old link is never
 *     re-served and a leaked one is cut off by asking for a new one;
 *   - `download_limit` still means what it said, because the allowance is a
 *     property of the PURCHASE and not of the link — resetting `usedCount` here
 *     would make the limit unenforceable by anyone willing to click twice;
 *   - a LINK that expired stops being a dead end, which is the whole of AC5. The
 *     purchase's own window (`availableUntil`) is not touched (F-134).
 *
 * Guarded in the statement rather than by a read-then-write: an exhausted or
 * revoked grant matches nothing, so two concurrent requests cannot both mint
 * against the same last download.
 */
export async function reissueGrant(data: {
  id: string;
  tokenHash: string;
  expiresAt: Date;
  requestIp: string | null;
}): Promise<boolean> {
  const res = await prisma.downloadGrant.updateMany({
    where: { id: data.id, revokedAt: null, usedAt: null },
    data: {
      tokenHash: data.tokenHash,
      expiresAt: data.expiresAt,
      requestIp: data.requestIp,
      issueCount: { increment: 1 },
      lastIssuedAt: new Date(),
    },
  });
  return res.count === 1;
}

/**
 * What "this buyer's entitlements" means, in one place so the list, the count
 * and the single read cannot drift apart.
 *
 * `orderId: { not: null }` excludes M18's lead grants: those belong to an email
 * address that filled in a form, not to an account that bought something, and a
 * library is a record of purchases.
 */
function entitlementWhere(userId: string): Prisma.DownloadGrantWhereInput {
  return { revokedAt: null, orderId: { not: null }, order: { is: { userId } } };
}
