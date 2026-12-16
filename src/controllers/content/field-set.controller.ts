import type { FastifyReply, FastifyRequest } from "fastify";
import { adminAccess } from "../../services/authz/admin-access.js";
import {
  createFieldSetForAdmin,
  deleteFieldSetForAdmin,
  getFieldSetForAdmin,
  listFieldSetsForAdmin,
  updateFieldSetForAdmin,
  type FieldSetInput,
} from "../../services/content/field-set.service.js";
import type { ListQueryInput } from "../../utils/list-query.js";

/** Named, reusable field shapes (M58 T58.4, #193). */

export async function getFieldSets(
  request: FastifyRequest<{ Querystring: ListQueryInput & { includeInactive?: boolean } }>,
  reply: FastifyReply,
) {
  // `request.query` whole, not a subset (#544 T544.3): the contract's `sort`
  // and date bounds are resolved by the service, and a handler that forwards
  // only the keys it happens to name is how a declared filter silently stops
  // reaching the query. `includeInactive` rides along and the contract ignores it.
  return reply
    .code(200)
    .send(await listFieldSetsForAdmin(request.query.includeInactive ?? false, request.query));
}

export async function getFieldSet(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send({ fieldSet: await getFieldSetForAdmin(request.params.id) });
}

export async function postFieldSet(
  request: FastifyRequest<{ Body: FieldSetInput & { key: string; name: string } }>,
  reply: FastifyReply,
) {
  return reply.code(201).send({
    fieldSet: await createFieldSetForAdmin(
      request.body,
      adminAccess(request.adminUser!, "content_types.create"),
    ),
  });
}

export async function patchFieldSet(
  request: FastifyRequest<{ Params: { id: string }; Body: FieldSetInput & { force?: boolean } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send({
    fieldSet: await updateFieldSetForAdmin(
      request.params.id,
      request.body,
      adminAccess(request.adminUser!, "content_types.edit"),
      request.user.userId,
    ),
  });
}

export async function deleteFieldSet(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await deleteFieldSetForAdmin(
    request.params.id,
    adminAccess(request.adminUser!, "content_types.destroy"),
  );
  return reply.code(204).send();
}
