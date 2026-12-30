import { findReadableEntry } from "./content-read.service.js";
import { createHash, randomBytes } from "node:crypto";
import type { DownloadGrant, Prisma } from "../../generated/prisma/client.js";
import type { AlbumAccess } from "../../models/content/field.types.js";
import { findContentTypeByKey } from "../../repositories/content/content-type.repository.js";
import {
  consumeGrant,
  createDownloadGrant,
  findGrantByTokenHash,
} from "../../repositories/content/download-grant.repository.js";
import { resolveFields } from "./entry-mappers.js";
import { albumItemAssetId } from "../../utils/album-item.js";
import { getGatedDownloadPolicy } from "../settings/media-settings.js";
import { notify } from "../notifications/notify.js";
import {
  BadRequestError,
  ForbiddenError,
  GoneError,
  NotFoundError,
  UnauthorizedError,
} from "../../utils/app-error.js";
import { localeOrDefault } from "../i18n/locale-settings.js";
import { isEmailShaped } from "../../utils/email.js";

/**
 * Lead-gated album downloads (M18 T18.5). Submitting the gate (email + consent)
 * mints a **single-use, IP-bound, unforgeable** `DownloadGrant`: a 256-bit random
 * token, stored only as its SHA-256 hash and emailed to the user; the grant row
 * IS the captured lead. The download endpoint consumes it exactly once.
 */

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export interface RequestLeadDownloadParams {
  typeKey: string;
  slug: string;
  fieldKey: string;
  itemIndex?: number;
  email: string;
  name?: string;
  consent?: boolean;
  formData?: Record<string, unknown>;
  ip: string;
  baseUrl: string;
  /** The signed-in caller, if any, whose entitlements open a members-only entry. */
  userId?: string | null;
  /** The storefront's organisation, or null for the whole instance (#1106). */
  storefront?: string | null;
}

/** Resolve a published `lead`-access album item and record a lead + grant. */
export async function requestLeadDownload(
  params: RequestLeadDownloadParams,
): Promise<{ ok: true }> {
  const email = params.email.trim().toLowerCase();
  if (!isEmailShaped(email)) throw new BadRequestError({ messageKey: "album.email_required" });
  if (params.consent !== true) throw new BadRequestError({ messageKey: "album.consent_required" });

  const type = await findContentTypeByKey(params.typeKey);
  if (!type) throw new NotFoundError({ messageKey: "album.not_found" });
  const field = resolveFields(type).find((f) => f.key === params.fieldKey);
  if (!field || field.type !== "ALBUM") throw new NotFoundError({ messageKey: "album.not_found" });
  const access: AlbumAccess = field.config?.access ?? "public";
  if (access !== "lead") throw new BadRequestError({ messageKey: "album.not_lead_gated" });

  // 🔒 Through the reader's gate (F-054): a lead for a members-only entry, or
  // another shop's, would otherwise mint a link to a file its page refuses.
  const entry = await findReadableEntry(type.id, params.slug, await localeOrDefault(null), {
    userId: params.userId ?? null,
    storefront: params.storefront ?? null,
  });
  if (!entry) throw new NotFoundError({ messageKey: "album.not_found" });

  const index = params.itemIndex ?? 0;
  const items =
    entry.data && typeof entry.data === "object"
      ? (entry.data as Record<string, unknown>)[params.fieldKey]
      : undefined;
  if (!Array.isArray(items) || index < 0 || index >= items.length) {
    throw new NotFoundError({ messageKey: "album.not_found" });
  }

  const rawToken = randomBytes(32).toString("base64url");
  const policy = await getGatedDownloadPolicy();
  await createDownloadGrant({
    entryId: entry.id,
    fieldKey: params.fieldKey,
    itemIndex: index,
    assetId: albumItemAssetId(items[index]),
    email,
    name: params.name?.trim() || null,
    formData:
      params.formData && Object.keys(params.formData).length
        ? (params.formData as Prisma.InputJsonValue)
        : null,
    tokenHash: sha256(rawToken),
    requestIp: params.ip,
    expiresAt: new Date(Date.now() + policy.ttlMs),
  });

  const downloadUrl = `${params.baseUrl}/content/${params.typeKey}/${params.slug}/albums/${params.fieldKey}/${index}/download?token=${rawToken}`;

  // The user gets the single-use tokenized link; ops gets a lead alert WITHOUT
  // the link (two events so ops can never consume the user's one-time download).
  await notify("content.gated_download", { entryTitle: entry.title, downloadUrl }, { user: email });
  // Ops recipients come from the global `ops_notification_emails` setting.
  await notify("content.gated_download_ops", { entryTitle: entry.title, email });

  return { ok: true };
}

export interface ConsumeLeadGrantInput {
  entryId: string;
  fieldKey: string;
  index: number;
  /**
   * The file the request resolved to (F-186), wherever the album holds it now.
   * A grant that recorded its asset must name this one as well.
   */
  assetId?: string | null;
  token?: string;
  ip: string;
}

/**
 * Spending a grant, deferred to the moment the file is actually served (#927).
 *
 * 🔴 The verification and the SPEND are two things, and running them together
 * is what made a single-use link vanish when the file turned out to be
 * unservable: the customer had neither the bytes nor the link. Everything that
 * can refuse — a forged token, an expired one, a foreign IP, an exhausted
 * link — still happens up front, because refusing before doing work is right
 * and none of it is destructive. Only the atomic UPDATE that burns the link
 * moves, and it moves to the caller.
 */
