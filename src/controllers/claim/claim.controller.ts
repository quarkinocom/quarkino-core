import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { prisma } from "../../database/prisma.js";
import {
  findOwnedClaim,
  listClaimsForOrder,
  raiseClaim,
} from "../../services/order/claim/claim.service.js";
import { toClaimDTO, toClaimDTOs } from "../../services/order/claim/claim.mappers.js";
import { transitionClaim } from "../../services/order/claim/claim-transition.service.js";
import { availableClaimTransitions } from "../../services/order/claim/claim-transition.service.js";
import { uploadClaimEvidence } from "../../services/order/claim/claim-evidence.service.js";
import { BadRequestError, ConflictError, MediaTooLargeError } from "../../utils/app-error.js";

/**
 * A signed-in customer's own returns (M40 T40.1c).
 *
 * Every route is scoped to the caller, and another customer's claim is a 404
 * rather than a 403 — a 403 confirms the claim exists, which is a cross-customer
 * read by another name.
 */

function noStore(reply: FastifyReply) {
  return reply.header("cache-control", "private, no-store");
}

interface RaiseBody {
  reasonKey: string;
  items: { orderLineId: string; quantity: number; reason?: string | null }[];
  note?: string | null;
  evidenceAssetIds?: string[];
}

export async function postRaiseClaim(
  request: FastifyRequest<{ Params: { id: string }; Body: RaiseBody }>,
  reply: FastifyReply,
) {
  const claim = await raiseClaim(request.user.userId, {
    orderId: request.params.id,
    reasonKey: request.body.reasonKey,
    items: request.body.items,
    note: request.body.note ?? null,
    // The language the request was made in, so a guest claimant is answered in
    // it — there is no account preference to fall back on.
    //
    // 🔴 RESOLVED HERE, not read off `request.localeCode` (#685). The locale
    // plugin fills that memo in an `onSend` hook, which runs AFTER this handler
    // has returned, so the property this comment used to assert — "resolved by
    // the plugin and memoized on the request" — was never true and every claim
    // ever raised stored null. Calling the resolver is what makes the sentence
    // true; `test/endpoint/order/claim-locale.test.ts` is what keeps it true.
    locale: await resolveRequestLocale(request),
    evidenceAssetIds: request.body.evidenceAssetIds ?? [],
  });
  return noStore(reply)
    .code(201)
    .send({ claim: await toClaimDTO(claim) });
}

export async function postClaimEvidence(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const file = await request.file();
  if (!file) throw new BadRequestError({ messageKey: "media.file_required" });
  const body = await file.toBuffer();
  if (file.file.truncated) {
    throw new MediaTooLargeError({ messageKey: "media.file_too_large" });
  }
  const asset = await uploadClaimEvidence({
    orderId: request.params.id,
    body,
    contentType: file.mimetype,
    originalName: file.filename,
    userId: request.user.userId,
  });
  // The id and nothing else. A private asset has no public URL to hand back,
  // and the storage key is never a thing a caller is told.
  return noStore(reply)
    .code(201)
    .send({ assetId: asset.id, mimeType: asset.mimeType, originalName: asset.originalName });
}

export async function getMyOrderClaims(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const claims = await listClaimsForOrder(request.user.userId, request.params.id);
  return noStore(reply)
    .code(200)
    .send({ claims: await toClaimDTOs(claims) });
}

export async function getMyClaim(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const claim = await findOwnedClaim(request.user.userId, request.params.id);
  return noStore(reply)
    .code(200)
    .send({ claim: await toClaimDTO(claim) });
}

export async function postCancelMyClaim(
  request: FastifyRequest<{ Params: { id: string }; Body: { confirm: boolean; note?: string } }>,
  reply: FastifyReply,
) {
  // Ownership FIRST — a customer must not be able to probe another's claim by
  // watching which transition errors come back.
  const owned = await findOwnedClaim(request.user.userId, request.params.id);

  const options = await availableClaimTransitions(owned.stateKey, {
    kind: "customer",
    userId: request.user.userId,
  });
  const cancellation = options.find((transition) => transition.toKey === "cancelled");
  if (!cancellation) {
    // The claim has moved past the point where the customer may withdraw it —
    // once the goods are with us, finishing the decision is ours.
    throw new ConflictError({
      messageKey: "claim.decisions_closed",
      params: { state: owned.stateKey },
    });
  }

  const { claim } = await transitionClaim(
    owned.id,
    cancellation.toKey,
    { kind: "customer", userId: request.user.userId },
    { confirm: request.body.confirm, note: request.body.note ?? null },
  );
  return noStore(reply)
    .code(200)
    .send({ claim: await toClaimDTO(claim) });
}

/** The reasons a customer may pick from — active only, in the owner's order. */
export async function getClaimReasons(_request: FastifyRequest, reply: FastifyReply) {
  const reasons = await prisma.claimReason.findMany({
    where: { isActive: true },
    orderBy: [{ sortOrder: "asc" }, { key: "asc" }],
    select: { key: true, name: true, nameKey: true, deadlineDays: true, requiresEvidence: true },
  });
  return noStore(reply).code(200).send({ reasons });
}
