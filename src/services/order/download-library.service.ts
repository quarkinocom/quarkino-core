import { createHash, randomBytes } from "node:crypto";
import {
  countUserEntitlements,
  findUserEntitlement,
  listUserEntitlements,
  reissueGrant,
  type EntitlementRow,
} from "../../repositories/content/download-grant.repository.js";
import { findAssetById } from "../../repositories/media/asset.repository.js";
import { getGatedDownloadPolicy } from "../settings/media-settings.js";
import { pageMeta, resolvePage, type PageRequest } from "../../utils/pagination.js";
import { ConflictError, NotFoundError } from "../../utils/app-error.js";

/**
 * The buyer's own library (M62b T62.8, #1).
 *
 * M29 T29.15 shipped the model and the post-purchase hook; M18 shipped the
 * gated download. Nothing joined them, so a buyer's only route to the file they
 * paid for was an email that expires. This is the join, and it adds no second
 * grant type: an entitlement IS the `DownloadGrant` the purchase already
 * issued, and the download is M18's existing route consuming M18's existing
 * token.
 *
 * ## The three rules this surface had to decide, written down
 *
 * **A partially refunded order keeps its entitlement.** Refunds are recorded
 * against the ORDER — `refundedCents` is a running total with no allocation to
 * lines — so nothing here can tell whether the money returned was for the file
 * or for the postage on the physical item beside it. Revoking on any partial
 * refund takes a file away from somebody refunded €5 of shipping; not revoking
 * leaves a buyer refunded in full still holding it, which an operator can see
 * and fix by cancelling the order — the state change that DOES revoke, through
 * `effect.revoke_downloads`. One failure is invisible to the operator and the
 * other is not, so the rule follows the visible one.
 *
 * **The same file bought twice appears twice**, each row naming its own order.
 * Each purchase carries its own allowance and its own expiry; collapsing them
 * would have to pick one and would hide the other's remaining downloads. The
 * entitlement id is the grant id, so the two are genuinely different things a
 * buyer owns rather than one thing listed twice.
 *
 * **Entitlements belong to an ACCOUNT, never to an email address.** A guest's
 * order has no `userId`, and matching the grant's email snapshot instead would
 * hand a stranger's files to whoever registers with the address they ordered
 * under. A guest keeps their emailed link; what they do not get is a library.
 *
 * ## 🔒 Why this is a capability mint behind a list
 *
 * Asking for a link produces an unforgeable token that reaches a file. That is
 * the reason the mint is `metered` (AC6, keyed by actor at 30/hour) while the
 * list is an ordinary authenticated read, and the reason the ownership
 * predicate lives in the query rather than in a check after it: a stranger's
 * entitlement id and an invented one return the same 404, so neither confirms
 * the other exists (AC2).
 */

export interface DownloadEntitlement {
  /** The grant id. A buyer's handle on one purchased file. */
  id: string;
  entryId: string;
  title: string;
  fieldKey: string;
  itemIndex: number;
  /** The stored file's own name, when the asset is still there. */
  fileName: string | null;
  contentType: string | null;
  sizeBytes: number | null;
  orderId: string | null;
  orderNumber: string | null;
  purchasedAt: string | null;
  expiresAt: string;
  expired: boolean;
  maxUses: number;
  usedCount: number;
  remainingUses: number;
  issueCount: number;
  lastIssuedAt: string | null;
}

export interface DownloadLink {
  url: string;
  expiresAt: string;
  remainingUses: number;
  issueCount: number;
}

/** Everything this buyer owns that is downloadable, newest purchase first. */
export async function listOwnDownloads(
  userId: string,
  query: PageRequest = {},
): Promise<{ downloads: DownloadEntitlement[]; total: number; page: number; pageSize: number }> {
  const page = resolvePage(query);
  const [rows, total] = await Promise.all([
    listUserEntitlements(userId, page),
    // The count describes the SAME set as the page, never the page's own length.
    countUserEntitlements(userId),
  ]);
  const downloads = await Promise.all(rows.map(describeEntitlement));
  return { downloads, ...pageMeta(total, page) };
}

/**
 * Mint a fresh link for one entitlement (AC3, AC5).
 *
 * A new token every time, and the previous one dies at this instant — the row's
 * `tokenHash` is replaced rather than added to, so there is never a second live
 * token for one purchase and an old link cannot be re-served. The allowance is
 * untouched: `download_limit` is a property of the purchase, and a limit that
 * reset whenever somebody asked for a new link would not be a limit.
 */
