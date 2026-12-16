import type { FastifyReply, FastifyRequest } from "fastify";
import {
  createRedirect,
  createRedirectFromNotFound,
  deleteRedirect,
  getRedirectWithActor,
  listRedirects,
  updateRedirect,
  type RedirectInput,
  type RedirectListQuery,
} from "../../services/seo/redirect.service.js";
import { getStorefrontUrl } from "../../services/settings/storefront-url.js";
import { organizationById } from "../../services/settings/setting-resolution.js";

/**
 * Redirect administration (M47 T47.1b).
 *
 * `PUBLIC_WEB_URL` travels from the request into the service on every write,
 * because the instance's own host is part of the allow-list and a service that
 * reached for the environment itself would be one no test could point at a
 * different origin.
 */
function actor(request: FastifyRequest) {
  const admin = request.adminUser!;
  return { id: admin.id, capabilities: admin.capabilities };
}

/**
 * The storefront address, as the acting organisation sees it (#712).
 *
 * Async now, because it is a resolved setting rather than a process
 * environment variable — and still a single funnel, for the reason the comment
 * above gives: a service that reached for the value itself would be one no test
 * could point at a different origin.
 */
function webUrl(request: FastifyRequest): Promise<string> {
  return getStorefrontUrl(organizationById(request.adminUser?.organization.id));
}

export async function getRedirects(
  request: FastifyRequest<{ Querystring: RedirectListQuery }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listRedirects(request.query));
}

export async function getRedirectById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await getRedirectWithActor(request.params.id));
}

export async function postRedirect(
  request: FastifyRequest<{ Body: RedirectInput }>,
  reply: FastifyReply,
) {
  return reply
    .code(201)
    .send(await createRedirect(actor(request), request.body, await webUrl(request)));
}

export async function patchRedirect(
  request: FastifyRequest<{ Params: { id: string }; Body: Partial<RedirectInput> }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await updateRedirect(actor(request), request.params.id, request.body, await webUrl(request)),
    );
}

export async function deleteRedirectById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await deleteRedirect(actor(request), request.params.id);
  return reply.code(204).send();
}

export async function postRedirectFromNotFound(
  request: FastifyRequest<{
    Params: { id: string };
    Body: Omit<RedirectInput, "sourcePath">;
  }>,
  reply: FastifyReply,
) {
  return reply
    .code(201)
    .send(
      await createRedirectFromNotFound(
        actor(request),
        request.params.id,
        request.body,
        await webUrl(request),
      ),
    );
}
