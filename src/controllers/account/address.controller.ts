import type { FastifyReply, FastifyRequest } from "fastify";
import {
  addAddress,
  editAddress,
  listAddresses,
  makeAddressDefault,
  removeAddress,
} from "../../services/account/address.service.js";
import type { AddressBody } from "../../models/account/address.types.js";
import type { PageRequest } from "../../utils/pagination.js";

export async function getMyAddresses(
  request: FastifyRequest<{ Querystring: PageRequest }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listAddresses(request.user.userId, request.query));
}

export async function postAddress(
  request: FastifyRequest<{ Body: AddressBody }>,
  reply: FastifyReply,
) {
  const address = await addAddress(request.user.userId, request.body);
  return reply.code(201).send({ address });
}

export async function patchAddress(
  request: FastifyRequest<{ Params: { id: string }; Body: AddressBody }>,
  reply: FastifyReply,
) {
  const address = await editAddress(request.user.userId, request.params.id, request.body);
  return reply.code(200).send({ address });
}

export async function putAddressDefault(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const address = await makeAddressDefault(request.user.userId, request.params.id);
  return reply.code(200).send({ address });
}

export async function deleteAddress(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await removeAddress(request.user.userId, request.params.id);
  return reply.code(204).send();
}
