import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { getStorefrontUrl } from "../../services/settings/storefront-url.js";
import {
  getMeDashboard,
  getNotificationFeed,
  getProfileCompletion,
  listSavedArticlesForUser,
  markFeedRead,
  removeSavedArticleForUser,
  saveArticleForUser,
} from "../../services/case/me-dashboard.service.js";

const uid = (request: FastifyRequest) => request.user.userId;
const priv = (reply: FastifyReply) => reply.header("cache-control", "private, no-store");

export async function getNotifications(
  request: FastifyRequest<{ Querystring: { page?: number; pageSize?: number } }>,
  reply: FastifyReply,
) {
  return priv(reply)
    .code(200)
    .send(await getNotificationFeed(uid(request), request.query));
}

export async function postNotificationsRead(
  request: FastifyRequest<{ Body: { ids?: string[] } }>,
  reply: FastifyReply,
) {
  return priv(reply)
    .code(200)
    .send(await markFeedRead(uid(request), request.body?.ids));
}

export async function getSavedArticles(
  request: FastifyRequest<{ Querystring: { page?: number; pageSize?: number; type?: string } }>,
  reply: FastifyReply,
) {
  return priv(reply)
    .code(200)
    .send(
      await listSavedArticlesForUser(
        uid(request),
        request.query,
        request.server.config.PUBLIC_APP_URL,
      ),
    );
}

export async function postSavedArticle(
  request: FastifyRequest<{ Body: { entryId: string } }>,
  reply: FastifyReply,
) {
  await saveArticleForUser(uid(request), request.body.entryId);
  return reply.code(204).send();
}

export async function deleteSavedArticle(
  request: FastifyRequest<{ Params: { entryId: string } }>,
  reply: FastifyReply,
) {
  await removeSavedArticleForUser(uid(request), request.params.entryId);
  return reply.code(204).send();
}

export async function getProfileCompletionHandler(request: FastifyRequest, reply: FastifyReply) {
  return priv(reply)
    .code(200)
    .send(await getProfileCompletion(uid(request)));
}

export async function getDashboard(request: FastifyRequest, reply: FastifyReply) {
  // The instance's own address: `/me` consults no storefront (F-053).
  const webUrl = await getStorefrontUrl(null);
  return priv(reply)
    .code(200)
    .send(
      await getMeDashboard(uid(request), {
        locale: await resolveRequestLocale(request),
        baseUrl: request.server.config.PUBLIC_APP_URL,
        webUrl,
      }),
    );
}
