import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveShippingOffers } from "../../services/shipping/shipping.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";

export async function getOffers(
  request: FastifyRequest<{ Querystring: { country: string; region?: string; postcode?: string } }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  const offers = await resolveShippingOffers({
    countryCode: request.query.country,
    ...(request.query.region ? { regionCode: request.query.region } : {}),
    ...(request.query.postcode ? { postcode: request.query.postcode } : {}),
    locale,
  });
  // Rates change rarely; a short shared cache is fine for the storefront. The
  // localized titles vary by language, so the cache must key on it too.
  return reply
    .header("cache-control", "public, max-age=300")
    .header("vary", "Accept-Language")
    .code(200)
    .send(offers);
}
