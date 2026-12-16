import { createHash } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { getPublicConfig } from "../../services/config/config.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { CLIENT_ID_HEADER } from "../../services/clients/client-versions.js";
import { appendVary } from "../../utils/vary.js";

/**
 * Public white-label bootstrap (M23 T23.5): enabled public features + branding
 * theme + curated public settings, in one cached call. ETag-guarded so the
 * storefront can revalidate cheaply; the ETag is a hash of the payload, so a
 * feature toggle or branding edit changes it and busts client caches.
 */
export async function getConfig(request: FastifyRequest, reply: FastifyReply) {
  // Currency names are localized, so the payload (and therefore the ETag) is
  // per-locale — a fa reader must not be served the en-cached body.
  const locale = await resolveRequestLocale(request);
  // And per client: the versions it is told are those of the id it named, so a
  // shared cache must not hand one client another's (M80 T80.12).
  const config = await getPublicConfig(
    request.server.config.PUBLIC_APP_URL,
    locale,
    request.headers[CLIENT_ID_HEADER],
  );
  appendVary(reply, "X-Client-Id");
  const body = JSON.stringify(config);
  const etag = `"${createHash("sha256").update(body).digest("hex").slice(0, 32)}"`;

  if (request.headers["if-none-match"] === etag) {
    return reply
      .header("etag", etag)
      .header("cache-control", "public, max-age=60")
      .code(304)
      .send();
  }
  // The OBJECT, not `body` (#922). A pre-serialised string makes Fastify skip
  // the response serialiser, which is what left this route's schema unable to
  // filter anything whatever it declared. `body` is still what the ETag hashes:
  // it is a deterministic function of the same config, which is all a validator
  // has to be.
  return reply
    .header("etag", etag)
    .header("cache-control", "public, max-age=60")
    .code(200)
    .send(config);
}
