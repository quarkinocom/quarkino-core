import type { FastifyReply, FastifyRequest } from "fastify";
import {
  getMyProfile,
  getPublicProfile,
  putMyProfile,
  type PublicProfileInput,
} from "../../services/ugc/ugc-profile.service.js";

export async function getMyPublicProfile(request: FastifyRequest, reply: FastifyReply) {
  const profile = await getMyProfile(request.user.userId);
  return reply.header("cache-control", "private, no-store").code(200).send({ profile });
}

export async function putMyPublicProfile(
  request: FastifyRequest<{ Body: PublicProfileInput }>,
  reply: FastifyReply,
) {
  const profile = await putMyProfile(request.user.userId, request.body);
  return reply.header("cache-control", "private, no-store").code(200).send(profile);
}

export async function getProfileByHandle(
  request: FastifyRequest<{
    Params: { handle: string };
    Querystring: { page?: number; pageSize?: number };
  }>,
  reply: FastifyReply,
) {
  const view = await getPublicProfile(request.params.handle, request.query);
  return reply.header("cache-control", "public, max-age=60").code(200).send(view);
}