export async function issueOwnDownloadLink(
  userId: string,
  entitlementId: string,
  ctx: { ip: string; baseUrl: string },
): Promise<DownloadLink> {
  const row = await findUserEntitlement(userId, entitlementId);
  // 🔒 Another buyer's id and an invented id are the same answer (AC2).
  if (!row) throw new NotFoundError({ messageKey: "downloads.not_found" });
  if (row.usedCount >= row.maxUses || row.usedAt) {
    throw new ConflictError({
      messageKey: "downloads.allowance_spent",
      params: { maxUses: String(row.maxUses) },
    });
  }

  const policy = await getGatedDownloadPolicy();
  // 256 bits of randomness; only the hash is ever persisted, exactly as M18.
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + policy.ttlMs);
  const reissued = await reissueGrant({
    id: row.id,
    tokenHash: createHash("sha256").update(token).digest("hex"),
    expiresAt,
    // Bound to the address that ASKED for the link, when the instance binds at
    // all — M18's own switch, applied to M18's own machinery rather than a
    // second policy that could disagree with it.
    requestIp: policy.bindIp ? ctx.ip : null,
  });
  // Lost a race against a download that spent the last use, or against a
  // revocation. Both are the same answer to the buyer.
  if (!reissued) {
    throw new ConflictError({
      messageKey: "downloads.allowance_spent",
      params: { maxUses: String(row.maxUses) },
    });
  }

  return {
    url: downloadUrl(ctx.baseUrl, row, token),
    expiresAt: expiresAt.toISOString(),
    remainingUses: row.maxUses - row.usedCount,
    issueCount: row.issueCount + 1,
  };
}

/** The public album-download URL this grant's token opens — M18's route. */
function downloadUrl(baseUrl: string, row: EntitlementRow, token: string): string {
  const { contentType, slug, locale } = row.entry;
  return (
    `${baseUrl}/content/${encodeURIComponent(contentType.key)}/${encodeURIComponent(slug)}` +
    `/albums/${encodeURIComponent(row.fieldKey)}/${row.itemIndex}/download` +
    `?locale=${encodeURIComponent(locale)}&token=${token}`
  );
}

async function describeEntitlement(row: EntitlementRow): Promise<DownloadEntitlement> {
  const asset = await resolveAsset(row);
  return {
    id: row.id,
    entryId: row.entryId,
    title: row.entry.title,
    fieldKey: row.fieldKey,
    itemIndex: row.itemIndex,
    fileName: asset?.originalName ?? null,
    contentType: asset?.mimeType ?? null,
    sizeBytes: asset?.sizeBytes ?? null,
    orderId: row.orderId,
    orderNumber: row.order?.orderNumber ?? null,
    purchasedAt: row.order?.createdAt.toISOString() ?? null,
    expiresAt: row.expiresAt.toISOString(),
    // Stated rather than left for the client to compute against its own clock,
    // and NOT a reason to hide the row: an expired link is re-mintable, which
    // is the whole of AC5.
    expired: row.expiresAt.getTime() <= Date.now(),
    maxUses: row.maxUses,
    usedCount: row.usedCount,
    remainingUses: Math.max(0, row.maxUses - row.usedCount),
    issueCount: row.issueCount,
    lastIssuedAt: row.lastIssuedAt?.toISOString() ?? null,
  };
}

/** The asset behind one album item, when it is still there. */
async function resolveAsset(row: EntitlementRow) {
  const data = row.entry.data as Record<string, unknown> | null;
  const items = data?.[row.fieldKey];
  if (!Array.isArray(items)) return null;
  const item: unknown = items[row.itemIndex];
  const assetId = parseAssetId(item);
  if (!assetId) return null;
  // A vanished asset leaves the entitlement listed with no file name rather
  // than dropping it: the buyer still owns what they bought, and an operator
  // reading the same list is the person who can put the file back.
  return findAssetById(assetId);
}

/**
 * The asset id of one album item — `{ assetId }` or a bare id string. The same
 * two shapes `album-download.service` reads, because it is the same JSON.
 */
function parseAssetId(raw: unknown): string | null {
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  if (raw && typeof raw === "object") {
    const id = (raw as { assetId?: unknown }).assetId;
    if (typeof id === "string" && id.trim()) return id.trim();
  }
  return null;
}
