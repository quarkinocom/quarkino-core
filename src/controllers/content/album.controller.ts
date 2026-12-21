import { storefrontReadScope } from "../../services/organization/storefront-key.service.js";
import { isServableToAuthorised } from "../../services/media/scan/resolution.js";
import { NotFoundError } from "../../utils/app-error.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveAlbumDownload } from "../../services/content/album-download.service.js";
import { requestLeadDownload } from "../../services/content/album-lead.service.js";
import { storageForTarget } from "../../lib/storage/s3-storage.js";
import { safeFilename } from "../media/media.controller.js";
import { getDefaultLocale } from "../../services/i18n/locale-settings.js";

/**
 * Stream an album item's file (M18) after the access check passes. Always served
 * forced-attachment (never inline) with a locked CSP + `nosniff`, so an arbitrary
 * uploaded document can never execute in our origin. Gated downloads are
 * `private, no-store`; public downloads get a short shared cache.
 */
export async function downloadAlbumItem(
  request: FastifyRequest<{
    Params: { typeKey: string; slug: string; fieldKey: string; index: string };
    Querystring: { locale?: string; token?: string };
  }>,
  reply: FastifyReply,
) {
  const { typeKey, slug, fieldKey, index } = request.params;
  const { asset, spend } = await resolveAlbumDownload({
    typeKey,
    slug,
    fieldKey,
    index: Number.parseInt(index, 10),
    locale: request.query.locale ?? (await getDefaultLocale()),
    authUserId: request.authUserId,
    token: request.query.token,
    ip: request.ip,
    storefront: storefrontReadScope(request),
  });

  // The gate above decided this person may have the file; the verdict decides
  // whether the bytes may leave at all (M60 T60.6).
  if (!isServableToAuthorised(asset)) {
    throw new NotFoundError({ messageKey: "media.media_not_found" });
  }
  const object = await storageForTarget(asset.storageTarget).getObject(asset.storageKey);

  /*
   * 🔴 #927 — the single-use link is burned HERE, after the bytes are known to
   * be obtainable, and not in the gate above. A refused scan verdict or a
   * missing storage object used to spend the grant on the way to a 404, and
   * the customer was left with neither the file nor the link.
   *
   * AC3 survives the move: the spend is one conditional UPDATE, so two
   * concurrent requests still burn exactly one use and the loser is told the
   * link was used — before anything is sent.
   *
   * AC4, stated rather than left implicit: a failure AFTER this line — a socket
   * dropped mid-stream, a storage read that dies partway — leaves the grant
   * spent. That is deliberate. Un-spending would mean deciding, from the
   * server's side of a broken connection, whether the customer got the file,
   * and a link that comes back to life after a partial download is an unlimited
   * link to anyone who can hang up. A support-issued replacement grant is the
   * answer to that case, not an automatic one.
   */
  await spend();

  return reply
    .header("Content-Disposition", `attachment; filename="${safeFilename(asset.originalName)}"`)
    .header("X-Content-Type-Options", "nosniff")
    .header("Content-Security-Policy", "default-src 'none'; sandbox")
    .header("Cache-Control", "private, no-store")
    .type(object.contentType ?? asset.mimeType)
    .send(object.body);
}

/**
 * Submit the gate for a `lead`-access album (M18) — email + consent (+ optional
 * form fields). Records a lead + a single-use, IP-bound grant and emails the
 * tokenized download link. Never returns the file bytes (no bypass); the
 * response is uniform to avoid email enumeration.
 */
export async function requestAlbumLead(
  request: FastifyRequest<{
    Params: { typeKey: string; slug: string; fieldKey: string };
    Body: {
      email: string;
      name?: string;
      consent?: boolean;
      itemIndex?: number;
      formData?: Record<string, unknown>;
    };
  }>,
  reply: FastifyReply,
) {
  const { typeKey, slug, fieldKey } = request.params;
  const result = await requestLeadDownload({
    typeKey,
    slug,
    fieldKey,
    itemIndex: request.body.itemIndex,
    email: request.body.email,
    name: request.body.name,
    consent: request.body.consent,
    formData: request.body.formData,
    ip: request.ip,
    baseUrl: request.server.config.PUBLIC_APP_URL,
    userId: request.authUserId ?? null,
    storefront: storefrontReadScope(request),
  });
  return reply.code(200).send(result);
}
