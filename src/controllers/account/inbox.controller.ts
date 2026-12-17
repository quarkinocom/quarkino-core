import type { FastifyReply, FastifyRequest } from "fastify";
import {
  listInbox,
  listPushDevices,
  markAllRead,
  markOneRead,
  registerPushDevice,
  removePushDevice,
  unreadCount,
  type InboxQuery,
  type PushSubscriptionInput,
} from "../../services/notifications/inbox.service.js";

const uid = (request: FastifyRequest) => request.user.userId;
/** Somebody's own inbox is theirs: never cached by anything in between. */
const priv = (reply: FastifyReply) => reply.header("cache-control", "private, no-store");

export async function getInbox(
  request: FastifyRequest<{ Querystring: InboxQuery }>,
  reply: FastifyReply,
) {
  return priv(reply)
    .code(200)
    .send(await listInbox(uid(request), request.query));
}

export async function getInboxUnreadCount(request: FastifyRequest, reply: FastifyReply) {
  return priv(reply)
    .code(200)
    .send({ unread: await unreadCount(uid(request)) });
}

export async function postInboxItemRead(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await markOneRead(uid(request), request.params.id);
  return reply.code(204).send();
}

export async function postInboxReadAll(request: FastifyRequest, reply: FastifyReply) {
  return priv(reply)
    .code(200)
    .send(await markAllRead(uid(request)));
}

export async function getPushDevices(request: FastifyRequest, reply: FastifyReply) {
  return priv(reply)
    .code(200)
    .send({ devices: await listPushDevices(uid(request)) });
}

export async function postPushDevice(
  request: FastifyRequest<{ Body: PushSubscriptionInput }>,
  reply: FastifyReply,
) {
  return reply
    .code(201)
    .send(await registerPushDevice(uid(request), request.body, request.user.sid ?? null));
}

export async function deletePushDevice(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await removePushDevice(uid(request), request.params.id);
  return reply.code(204).send();
}
