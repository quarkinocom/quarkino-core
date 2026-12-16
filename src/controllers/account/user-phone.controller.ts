import type { FastifyReply, FastifyRequest } from "fastify";
import {
  addPhone,
  editPhone,
  listPhones,
  makePhonePrimary,
  removePhone,
} from "../../services/account/user-phone.service.js";
import type { UserPhoneBody } from "../../models/account/user-phone.types.js";
import type { PageRequest } from "../../utils/pagination.js";

export async function getMyPhones(
  request: FastifyRequest<{ Querystring: PageRequest }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listPhones(request.user.userId, request.query));
}

export async function postPhone(
  request: FastifyRequest<{ Body: UserPhoneBody }>,
  reply: FastifyReply,
) {
  const phone = await addPhone(request.user.userId, request.body);
  return reply.code(201).send({ phone });
}

export async function patchPhone(
  request: FastifyRequest<{ Params: { id: string }; Body: UserPhoneBody }>,
  reply: FastifyReply,
) {
  const phone = await editPhone(request.user.userId, request.params.id, request.body);
  return reply.code(200).send({ phone });
}

export async function putPhonePrimary(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const phone = await makePhonePrimary(request.user.userId, request.params.id);
  return reply.code(200).send({ phone });
}

export async function deletePhone(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await removePhone(request.user.userId, request.params.id);
  return reply.code(204).send();
}
