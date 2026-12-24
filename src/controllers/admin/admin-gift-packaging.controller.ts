import type { FastifyReply, FastifyRequest } from "fastify";
import {
  createGiftPackaging,
  deleteGiftPackaging,
  getGiftPackagingForAdmin,
  listGiftPackagingForAdmin,
  updateGiftPackaging,
  type GiftPackagingActor,
  type GiftPackagingOptionInput,
} from "../../services/cart/gift-packaging.service.js";
import { orgScopeFor } from "../../services/authz/scope.js";
import { ROOT_ORGANIZATION_ID } from "../../services/organization/constants.js";

/** The shop's gift packaging options. */
function actor(request: FastifyRequest): GiftPackagingActor {
  const admin = request.adminUser!;
  return {
    id: admin.id,
    // An option belongs to the organisation the operator acts in: a basket of
    // another shop is never offered it.
    organizationId: admin.organization?.id ?? ROOT_ORGANIZATION_ID,
    orgScope: orgScopeFor(admin.grants, "shipping.view"),
  };
}

export async function getGiftPackagingOptions(request: FastifyRequest, reply: FastifyReply) {
  return reply.send(await listGiftPackagingForAdmin(actor(request)));
}

export async function getGiftPackagingOption(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.send(await getGiftPackagingForAdmin(actor(request), request.params.id));
}

export async function postGiftPackagingOption(
  request: FastifyRequest<{ Body: GiftPackagingOptionInput }>,
  reply: FastifyReply,
) {
  return reply.code(201).send(await createGiftPackaging(actor(request), request.body));
}

export async function patchGiftPackagingOption(
  request: FastifyRequest<{ Params: { id: string }; Body: GiftPackagingOptionInput }>,
  reply: FastifyReply,
) {
  return reply.send(await updateGiftPackaging(actor(request), request.params.id, request.body));
}

export async function deleteGiftPackagingOption(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.send(await deleteGiftPackaging(actor(request), request.params.id));
}
