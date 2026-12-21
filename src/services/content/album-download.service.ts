import type { Asset } from "../../generated/prisma/client.js";
import type { AlbumAccess } from "../../models/content/field.types.js";
import { findContentTypeByKey } from "../../repositories/content/content-type.repository.js";
import { findEntryBySlug } from "../../repositories/content/entry.repository.js";
import { findAssetById } from "../../repositories/media/asset.repository.js";
import { resolveFields } from "./entry-mappers.js";
import { albumItemAssetId } from "../../utils/album-item.js";
import { NotFoundError, UnauthorizedError } from "../../utils/app-error.js";
import {
  grantAssetOfToken,
  verifyLeadGrant,
  verifyOrderGrant,
  type GrantSpend,
} from "./album-lead.service.js";
import { resolveEntitlements } from "../membership/entitlement.service.js";
import { isVisible } from "../membership/content-gate.js";

/**
 * Resolve an album-item download request (M18) to its asset, enforcing the
 * album's access level in ONE place. Strictly entry-scoped — the caller passes
 * (typeKey, slug, fieldKey, index), never a raw asset id — so there is no IDOR:
 * a URL for one entry+field+index can only ever return that item's bytes.
 *
 *  - `public`  → anyone.
 *  - `members` → a customer holding the `album.download` entitlement (M48
 *                T48.2b). A guest gets 401 — "sign in" is actionable and the
 *                album's existence is already public; a signed-in non-member
 *                gets 404, because a refusal that confirms the file is there
 *                tells them what to buy.
 *  - `lead`    → a valid, single-use, IP-bound download grant token (T18.5).
 *
 * Any resolution miss (unknown type/field/entry/index, a non-ALBUM field, a
 * draft/soft-deleted entry, a vanished asset) is a 404 — no existence oracle
 * beyond published content.
 */
export interface AlbumDownloadRequest {
  typeKey: string;
  slug: string;
  fieldKey: string;
  index: number;
  locale: string;
  authUserId?: string;
  token?: string;
  ip: string;
  /** The storefront's organisation, or null for the whole instance (#1106). */
  storefront?: string | null;
}

export interface AlbumDownloadResolution {
  asset: Asset;
  /**
   * Burn the single-use link — a no-op when this request used no grant.
   *
   * 🔴 Called by the CALLER, after the bytes are known to be obtainable (#927).
   * The gate used to spend the grant here, before the asset row was even read,
   * so a download that ended in a 404 left the customer with neither the file
   * nor the link. Everything that can REFUSE still happens inside this
   * function; only the destructive step is handed back.
   */
  spend: GrantSpend;
}

const NOTHING_TO_SPEND: GrantSpend = async () => {};

