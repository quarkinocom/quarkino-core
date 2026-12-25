import type { FastifyReply, FastifyRequest } from "fastify";
import { adminAccess } from "../../services/authz/admin-access.js";
import {
  createProfileFieldDef,
  deactivateProfileFieldDef,
  deleteProfileFieldDef,
  getProfileFieldDef,
  listProfileFieldDefs,
  patchProfileFieldDef,
} from "../../services/user/profile-fields/definitions.service.js";
import type {
  CreateProfileFieldBody,
  UpdateProfileFieldBody,
} from "../../models/user/profile-field.types.js";
import type { PageRequest } from "../../utils/pagination.js";

/** Admin CRUD for profile field definitions (M35 T34.5a). */

export async function getProfileFields(
  request: FastifyRequest<{ Querystring: { includeInactive?: boolean } & PageRequest }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await listProfileFieldDefs(
        request.query.includeInactive === true,
        request.query,
        adminAccess(request.adminUser!, "profile_fields.list"),
      ),
    );
}

export async function postProfileField(
  request: FastifyRequest<{ Body: CreateProfileFieldBody }>,
  reply: FastifyReply,
) {
  return reply.code(201).send({ field: await createProfileFieldDef(request.body) });
}

export async function getProfileFieldById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send({
    field: await getProfileFieldDef(
      request.params.id,
      adminAccess(request.adminUser!, "profile_fields.view"),
    ),
  });
}

export async function patchProfileField(
  request: FastifyRequest<{ Params: { id: string }; Body: UpdateProfileFieldBody }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send({ field: await patchProfileFieldDef(request.params.id, request.body) });
}

export async function deactivateProfileFieldById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send({ field: await deactivateProfileFieldDef(request.params.id) });
}

export async function deleteProfileFieldById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await deleteProfileFieldDef(request.params.id);
  return reply.code(204).send();
}
