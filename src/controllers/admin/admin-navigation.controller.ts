import { createHash } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { buildNavigation, saveNavPreferences } from "../../services/admin-nav/nav.service.js";

/** The acting operator, as the sidebar reads one. */
function navAdmin(request: FastifyRequest) {
  const admin = request.adminUser!;
  return {
    id: admin.id,
    capabilities: admin.capabilities,
    grants: admin.grants,
    organizationId: admin.organization.id,
    refuses: (operation: string) =>
      request.server.adminOperations.refuses(operation, {
        organizationId: admin.organization.id,
        grants: admin.grants,
      }),
  };
}

function etagOf(payload: string): string {
  return `"${createHash("sha256").update(payload).digest("hex").slice(0, 32)}"`;
}

/**
 * GET /admin/navigation — the acting admin's capability-filtered sidebar with
 * live badges. Any authenticated admin may read it (no capability): the tree is
 * self-filtered to what they can reach. The payload is `private` (per-admin) and
 * carries an ETag so an unchanged sidebar revalidates to 304.
 */
export async function getNavigation(
  request: FastifyRequest<{ Querystring: { badges?: boolean } }>,
  reply: FastifyReply,
) {
  const nav = await buildNavigation(navAdmin(request), {
    withBadges: request.query.badges !== false,
    locale: await resolveRequestLocale(request),
  });

  const etag = etagOf(JSON.stringify(nav));
  reply.header("cache-control", "private, no-cache").header("etag", etag);
  if (request.headers["if-none-match"] === etag) {
    return reply.code(304).send();
  }
  return reply.code(200).send(nav);
}

/**
 * PUT /admin/navigation/preferences — save the acting admin's pin/hide/reorder
 * layer and return the recomposed sidebar. Forbidden/unknown keys → 400.
 */
export async function putNavPreferences(
  request: FastifyRequest<{
    Body: { pinned?: string[]; hidden?: string[]; order?: Record<string, string[]> };
  }>,
  reply: FastifyReply,
) {
  const nav = await saveNavPreferences(
    navAdmin(request),
    request.body,
    await resolveRequestLocale(request),
  );
  return reply.code(200).send(nav);
}
