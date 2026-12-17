import { storefrontReadScope } from "../../services/organization/storefront-key.service.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import { getPublishedForm } from "../../services/form/form-public.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";

export async function getFormBySlug(
  request: FastifyRequest<{ Params: { slug: string } }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  const form = await getPublishedForm(request.params.slug, locale, storefrontReadScope(request));
  // Form definitions change rarely; a short public cache smooths repeated
  // loads without making a freshly published/edited form take long to appear.
  // The localized copy varies by language, so the cache must key on it too.
  return reply
    .header("cache-control", "public, max-age=60")
    .header("vary", "Accept-Language")
    .code(200)
    .send(form);
}
