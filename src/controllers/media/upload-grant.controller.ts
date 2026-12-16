import type { FastifyReply, FastifyRequest } from "fastify";
import { toAssetDto } from "../../models/media/media-view.js";
import { withPoster } from "../../services/media/posters.js";
import {
  confirmUploadGrant,
  issueUploadGrant,
  toGrantDto,
  type IssueGrantInput,
} from "../../services/media/upload-grant.service.js";
import { ROOT_ORGANIZATION_ID } from "../../services/organization/constants.js";

/**
 * Direct uploads: minting a grant (M60 T60.3).
 *
 * There is no `orgScopeFor` here, and its absence is deliberate. Everywhere
 * else the acting organisation decides what an operator may *read*; here it
 * decides which organisation is *billed* for an object and which owns the row.
 * An operator holding `media.create:all_orgs` still uploads into the
 * organisation they are acting in — "may see every tenant's library" is not
 * "may spend every tenant's storage", and a scope that chose the organisation
 * from a grant string would let one operator's reach become another tenant's
 * bill.
 */
function actor(request: FastifyRequest) {
  const admin = request.adminUser!;
  return { id: admin.id, organizationId: admin.organization?.id ?? ROOT_ORGANIZATION_ID };
}

export async function postUploadGrant(
  request: FastifyRequest<{ Body: IssueGrantInput }>,
  reply: FastifyReply,
) {
  const issued = await issueUploadGrant(actor(request), request.body);
  return reply.code(201).send(toGrantDto(issued));
}

/**
 * Confirm an upload (M60 T60.4).
 *
 * 200 rather than 201 whichever way it went, and that is deliberate: a confirm
 * is idempotent, so the second call is as correct as the first and a client
 * retrying after a lost response must not be able to tell them apart by status.
 * Whether this call was the one that created the asset is not the caller's
 * business — the asset is.
 */
export async function postUploadConfirm(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const { asset } = await confirmUploadGrant(actor(request), request.params.id);
  // A confirm that deduplicates returns an existing asset, which may carry a
  // poster (#1129).
  const loaded = await withPoster(asset);
  return reply
    .code(200)
    .send({ asset: toAssetDto(loaded, request.server.config.PUBLIC_APP_URL, { admin: true }) });
}