export async function resolveAlbumDownload(
  req: AlbumDownloadRequest,
): Promise<AlbumDownloadResolution> {
  const type = await findContentTypeByKey(req.typeKey);
  if (!type) throw new NotFoundError({ messageKey: "album.not_found" });

  const field = resolveFields(type).find((f) => f.key === req.fieldKey);
  if (!field || field.type !== "ALBUM") throw new NotFoundError({ messageKey: "album.not_found" });
  const access: AlbumAccess = field.config?.access ?? "public";

  const entry = await findEntryBySlug(type.id, req.slug, req.locale, { publishedOnly: true });
  // On a storefront, another shop's entry is not there (#1106, F-054).
  if (!entry || (req.storefront && entry.organizationId !== req.storefront)) {
    throw new NotFoundError({ messageKey: "album.not_found" });
  }

  const items =
    entry.data && typeof entry.data === "object"
      ? (entry.data as Record<string, unknown>)[req.fieldKey]
      : undefined;
  if (!Array.isArray(items)) throw new NotFoundError({ messageKey: "album.not_found" });

  // 🔴 F-186. A link that was sold or mailed for ONE FILE keeps meaning that file
  // when the album is reordered: the grant names the asset, the album is searched
  // for it, and the position in the URL is only where the file was when the link
  // was made. A grant minted before the asset was recorded has no such name and
  // is matched by position, as it always was. When the file has left the album, a
  // mailed link is over; a BOUGHT one opens what stands in its place, because a
  // seller who puts up a new edition has not taken back what was paid for.
  const minted = await grantAssetOfToken({
    entryId: entry.id,
    fieldKey: req.fieldKey,
    index: req.index,
    token: req.token,
  });
  let index = req.index;
  let assetId: string | null;
  const place = minted ? items.findIndex((item) => albumItemAssetId(item) === minted.assetId) : -1;
  if (minted && place >= 0) {
    index = place;
    assetId = minted.assetId;
  } else {
    if (minted && !minted.bought) throw new NotFoundError({ messageKey: "album.not_found" });
    if (req.index < 0 || req.index >= items.length) {
      throw new NotFoundError({ messageKey: "album.not_found" });
    }
    assetId = albumItemAssetId(items[req.index]);
  }
  if (!assetId) throw new NotFoundError({ messageKey: "album.not_found" });

  // Access enforcement — before touching storage.
  //
  // A PURCHASE grant comes first and satisfies every level (M62b T62.8).
  //
  // ## Why a purchase bypasses the album's own gate, and it is not a hole
  //
  // A digital product's album is usually `members`, and a buyer is usually not
  // a member. TWO INDEPENDENT GATES, EACH CORRECT, WHOSE CONJUNCTION REFUSED A
  // FILE SOMEBODY PAID FOR — the defect only exists where both features meet,
  // which is why it survived M18, M29 and M48 unnoticed.
  //
  // The narrowing is `orderId`: only the paid-order effect mints one of these,
  // for a file the buyer's own line delivers, and it dies when the sale is
  // undone. A LEAD grant cannot reach here — `requestLeadDownload` refuses to
  // mint outside a `lead` album, and `consumeOrderGrant` requires an order —
  // and both halves of that are asserted, not argued, in
  // `downloads-library.test.ts`.
  //
  // Anything else — no token, a lead token, a token for another file — falls
  // through to the album's own gate untouched, so nothing M18 or M48 decided is
  // widened here.
  let spend: GrantSpend = NOTHING_TO_SPEND;
  const purchased = await verifyOrderGrant({
    entryId: entry.id,
    fieldKey: req.fieldKey,
    index,
    // The grant's own file when it named one, so that a replaced one still opens.
    assetId: minted?.assetId ?? assetId,
    token: req.token,
    ip: req.ip,
  });
  if (purchased) {
    // Nothing further to check.
    spend = purchased;
    // 🔒 F-054 — without a purchase, the ENTRY's own gate before the album's.
    // A members-only entry's album was open to anybody holding its slug: the
    // album's tier is `public` or `lead` as often as not, and that tier was
    // the only thing asked. The detail read refuses the entry; so does this.
  } else if (!(await entryReadableBy(entry, req.authUserId ?? null))) {
    throw new NotFoundError({ messageKey: "album.not_found" });
  } else if (access === "members") {
    // 🔒 M48 T48.2b. Being SIGNED IN is not being a MEMBER, and until M48 this
    // branch could not tell the difference — the `members` tier existed and
    // meant nothing, because there was no membership for it to mean.
    //
    // A guest still gets 401: "sign in" is the actionable answer, and the
    // album's existence is already public. A signed-in NON-member gets 404,
    // not 403 — a refusal that confirms the file is there tells them exactly
    // what to go and buy access to, and the entry itself is public.
    if (!req.authUserId) throw new UnauthorizedError({ messageKey: "album.signin_required" });
    const entitlements = await resolveEntitlements(req.authUserId, {
      organizationId: entry.organizationId,
    });
    if (!entitlements.keys.has("album.download")) {
      throw new NotFoundError({ messageKey: "album.not_found" });
    }
    // …and D48.2: a member in grace keeps what they could already reach. An
    // album published after their expiry is not part of that.
    if (!isVisible({ data: entry.data, publishedAt: entry.publishedAt }, entitlements)) {
      throw new NotFoundError({ messageKey: "album.not_found" });
    }
  } else if (access === "lead") {
    spend = await verifyLeadGrant({
      entryId: entry.id,
      fieldKey: req.fieldKey,
      index,
      assetId,
      token: req.token,
      ip: req.ip,
    });
  }

  // 🔴 #927 — this 404 used to arrive with the link already burned.
  const asset = await findAssetById(assetId);
  if (!asset) throw new NotFoundError({ messageKey: "album.not_found" });
  return { asset, spend };
}

/** Whether the entry's own gate (`requires_entitlement`, early access) lets this reader in. */
async function entryReadableBy(
  entry: { organizationId: string; data: unknown; publishedAt: Date | null },
  userId: string | null,
): Promise<boolean> {
  const entitlements = await resolveEntitlements(userId, { organizationId: entry.organizationId });
  return isVisible(entry, entitlements);
}