export type GrantSpend = () => Promise<void>;

/**
 * Verify a lead download grant, returning the thunk that spends it. `401`
 * without a token, `403` for a forged/expired/foreign-IP/mismatched token,
 * `410` for a link that was already used (single-use).
 */
export async function verifyLeadGrant(input: ConsumeLeadGrantInput): Promise<GrantSpend> {
  if (!input.token) throw new UnauthorizedError({ messageKey: "album.link_required" });

  const grant = await findGrantByTokenHash(sha256(input.token));
  if (!grant || !grantIsForItem(grant, input)) {
    throw new ForbiddenError({ messageKey: "album.link_invalid" });
  }
  return assertUsable(grant, input.ip);
}

/**
 * Verify a PURCHASE grant, if that is what this token is (M62b T62.8).
 *
 * Returns `false` — quietly, so the caller applies the album's ordinary gate —
 * when there is no token, when the token is not a purchase grant, or when it
 * belongs to a different file. Those are not refusals: they are "this is not
 * the credential I handle", and answering them with an error here would turn a
 * stray query parameter on a public album into a 403.
 *
 * Once the token IS this file's purchase grant, every remaining failure is
 * reported, because the caller cannot fall back to anything better.
 *
 * ## Why a purchase grant satisfies ANY access level
 *
 * A lead grant can only exist for a `lead` album — `requestLeadDownload`
 * refuses to mint one otherwise — so this widens nothing for M18. An ORDER
 * grant is minted only by the paid-order effect, for a file the buyer's own
 * paid line delivers, and it dies when the sale is undone. Gating it a second
 * time on the album's access level would mean a buyer who paid for a `members`
 * album could not open the file they bought unless they ALSO held a
 * membership — the shape where two independent gates each look correct and
 * their conjunction is the bug.
 */
export async function verifyOrderGrant(input: ConsumeLeadGrantInput): Promise<GrantSpend | null> {
  if (!input.token) return null;
  const grant = await findGrantByTokenHash(sha256(input.token));
  if (!grant || grant.orderId === null || !grantIsForItem(grant, input)) {
    return null;
  }
  return assertUsable(grant, input.ip);
}

/**
 * Whether a grant was minted for what a request asks (F-186): the address it was
 * minted with, and the file it names when it named one. A link is good for its
 * own address only, also where another position holds the same file.
 */
function grantIsForItem(grant: DownloadGrant, input: ConsumeLeadGrantInput): boolean {
  if (grant.entryId !== input.entryId || grant.fieldKey !== input.fieldKey) return false;
  if (grant.itemIndex !== input.index) return false;
  return grant.assetId === null || !input.assetId || grant.assetId === input.assetId;
}

/**
 * The asset a token's grant was minted for, when the token is a grant of this
 * entry's field that recorded one — the file the link means, wherever it sits in
 * the album now (F-186). Null for no token, an unknown token, another entry's or
 * field's grant, an address whose position is not the one the link was minted
 * with, and a grant that predates the column; the caller then resolves by
 * position, and the grant check refuses a position that is another file's.
 */
export async function grantAssetOfToken(input: {
  entryId: string;
  fieldKey: string;
  /** The position in the address: only the link as it was minted means the grant's file. */
  index: number;
  token?: string;
}): Promise<{ assetId: string; bought: boolean } | null> {
  if (!input.token) return null;
  const grant = await findGrantByTokenHash(sha256(input.token));
  if (!grant || grant.entryId !== input.entryId || grant.fieldKey !== input.fieldKey) return null;
  if (grant.itemIndex !== input.index) return null;
  return grant.assetId ? { assetId: grant.assetId, bought: grant.orderId !== null } : null;
}

/**
 * The checks every grant answers to, in one place: expiry, exhaustion, the
 * instance's IP binding, and the atomic spend. Two callers had to agree on
 * these exactly, and the way two copies stop agreeing is that one of them
 * gains a check.
 */
async function assertUsable(grant: DownloadGrant, ip: string): Promise<GrantSpend> {
  if (grant.expiresAt.getTime() <= Date.now()) {
    throw new ForbiddenError({ messageKey: "album.link_expired" });
  }
  // A grant withdrawn on purpose (a refunded order) is told so, not "already used" (F-372).
  if (grant.revokedAt) throw new GoneError({ messageKey: "album.link_revoked" });
  if (grant.usedAt) throw new GoneError({ messageKey: "album.link_used" });

  const policy = await getGatedDownloadPolicy();
  if (policy.bindIp && grant.requestIp && grant.requestIp !== ip) {
    throw new ForbiddenError({ messageKey: "album.link_network_bound" });
  }

  /*
   * The spend, and it is STILL the atomic UPDATE (#927 AC3). Deferring it does
   * not weaken the concurrency guarantee, because the guarantee never lived in
   * the ordering — it lives in `consumeGrant`, which is one conditional UPDATE.
   * Two requests that both get past the checks above still race here, and
   * exactly one wins; the loser is told the link was used, before a byte has
   * been sent.
   */
  return async () => {
    const consumed = await consumeGrant(grant.id, ip);
    if (!consumed) throw new GoneError({ messageKey: "album.link_used" });
  };
}
